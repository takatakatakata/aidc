import type { AssetDownload, AssetInfo, AssetShelf, AssetState, ProjectDetail } from "@aidc/shared";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { ApiError, call, errorText, useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { sizeText } from "./Library.tsx";
import { Icon, Notice, Sheet } from "./ui.tsx";

// 素材棚（要件 Q126）。資料室の「素材」に置く。登録・編集・棚から外すのはPCだけで、スマホとタブレットでは見るだけ。
// プロジェクトでは「使う素材」で選ぶ（依頼したあとも、詳細から変えられる）

const KIND: Record<AssetInfo["kind"], string> = { unitypackage: "Unity のパッケージ", folder: "フォルダ" };
const STATE: Record<Exclude<AssetState, "ok">, string> = { missing: "見つからない", changed: "更新あり" };

/** 素材を登録・編集できる画面か（PCだけ。ファイルとフォルダを選べる） */
const canEdit = () => Boolean(window.aidc?.pickFolder);

function StateTag({ state }: { state: AssetState }) {
  if (state === "ok") return null;
  return <span className={state === "missing" ? "tool-tag warn" : "tool-tag"}>{STATE[state]}</span>;
}

/** 札の並びの絞り込み（要件 Q126 (7)）。extra は「使う素材」では選んだ物だけ、素材棚では使っているプロジェクト */
interface Filter {
  query: string;
  kind: "" | AssetInfo["kind"];
  category: string;
  extra: string;
}
const NO_FILTER: Filter = { query: "", kind: "", category: "", extra: "" };
const NO_CATEGORY = "\u0000";

/** 名前・用途のメモ・入手先・分類で探し、種類と分類で絞る */
function matchAsset(a: AssetInfo, f: Filter) {
  if (f.kind && a.kind !== f.kind) return false;
  if (f.category && (f.category === NO_CATEGORY ? a.category !== "" : a.category !== f.category)) return false;
  const words = f.query.toLowerCase().split(/\s+/).filter(Boolean);
  const hay = [a.name, a.memo, a.source, a.category].join("\n").toLowerCase();
  return words.every((w) => hay.includes(w));
}

const categoriesOf = (assets: AssetInfo[]) =>
  [...new Set(assets.map((a) => a.category).filter(Boolean))].sort((x, y) => x.localeCompare(y, "ja"));

/** 検索と絞り込みの欄 */
function AssetFilters({
  assets,
  filter: f,
  onChange,
  searchId,
  extra,
}: {
  assets: AssetInfo[];
  filter: Filter;
  onChange(f: Filter): void;
  searchId?: string;
  extra?: ReactNode;
}) {
  const id = useId();
  const cats = categoriesOf(assets);
  return (
    <div className="asset-filters">
      <div className="fb-search">
        <Icon name="search" />
        <input
          id={searchId}
          type="search"
          aria-label="素材を探す（名前・用途のメモ・入手先・分類）"
          placeholder="名前・用途・入手先で探す"
          value={f.query}
          onChange={(e) => onChange({ ...f, query: e.target.value })}
        />
      </div>
      <label className="sr-only" htmlFor={`${id}-kind`}>
        種類
      </label>
      <select
        id={`${id}-kind`}
        value={f.kind}
        onChange={(e) => onChange({ ...f, kind: e.target.value as Filter["kind"] })}
      >
        <option value="">すべての種類</option>
        <option value="folder">{KIND.folder}</option>
        <option value="unitypackage">{KIND.unitypackage}</option>
      </select>
      {cats.length > 0 && (
        <>
          <label className="sr-only" htmlFor={`${id}-cat`}>
            分類
          </label>
          <select id={`${id}-cat`} value={f.category} onChange={(e) => onChange({ ...f, category: e.target.value })}>
            <option value="">すべての分類</option>
            {cats.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
            <option value={NO_CATEGORY}>分類なし</option>
          </select>
        </>
      )}
      {extra}
    </div>
  );
}

/** 素材の札。pressed を渡すと選ぶ札（「使う素材」）、渡さないと開く札（素材棚） */
function AssetCard({
  a,
  pressed,
  fresh,
  onClick,
  label,
}: {
  a: AssetInfo;
  pressed?: boolean;
  fresh?: boolean;
  onClick?: () => void;
  label?: string;
}) {
  const cls = ["asset-card", pressed && "on", fresh && "fresh", !onClick && "static"].filter(Boolean).join(" ");
  const body = (
    <>
      <span className="asset-icon">
        <Icon name={a.kind === "folder" ? "folder" : "file"} />
        {pressed && (
          <span className="asset-tick">
            <Icon name="check" />
          </span>
        )}
      </span>
      <span className="asset-text">
        <span className="asset-name">{a.name}</span>
        <span className="asset-sub">
          {KIND[a.kind]}・{sizeText(a.size)}
          {a.category && <span className="tool-tag">{a.category}</span>}
          <StateTag state={a.state} />
        </span>
        {a.memo && <span className="asset-memo">{a.memo}</span>}
        {pressed === undefined && (
          <span className="asset-memo muted">
            {a.source || "入手先なし"}
            {a.projects.length > 0 && `・使用中 ${a.projects.length}件`}
          </span>
        )}
      </span>
    </>
  );
  if (!onClick)
    return (
      <div className={cls} data-asset={a.id}>
        {body}
      </div>
    );
  return (
    <button
      type="button"
      className={cls}
      data-asset={a.id}
      aria-pressed={pressed}
      aria-label={label}
      title={a.place}
      onClick={onClick}
    >
      {body}
    </button>
  );
}

const STORE_LICENSE = "Standard Unity Asset Store EULA";
const storeSource = (d: AssetDownload) => `Unity アセットストア${d.publisher ? `（${d.publisher}）` : ""}`;

type FormOf = { path: string; name?: string; source?: string; license?: string } | { asset: AssetInfo };

/** 資料室の「素材」 */
export function AssetShelfView() {
  const shelf = useLive<AssetShelf>("/api/assets", ["library"]);
  const [form, setForm] = useState<FormOf | { bulk: AssetDownload[] }>();
  const [error, setError] = useState<string>();
  const [filter, setFilter] = useState<Filter>(NO_FILTER);
  const [dlQuery, setDlQuery] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [fresh, setFresh] = useState<string[]>([]);
  const back = useRef<HTMLElement | null>(null);
  const edit = canEdit();
  const open = (f: NonNullable<typeof form>) => {
    back.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setForm(f);
  };
  /** 横の画面を閉じ、押した場所に戻る。入れた素材を少しの間目立たせる */
  const close = (added: string[] = []) => {
    setForm(undefined);
    void shelf.reload();
    if (added.length) {
      setFresh(added);
      setPicked([]);
    } else back.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (!fresh.length) return;
    const t = setTimeout(() => setFresh([]), 4000);
    return () => clearTimeout(t);
  }, [fresh]);
  const assets = shelf.data?.assets ?? [];
  useEffect(() => {
    const first = fresh[0];
    if (first && assets.some((a) => a.id === first))
      document.querySelector(`[data-asset="${first}"]`)?.scrollIntoView({ block: "nearest" });
  }, [fresh, assets]);
  const pick = async (kind: "file" | "folder") => {
    setError(undefined);
    const p = kind === "file" ? await window.aidc?.pickFile?.() : await window.aidc?.pickFolder?.();
    if (!p) return;
    if (kind === "file" && !p.endsWith(".unitypackage")) {
      setError("ファイルは .unitypackage を選んでください。ほかの素材は、入れたフォルダを登録します");
      return;
    }
    open({ path: p, name: (p.split(/[\\/]/).pop() ?? "").replace(/\.unitypackage$/, "") });
  };
  const downloads = shelf.data?.downloads ?? [];
  const projects = [...new Map(assets.flatMap((a) => a.projects.map((p) => [p.id, p.title] as const))).entries()];
  const shown = assets.filter(
    (a) => matchAsset(a, filter) && (!filter.extra || a.projects.some((p) => p.id === filter.extra)),
  );
  const dlWords = dlQuery.toLowerCase().split(/\s+/).filter(Boolean);
  const dlShown = downloads.filter((d) =>
    dlWords.every((w) => [d.name, d.publisher, d.category].join("\n").toLowerCase().includes(w)),
  );
  const pickedDownloads = downloads.filter((d) => picked.includes(d.path));
  return (
    <>
      <div className="lib-head">
        <p className="muted lib-note">
          ゲームなどに使う素材を会社に一度登録し、プロジェクトの「使う素材」で選びます。社員は選ばれた素材だけを使えます。元のファイルは読むだけで、書き換えません。
          {!edit && "登録と編集はPCで行います。"}
        </p>
        {edit && (
          <div className="btns">
            <button type="button" className="btn" onClick={() => void pick("folder")}>
              <Icon name="folder" />
              フォルダを登録
            </button>
            <button type="button" className="btn" onClick={() => void pick("file")}>
              <Icon name="plus" />
              .unitypackage を登録
            </button>
          </div>
        )}
      </div>
      <Notice text={shelf.error ?? error} />
      {form && (
        <Sheet
          className="side"
          title={
            "bulk" in form ? "まとめて棚に入れる" : "asset" in form ? `素材「${form.asset.name}」` : "素材を棚に入れる"
          }
          onClose={() => close()}
        >
          {"bulk" in form ? (
            <BulkForm items={form.bulk} onCancel={() => close()} onDone={close} />
          ) : (
            <AssetForm
              key={"asset" in form ? form.asset.id : form.path}
              {...form}
              onCancel={() => close()}
              onDone={close}
            />
          )}
        </Sheet>
      )}
      {shelf.data && assets.length === 0 && <p className="empty">素材はまだありません。</p>}
      {assets.length > 0 && (
        <section className="section" aria-label="素材棚">
          <h3>
            素材棚<span className="muted small"> {assets.length}件</span>
          </h3>
          <AssetFilters
            assets={assets}
            filter={filter}
            onChange={setFilter}
            extra={
              projects.length > 0 && (
                <select
                  aria-label="使っているプロジェクト"
                  value={filter.extra}
                  onChange={(e) => setFilter({ ...filter, extra: e.target.value })}
                >
                  <option value="">すべてのプロジェクト</option>
                  {projects.map(([id, title]) => (
                    <option key={id} value={id}>
                      {title}が使う素材
                    </option>
                  ))}
                </select>
              )
            }
          />
          {shown.length === 0 ? (
            <p className="muted">条件に合う素材はありません。</p>
          ) : (
            <ul className="asset-grid">
              {shown.map((a) => (
                <li key={a.id}>
                  <AssetCard
                    a={a}
                    fresh={fresh.includes(a.id)}
                    label={edit ? `「${a.name}」を編集` : undefined}
                    onClick={edit ? () => open({ asset: a }) : undefined}
                  />
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {downloads.length > 0 && (
        <section className="section" aria-label="Unity でダウンロード済み">
          <h3>
            Unity でダウンロード済み（まだ棚にない）<span className="muted small"> {downloads.length}件</span>
          </h3>
          <p className="muted small">
            Unity の Package Manager の「My Assets」でダウンロードした素材です。AIDC
            はファイルの名前と大きさだけを見ています。
          </p>
          <div className="asset-filters">
            <div className="fb-search">
              <Icon name="search" />
              <input
                type="search"
                aria-label="ダウンロード済みの素材を探す"
                placeholder="名前・発行元で探す"
                value={dlQuery}
                onChange={(e) => setDlQuery(e.target.value)}
              />
            </div>
            {edit && (
              <button
                type="button"
                className="btn primary"
                disabled={!pickedDownloads.length}
                onClick={() => open({ bulk: pickedDownloads })}
              >
                選んだ{pickedDownloads.length}件をまとめて棚に入れる
              </button>
            )}
          </div>
          <ul className="plain asset-downloads">
            {dlShown.map((d) => (
              <DownloadRow
                key={d.path}
                d={d}
                edit={edit}
                picked={picked.includes(d.path)}
                onPick={(on) => setPicked(on ? [...picked, d.path] : picked.filter((x) => x !== d.path))}
                onAdd={() => open({ path: d.path, name: d.name, source: storeSource(d), license: STORE_LICENSE })}
              />
            ))}
          </ul>
          {dlShown.length === 0 && <p className="muted">条件に合う素材はありません。</p>}
        </section>
      )}
    </>
  );
}

function DownloadRow({
  d,
  edit,
  picked,
  onPick,
  onAdd,
}: {
  d: AssetDownload;
  edit: boolean;
  picked: boolean;
  onPick(on: boolean): void;
  onAdd(): void;
}) {
  const label = (
    <span>
      {d.name}
      <span className="muted small">
        {" "}
        {[d.publisher, d.category].filter(Boolean).join(" / ")}・{sizeText(d.size)}
      </span>
    </span>
  );
  return (
    <li>
      {edit ? (
        <label className="check">
          <input
            type="checkbox"
            checked={picked}
            aria-label={`「${d.name}」を選ぶ`}
            onChange={(e) => onPick(e.target.checked)}
          />
          {label}
        </label>
      ) : (
        label
      )}
      {edit && (
        <button type="button" className="btn sm" aria-label={`「${d.name}」を棚に入れる`} onClick={onAdd}>
          棚に入れる
        </button>
      )}
    </li>
  );
}

/** Unity でダウンロード済みの素材を、いくつかまとめて棚に入れる（要件 Q126 (7)） */
function BulkForm({
  items,
  onCancel,
  onDone,
}: {
  items: AssetDownload[];
  onCancel(): void;
  onDone(added: string[]): void;
}) {
  const id = useId();
  const [license, setLicense] = useState(STORE_LICENSE);
  const [category, setCategory] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [left, setLeft] = useState(items);
  const [added, setAdded] = useState<string[]>([]);
  const save = async () => {
    setBusy(true);
    setError(undefined);
    const ok = [...added];
    const failed: AssetDownload[] = [];
    const errors: string[] = [];
    for (const d of left) {
      try {
        const r = await call<{ id: string }>("POST", "/api/assets", {
          path: d.path,
          name: d.name,
          source: storeSource(d),
          license,
          category,
        });
        ok.push(r.id);
      } catch (e) {
        failed.push(d);
        errors.push(`「${d.name}」：${errorText(e)}`);
      }
    }
    setBusy(false);
    setAdded(ok);
    if (!failed.length) return onDone(ok);
    setLeft(failed);
    setError(`${ok.length}件を棚に入れました。次の素材は入れられませんでした。\n${errors.join("\n")}`);
  };
  return (
    <form
      className="asset-form"
      aria-label="まとめて棚に入れる"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <ul className="plain asset-bulk">
        {left.map((d) => (
          <li key={d.path}>
            {d.name}
            <span className="muted small"> {storeSource(d)}</span>
          </li>
        ))}
      </ul>
      <p className="muted small">名前はファイルの名前、入手先は発行元から入れます。あとで1件ずつ直せます。</p>
      <div className="field">
        <label htmlFor={`${id}-license`}>ライセンス（全部に入れる）</label>
        <textarea id={`${id}-license`} value={license} onChange={(e) => setLicense(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={`${id}-cat`}>分類（全部に入れる。任意）</label>
        <input
          id={`${id}-cat`}
          type="text"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          placeholder="キャラクター・背景・効果・音・UI など"
        />
      </div>
      <Notice text={error} />
      <div className="btns">
        <span className="grow" />
        <button type="button" className="btn" onClick={added.length ? () => onDone(added) : onCancel}>
          {added.length ? "閉じる" : "やめる"}
        </button>
        <button type="submit" className="btn primary" disabled={busy || !left.length}>
          {left.length}件を棚に入れる
        </button>
      </div>
    </form>
  );
}

/** 素材の登録（path）と編集（asset） */
function AssetForm(props: FormOf & { onCancel(): void; onDone(added?: string[]): void }) {
  const id = useId();
  const a = "asset" in props ? props.asset : undefined;
  const [name, setName] = useState(a?.name ?? ("name" in props ? (props.name ?? "") : ""));
  const [source, setSource] = useState(a?.source ?? ("source" in props ? (props.source ?? "") : ""));
  const [license, setLicense] = useState(a?.license ?? ("license" in props ? (props.license ?? "") : ""));
  const [memo, setMemo] = useState(a?.memo ?? "");
  const [category, setCategory] = useState(a?.category ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const act = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      const r = await f();
      const added = !a && r && typeof r === "object" && "id" in r ? [String(r.id)] : a ? [a.id] : [];
      props.onDone(added);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const fields = { name, source, license, memo, category };
  const save = () =>
    act(() =>
      a
        ? call("PATCH", `/api/assets/${a.id}`, { ...fields, version: a.version })
        : call("POST", "/api/assets", { ...fields, path: "path" in props ? props.path : "" }),
    );
  const place = a ? a.place : "path" in props ? props.path : "";
  const inUse = a?.projects.filter((p) => p.status !== "completed" && p.status !== "cancelled") ?? [];
  return (
    <form
      className="asset-form"
      aria-label={a ? `素材「${a.name}」を編集` : "素材を棚に入れる"}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="field">
        <span className="lab">元の場所</span>
        <span className="path">{place}</span>
        {a && a.state !== "ok" && (
          <span className="muted small">
            {a.state === "missing"
              ? "元のファイルが見つかりません。移したり消したりしたときは、棚から外して登録し直します。"
              : "登録したときから、大きさか日時が変わっています。中身を確かめたら「確かめた」を押します。"}
          </span>
        )}
      </div>
      <div className="field">
        <label htmlFor={`${id}-name`}>名前（社員が指定に使う）</label>
        <input id={`${id}-name`} type="text" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={`${id}-cat`}>分類</label>
        <input
          id={`${id}-cat`}
          type="text"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          placeholder="キャラクター・背景・効果・音・UI など"
        />
      </div>
      <div className="field">
        <label htmlFor={`${id}-source`}>入手先</label>
        <input
          id={`${id}-source`}
          type="text"
          value={source}
          onChange={(e) => setSource(e.target.value)}
          placeholder="Poly Haven（https://polyhaven.com/）"
        />
      </div>
      <div className="field">
        <label htmlFor={`${id}-license`}>ライセンス</label>
        <textarea
          id={`${id}-license`}
          value={license}
          onChange={(e) => setLicense(e.target.value)}
          placeholder="CC0。表示は不要。／アセットストアの標準の規約（素材そのものの再配布は不可）"
        />
      </div>
      <div className="field">
        <label htmlFor={`${id}-memo`}>用途のメモ</label>
        <textarea
          id={`${id}-memo`}
          value={memo}
          onChange={(e) => setMemo(e.target.value)}
          placeholder="遺跡の石の壁と柱に使う。草は別の素材を使う"
        />
      </div>
      {a && inUse.length > 0 && (
        <p className="muted small">「{inUse.map((p) => p.title).join("」「")}」が使っているため、棚から外せません。</p>
      )}
      <Notice text={error} />
      <div className="btns">
        {a && (
          <button
            type="button"
            className="btn"
            disabled={busy || inUse.length > 0}
            onClick={() => void act(() => call("DELETE", `/api/assets/${a.id}`, { version: a.version }))}
          >
            棚から外す
          </button>
        )}
        {a?.state === "changed" && (
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() =>
              void act(() => call("PATCH", `/api/assets/${a.id}`, { ...fields, version: a.version, recheck: true }))
            }
          >
            確かめた
          </button>
        )}
        <span className="grow" />
        <button type="button" className="btn" onClick={props.onCancel}>
          やめる
        </button>
        <button type="submit" className="btn primary" disabled={busy || !name.trim()}>
          {a ? "保存する" : "棚に入れる"}
        </button>
      </div>
    </form>
  );
}

/** プロジェクトの「使う素材」を選ぶ（作成・編集と、詳細での変更）。札を押して選び、選んだ素材は上に出す（要件 Q126 (7)） */
export function AssetPicker({ value, onChange, id }: { value: string[]; onChange(ids: string[]): void; id?: string }) {
  const shelf = useLive<AssetShelf>("/api/assets", ["library"]);
  const [filter, setFilter] = useState<Filter>(NO_FILTER);
  const assets = shelf.data?.assets ?? [];
  if (shelf.data && assets.length === 0)
    return (
      <p className="muted" id={id}>
        素材棚に素材がありません。資料室の「素材」で棚に入れると選べます。
      </p>
    );
  const chosen = assets.filter((a) => value.includes(a.id));
  const toggle = (a: AssetInfo) => onChange(value.includes(a.id) ? value.filter((x) => x !== a.id) : [...value, a.id]);
  const shown = assets.filter((a) => matchAsset(a, filter) && (!filter.extra || value.includes(a.id)));
  return (
    <div className="asset-pick">
      <div className="asset-picked" aria-live="polite">
        <span className="small">選んだ素材 {chosen.length}件</span>
        {chosen.map((a) => (
          <button
            key={a.id}
            type="button"
            className="chip"
            aria-label={`「${a.name}」を外す`}
            onClick={() => toggle(a)}
          >
            {a.name}
            <Icon name="close" />
          </button>
        ))}
      </div>
      <AssetFilters
        assets={assets}
        filter={filter}
        onChange={setFilter}
        searchId={id}
        extra={
          <label className="check">
            <input
              type="checkbox"
              checked={filter.extra !== ""}
              onChange={(e) => setFilter({ ...filter, extra: e.target.checked ? "1" : "" })}
            />
            選んだ物だけ
          </label>
        }
      />
      {shown.length === 0 ? (
        <p className="muted">条件に合う素材はありません。</p>
      ) : (
        <ul className="asset-grid">
          {shown.map((a) => (
            <li key={a.id}>
              <AssetCard a={a} pressed={value.includes(a.id)} onClick={() => toggle(a)} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** プロジェクトの詳細の「使う素材」。PCでは、完了・中止するまで変えられる */
export function ProjectAssets({ project: p }: { project: ProjectDetail }) {
  const { nav } = useApp();
  const id = useId();
  const [picked, setPicked] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; stale: boolean }>();
  const open = p.status !== "completed" && p.status !== "cancelled";
  if (!p.assets.length && !(open && canEdit())) return null;
  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await call("PUT", `/api/projects/${p.id}/assets`, { assets: picked, version: p.version });
      setPicked(undefined);
    } catch (e) {
      setError({ text: errorText(e), stale: e instanceof ApiError && e.stale });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="pd-sec" aria-labelledby={`${id}-h`}>
      <h3 id={`${id}-h`}>使う素材</h3>
      {picked ? (
        <>
          <AssetPicker value={picked} onChange={setPicked} />
          <p className="muted small">変えた内容は、次に起動する社員から伝わります。</p>
          <Notice text={error?.text} />
          <div className="btns">
            <button type="button" className="btn" onClick={() => setPicked(undefined)}>
              やめる
            </button>
            <button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>
              保存する
            </button>
          </div>
        </>
      ) : (
        <>
          {p.assets.length ? (
            <ul className="plain">
              {p.assets.map((a) => (
                <li key={a.id}>
                  {a.name}
                  <span className="muted small"> {KIND[a.kind]}</span>
                  <StateTag state={a.state} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">選んでいません。</p>
          )}
          <div className="btns">
            <button type="button" className="btn sm" onClick={() => nav.open({ kind: "library", place: "assets" })}>
              素材棚を開く
            </button>
            {open && canEdit() && (
              <button type="button" className="btn sm" onClick={() => setPicked(p.assets.map((a) => a.id))}>
                使う素材を変える
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}

import type { AssetDownload, AssetInfo, AssetShelf, AssetState, ProjectDetail } from "@aidc/shared";
import { useId, useState } from "react";
import { ApiError, call, errorText, useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { sizeText } from "./Library.tsx";
import { Icon, Notice } from "./ui.tsx";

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

/** 資料室の「素材」 */
export function AssetShelfView() {
  const shelf = useLive<AssetShelf>("/api/assets", ["library"]);
  const [form, setForm] = useState<{ path: string; name?: string; source?: string } | { asset: AssetInfo }>();
  const [error, setError] = useState<string>();
  const edit = canEdit();
  const pick = async (kind: "file" | "folder") => {
    setError(undefined);
    const p = kind === "file" ? await window.aidc?.pickFile?.() : await window.aidc?.pickFolder?.();
    if (!p) return;
    if (kind === "file" && !p.endsWith(".unitypackage")) {
      setError("ファイルは .unitypackage を選んでください。ほかの素材は、入れたフォルダを登録します");
      return;
    }
    setForm({ path: p, name: (p.split(/[\\/]/).pop() ?? "").replace(/\.unitypackage$/, "") });
  };
  const assets = shelf.data?.assets ?? [];
  const downloads = shelf.data?.downloads ?? [];
  return (
    <>
      <div className="lib-head">
        <p className="muted lib-note">
          ゲームなどに使う素材を会社に一度登録し、プロジェクトの「使う素材」で選びます。社員は選ばれた素材だけを使えます。元のファイルは読むだけで、書き換えません。
          {!edit && "登録と編集はPCで行います。"}
        </p>
        {edit && !form && (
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
        <AssetForm
          key={"asset" in form ? form.asset.id : form.path}
          {...form}
          onDone={() => {
            setForm(undefined);
            void shelf.reload();
          }}
        />
      )}
      {shelf.data && assets.length === 0 && <p className="empty">素材はまだありません。</p>}
      {assets.length > 0 && (
        <section className="section">
          <h3>素材棚</h3>
          <table className="t">
            <thead>
              <tr>
                <th scope="col">名前</th>
                <th scope="col">入手先・ライセンス</th>
                <th scope="col">使っているプロジェクト</th>
              </tr>
            </thead>
            <tbody>
              {assets.map((a) => (
                <tr
                  key={a.id}
                  className={edit ? "rowlink" : undefined}
                  tabIndex={edit ? 0 : undefined}
                  aria-label={edit ? `「${a.name}」を編集` : undefined}
                  onClick={edit ? () => setForm({ asset: a }) : undefined}
                  onKeyDown={edit ? (e) => e.key === "Enter" && setForm({ asset: a }) : undefined}
                >
                  <td>
                    <span className="doc-name">
                      <Icon name={a.kind === "folder" ? "folder" : "file"} />
                      {a.name}
                      <StateTag state={a.state} />
                    </span>
                    <span className="muted small">
                      {KIND[a.kind]}・{sizeText(a.size)}・<span className="path">{a.place}</span>
                    </span>
                    {a.memo && <span className="small pre asset-sub">{a.memo}</span>}
                  </td>
                  <td>
                    {a.source || <span className="muted">入手先なし</span>}
                    <span className="muted small pre asset-sub">{a.license || "ライセンスの記入なし"}</span>
                  </td>
                  <td>
                    {a.projects.length ? (
                      a.projects.map((p) => p.title).join("、")
                    ) : (
                      <span className="muted">なし</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      {downloads.length > 0 && (
        <section className="section">
          <h3>Unity でダウンロード済み（まだ棚にない）</h3>
          <p className="muted small">
            Unity の Package Manager の「My Assets」でダウンロードした素材です。AIDC
            はファイルの名前と大きさだけを見ています。
          </p>
          <ul className="plain asset-downloads">
            {downloads.map((d) => (
              <DownloadRow
                key={d.path}
                d={d}
                edit={edit && !form}
                onAdd={() =>
                  setForm({
                    path: d.path,
                    name: d.name,
                    source: `Unity アセットストア${d.publisher ? `（${d.publisher}）` : ""}`,
                  })
                }
              />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function DownloadRow({ d, edit, onAdd }: { d: AssetDownload; edit: boolean; onAdd(): void }) {
  return (
    <li>
      <span>
        {d.name}
        <span className="muted small">
          {" "}
          {[d.publisher, d.category].filter(Boolean).join(" / ")}・{sizeText(d.size)}
        </span>
      </span>
      {edit && (
        <button type="button" className="btn sm" aria-label={`「${d.name}」を棚に入れる`} onClick={onAdd}>
          棚に入れる
        </button>
      )}
    </li>
  );
}

/** 素材の登録（path）と編集（asset） */
function AssetForm(
  props: ({ path: string; name?: string; source?: string } | { asset: AssetInfo }) & { onDone(): void },
) {
  const id = useId();
  const a = "asset" in props ? props.asset : undefined;
  const [name, setName] = useState(a?.name ?? ("name" in props ? (props.name ?? "") : ""));
  const [source, setSource] = useState(a?.source ?? ("source" in props ? (props.source ?? "") : ""));
  const [license, setLicense] = useState(a?.license ?? "");
  const [memo, setMemo] = useState(a?.memo ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const act = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await f();
      props.onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const fields = { name, source, license, memo };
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
      className="addbox"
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
        <button type="button" className="btn" onClick={props.onDone}>
          やめる
        </button>
        <button type="submit" className="btn primary" disabled={busy || !name.trim()}>
          {a ? "保存する" : "棚に入れる"}
        </button>
      </div>
    </form>
  );
}

/** プロジェクトの「使う素材」を選ぶ（作成・編集と、詳細での変更） */
export function AssetPicker({ value, onChange, id }: { value: string[]; onChange(ids: string[]): void; id?: string }) {
  const shelf = useLive<AssetShelf>("/api/assets", ["library"]);
  const assets = shelf.data?.assets ?? [];
  if (shelf.data && assets.length === 0)
    return (
      <p className="muted" id={id}>
        素材棚に素材がありません。資料室の「素材」で棚に入れると選べます。
      </p>
    );
  return (
    <ul className="plain checks" id={id}>
      {assets.map((a) => (
        <li key={a.id}>
          <label className="check">
            <input
              type="checkbox"
              checked={value.includes(a.id)}
              onChange={(e) => onChange(e.target.checked ? [...value, a.id] : value.filter((x) => x !== a.id))}
            />
            <span>
              {a.name}
              <span className="muted small">
                {" "}
                {KIND[a.kind]}・{sizeText(a.size)}
              </span>
              <StateTag state={a.state} />
            </span>
          </label>
        </li>
      ))}
    </ul>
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

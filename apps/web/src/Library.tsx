import type {
  ApplicationSummary,
  DocumentDetail,
  DocumentInfo,
  DocumentPlace,
  TrashCheck,
  TrashItem,
} from "@aidc/shared";
import { APPLICATION_TYPE_LABEL, type Placement } from "@aidc/shared";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { AssetShelfView } from "./Assets.tsx";
import { call, errorText, useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { FileBrowser, restOf } from "./FileBrowser.tsx";
import { DOCUMENT_KIND, personName, when } from "./labels.ts";
import { MarkdownView } from "./Markdown.tsx";
import { SideItem, SideList } from "./People.tsx";
import { currentLayout, isPhone } from "./phone.ts";
import { Icon, MoreMenu, Notice, PhoneRow, RadioList, Sheet, TabBar, TabPanel, WithMore } from "./ui.tsx";

// 資料室（要件「資料室」「資料の閲覧」）。部署ごと・会社の資料室を、プロジェクトと回ごとに分けて並べる。
// 資料は開いて読める：Markdown は整形、PDF はページごと、動画はプレビュー・字幕・情報、画像はそのまま

type Back = { onBack?: () => void };

/** 版のファイルの場所（Electron のメインが実行サービスに中継する） */
export const fileUrl = (id: string, version: number) =>
  window.aidc?.kind === "phone" ? `/api/documents/${id}/versions/${version}/file` : `aidc-file://doc/${id}/${version}`;

export const FILE_TYPE: Record<DocumentInfo["fileType"], string> = {
  markdown: "Markdown",
  text: "テキスト",
  pdf: "PDF",
  video: "動画",
  image: "画像",
  svg: "図（SVG）",
  subtitle: "字幕",
  other: "ファイル",
};

export function sizeText(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * 資料室のフォルダ（要件 Q129 (2)）：プロジェクト › 回（回が2つ以上あるときだけ）› 作業フォルダの中の場所
 */
function libraryPlace(docs: DocumentInfo[]) {
  const runs = new Map<string, Set<string>>();
  for (const d of docs) {
    if (d.projectId && d.runId) runs.set(d.projectId, (runs.get(d.projectId) ?? new Set()).add(d.runId));
  }
  return (d: DocumentInfo): Placement => {
    // プロジェクトのない資料（CEOが足した資料など）はいちばん上。解体した部署の資料は「旧〇〇部」に置く
    if (!d.projectId) return { base: d.folder ? [d.folder] : [], rest: [] };
    const base = [d.projectTitle ?? "削除したプロジェクト"];
    if ((runs.get(d.projectId)?.size ?? 0) > 1 && d.runSeq) base.push(`第${d.runSeq}回`);
    return { base, rest: restOf(d) };
  };
}

/** 置き場所の中の区切り：回の資料はプロジェクトと回ごと、利用申請書は専用の置き場、ほかは部署（会社）の資料 */
function groupOf(d: DocumentInfo) {
  if (d.kind === "application") return "利用申請書";
  if (d.folder) return d.folder;
  if (d.projectId)
    return `${d.projectTitle ?? "削除したプロジェクト"}${d.runSeq && d.runSeq > 1 ? ` 第${d.runSeq}回` : ""}`;
  return d.departmentId ? "部署の資料" : "会社の資料";
}

/** 前に見ていた置き場所。次に開いたときも同じ場所から見せる */
const PLACE_KEY = "aidc.library.place";

export function LibrarySheet({ place: initial, onBack }: { place?: string } & Back) {
  const { nav } = useApp();
  const phone = currentLayout() === "phone";
  const places = useLive<DocumentPlace[]>("/api/library", ["library", "org"]);
  const trash = useLive<TrashItem[]>("/api/trash", ["library"]);
  const [place, setPlace] = useState(initial ?? (phone ? undefined : (localStorage.getItem(PLACE_KEY) ?? undefined)));
  const list = places.data ?? [];
  const special = place === "trash" || place === "assets";
  // 前に見ていた場所がなくなったときと、はじめて開いたときは、資料のある場所から見せる
  const current = special
    ? undefined
    : (list.find((p) => p.id === place) ?? (phone ? undefined : (list.find((p) => p.count > 0) ?? list[0])));
  const go = (k: string) => {
    if (phone) return nav.open({ kind: "library", place: k });
    setPlace(k);
    localStorage.setItem(PLACE_KEY, k);
  };
  const company = list.filter((p) => p.id === "company");
  const departments = list.filter((p) => p.id !== "company");
  const name = (p: DocumentPlace) => (p.id === "company" ? "会社" : p.name);
  const body = (
    <>
      <Notice text={places.error} />
      {place === "trash" && <TrashView items={trash.data} error={trash.error} />}
      {place === "assets" && <AssetShelfView />}
      {current && <PlaceView key={current.id} place={current} name={name(current)} />}
    </>
  );
  if (phone && !place) {
    const row = (k: string, label: string, n?: number) => (
      <PhoneRow
        key={k}
        title={label}
        end={n ? <span className="ph-row-n">{n}</span> : undefined}
        onClick={() => go(k)}
      />
    );
    return (
      <Sheet title="資料室" onClose={nav.close} onBack={onBack}>
        <Notice text={places.error} />
        <ul className="ph-rows">{[...company, ...departments].map((p) => row(p.id, name(p), p.count))}</ul>
        <ul className="ph-rows lib-more">
          {row("assets", "素材")}
          {row("trash", "ゴミ箱", trash.data?.length)}
        </ul>
      </Sheet>
    );
  }
  if (phone)
    return (
      <Sheet
        title={place === "trash" ? "ゴミ箱" : place === "assets" ? "素材" : current ? name(current) : "資料室"}
        onClose={nav.close}
        onBack={onBack}
      >
        {body}
      </Sheet>
    );
  const item = (k: string, label: string, n: number | undefined, on: boolean) => (
    <SideItem key={k} name={label} count={n || undefined} unit="" on={on} onClick={() => go(k)} />
  );
  return (
    <Sheet
      title="資料室"
      sub="他部署の資料は、プロジェクトの参考資料に選んだときだけ社員が読めます。"
      onClose={nav.close}
      onBack={onBack}
      wide
      side={{
        nav: (
          <SideList label="保存先">
            <div>{company.map((p) => item(p.id, name(p), p.count, p === current))}</div>
            <div>{departments.map((p) => item(p.id, name(p), p.count, p === current))}</div>
            <div>
              {item("assets", "素材", undefined, place === "assets")}
              {item("trash", "ゴミ箱", trash.data?.length, place === "trash")}
            </div>
          </SideList>
        ),
      }}
    >
      {body}
    </Sheet>
  );
}

/** 1つの置き場所：資料のフォルダと、部署なら利用申請書 */
function PlaceView({ place, name }: { place: DocumentPlace; name: string }) {
  const docs = useLive<DocumentInfo[]>(`/api/library/${place.id}`, ["library", "projects"]);
  const apps = useLive<ApplicationSummary[]>(place.id !== "company" ? `/api/library/${place.id}/applications` : null, [
    "library",
    "inbox",
    "projects",
  ]);
  const [adding, setAdding] = useState(false);
  const [tab, setTab] = useState<"docs" | "apps">("docs");
  const tabsId = useId();
  // 利用申請書は専用のタブに出す
  const rows = useMemo(() => (docs.data ?? []).filter((d) => d.kind !== "application"), [docs.data]);
  const placeOf = useMemo(() => libraryPlace(rows), [rows]);
  const files = docs.data && (
    <FileBrowser
      docs={rows}
      place={placeOf}
      rootLabel={name}
      tools={
        <button type="button" className="btn" onClick={() => setAdding(true)}>
          <Icon name="plus" />
          資料を追加
        </button>
      }
    />
  );
  return (
    <>
      <Notice text={docs.error} />
      {apps.data?.length ? (
        <>
          <div className="in-tabs">
            <TabBar<"docs" | "apps">
              id={tabsId}
              label={name}
              tabs={[
                ["docs", "資料"],
                ["apps", `利用申請書 ${apps.data.length}`],
              ]}
              value={tab}
              onChange={setTab}
            />
          </div>
          <TabPanel id={tabsId} value={tab}>
            {tab === "docs" ? files : <ApplicationTable rows={apps.data} />}
          </TabPanel>
        </>
      ) : (
        files
      )}
      {adding && (
        <Sheet
          className="side"
          title="資料を追加"
          sub={name}
          onClose={() => setAdding(false)}
          onBack={currentLayout() === "phone" ? () => setAdding(false) : undefined}
        >
          <AddDocument place={place} onDone={() => setAdding(false)} />
        </Sheet>
      )}
    </>
  );
}

// ── ゴミ箱（要件「資料の削除とゴミ箱」）─────────────

type TrashConfirm = { kind: "one"; item: TrashItem } | { kind: "all" };

function TrashView({ items, error }: { items?: TrashItem[]; error?: string }) {
  const [confirm, setConfirm] = useState<TrashConfirm>();
  const [err, setErr] = useState<string>();
  const act = async (f: () => Promise<unknown>) => {
    setErr(undefined);
    try {
      await f();
      setConfirm(undefined);
    } catch (e) {
      setErr(errorText(e));
    }
  };
  const remove = (c: TrashConfirm) =>
    act(() => (c.kind === "all" ? call("DELETE", "/api/trash") : call("DELETE", `/api/trash/${c.item.id}`)));
  return (
    <>
      <div className="sec-bar">
        <div className="lib-title">
          {!isPhone() && <h3>ゴミ箱</h3>}
          <p className="muted">移してから30日たつと自動で削除します。{isPhone() && "元に戻す操作はPCで行います。"}</p>
        </div>
        {(items?.length ?? 0) > 0 && !confirm && !isPhone() && (
          <button type="button" className="btn danger" onClick={() => setConfirm({ kind: "all" })}>
            ゴミ箱を空にする
          </button>
        )}
      </div>
      <Notice text={error ?? err} />
      {confirm && (
        <div className="confirm-bar" role="alert">
          <span className="confirm-text">
            {confirm.kind === "all"
              ? `ゴミ箱の資料${items?.length ?? 0}件を完全に削除します。元に戻せません。`
              : `「${confirm.item.title}」を完全に削除します。すべての版のファイルを削除し、元に戻せません。`}
          </span>
          <button type="button" className="btn" onClick={() => setConfirm(undefined)}>
            キャンセル
          </button>
          <button type="button" className="btn danger-fill" onClick={() => void remove(confirm)}>
            完全に削除する
          </button>
        </div>
      )}
      {items?.length === 0 && <p className="empty">ゴミ箱は空です。</p>}
      {(items?.length ?? 0) > 0 && currentLayout() === "phone" && (
        <ul className="ph-rows still">
          {items?.map((t) => (
            <li key={t.id} className="ph-row">
              <span className="ph-row-text">
                <span className="ph-row-title">{t.title}</span>
                <span className="ph-row-sub">
                  {t.from}・あと{t.daysLeft}日
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {(items?.length ?? 0) > 0 && currentLayout() !== "phone" && (
        <table className="t">
          <thead>
            <tr>
              <th scope="col">名前</th>
              <th scope="col">元の保存先</th>
              <th scope="col">移した日時</th>
              <th scope="col" className="num">
                自動削除まで
              </th>
              <th scope="col">
                <span className="sr-only">操作</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {items?.map((t) => (
              <tr key={t.id}>
                <td>
                  {t.title}
                  <span className="muted">・{DOCUMENT_KIND[t.kind]}</span>
                </td>
                <td>{t.from}</td>
                <td className="nowrap">{when(t.trashedAt)}</td>
                <td className="num nowrap">{t.daysLeft}日</td>
                <td className="nowrap">
                  <div className="row-actions" hidden={isPhone()}>
                    <button
                      type="button"
                      className="btn quiet"
                      onClick={() => void act(() => call("POST", `/api/trash/${t.id}/restore`))}
                    >
                      元に戻す
                    </button>
                    <button
                      type="button"
                      className="btn quiet danger"
                      onClick={() => setConfirm({ kind: "one", item: t })}
                    >
                      完全に削除
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

/** 外部ツール・サービスの利用申請書。承認はプロジェクトの回の間だけ有効 */
function ApplicationTable({ rows }: { rows: ApplicationSummary[] }) {
  const { nav } = useApp();
  const open = (a: ApplicationSummary) => a.documentId && nav.open({ kind: "document", id: a.documentId });
  if (currentLayout() === "phone")
    return (
      <ul className="ph-rows">
        {rows.map((a) => (
          <PhoneRow
            key={a.requestId}
            title={a.service}
            sub={[a.expired ? "期限切れ" : "有効", a.scope, a.period].filter(Boolean).join("・")}
            gone={a.expired}
            onClick={() => open(a)}
          />
        ))}
      </ul>
    );
  return (
    <table className="t">
      <thead>
        <tr>
          <th scope="col">ツール・サービス</th>
          <th scope="col">承認範囲</th>
          <th scope="col">期間</th>
          <th scope="col">プロジェクト</th>
          <th scope="col" className="num">
            利用実績
          </th>
          <th scope="col">状態</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((a) => (
          <tr
            key={a.requestId}
            className={a.expired ? "rowlink fired" : "rowlink"}
            tabIndex={0}
            onClick={() => open(a)}
            onKeyDown={(e) => e.key === "Enter" && open(a)}
          >
            <td className="nowrap">
              {a.type !== "service" && `${APPLICATION_TYPE_LABEL[a.type]}：`}
              {a.service}
            </td>
            <td>{a.scope || "—"}</td>
            <td>{a.period || "—"}</td>
            <td>
              {a.projectTitle}
              {a.runSeq > 1 && `第${a.runSeq}回`}
            </td>
            <td className="num">{a.type === "service" ? `${a.uses}件の作業` : "—"}</td>
            <td className="nowrap">
              <span className={a.expired ? "kind" : "kind ceo"}>
                {a.expired ? "期限切れ" : a.type === "service" ? "有効" : "対応済み"}
              </span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** CEOが資料を追加する。本文を書くか、PCのファイルを選ぶ */
function AddDocument({ place, onDone }: { place: DocumentPlace; onDone(): void }) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [path, setPath] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const pick = window.aidc?.pickFile;
  const [mode, setMode] = useState<"file" | "text">(pick ? "file" : "text");
  const first = useRef<HTMLButtonElement>(null);
  const save = async () => {
    if (mode === "file" && !path) {
      setError("ファイルを選んでください。");
      first.current?.focus();
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await call("POST", "/api/documents", { place: place.id, title, ...(mode === "file" ? { path } : { body }) });
      onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="asset-form"
      aria-label={`${place.name}に資料を追加`}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <p className="muted">
        {place.id === "company"
          ? "すべての部署の社員が読めるようになります。"
          : `${place.name}の社員が読めるようになります。`}
      </p>
      {pick && (
        <div className="field">
          <span className="lab">追加する方法</span>
          <RadioList<"file" | "text">
            label="追加する方法"
            options={[
              { value: "file", label: "ファイルを選ぶ" },
              { value: "text", label: "本文を書く" },
            ]}
            value={mode}
            onChange={setMode}
          />
        </div>
      )}
      {mode === "file" ? (
        <div className="field">
          <span className="lab">ファイル</span>
          <div className="picked">
            {path && <span>{path.split(/[\\/]/).pop()}</span>}
            <button
              type="button"
              className="btn sm"
              ref={first}
              onClick={async () => {
                const p = await pick?.();
                if (p) setPath(p);
              }}
            >
              {path ? "選び直す" : "選ぶ"}
            </button>
          </div>
        </div>
      ) : (
        <div className="field">
          <label htmlFor="ad-body">本文</label>
          <textarea
            id="ad-body"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder={"例：\n# 表現ルール\n- 敬体で書く"}
          />
          <span className="help">Markdown で書けます。</span>
        </div>
      )}
      <div className="field">
        <label htmlFor="ad-title">名前</label>
        <input
          id="ad-title"
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={mode === "file" ? "空欄ならファイル名" : "例：表現ルール"}
        />
      </div>
      <Notice text={error} />
      <div className="btns">
        <span className="grow" />
        <button type="button" className="btn" onClick={onDone}>
          キャンセル
        </button>
        <button type="submit" className="btn primary" disabled={busy}>
          追加
        </button>
      </div>
    </form>
  );
}

// ── 資料の詳細 ─────────────────────────────

const RESULT = { accepted: "受理", returned: "差し戻し", pending: "確認中" } as const;

export function DocumentSheet({ id, version: initial, onBack }: { id: string; version?: number } & Back) {
  const { org, nav } = useApp();
  const [version, setVersion] = useState(initial);
  const res = useLive<DocumentDetail>(`/api/documents/${id}${version ? `?version=${version}` : ""}`, [
    "library",
    "projects",
  ]);
  const d = res.data;
  const place = d
    ? d.departmentId
      ? (org?.departments.find((x) => x.id === d.departmentId)?.name ?? "")
      : d.folder
        ? `会社・${d.folder}`
        : "会社"
    : "";
  const shown = d?.versions.find((v) => v.version === d.shownVersion);
  const [check, setCheck] = useState<TrashCheck>();
  const [err, setErr] = useState<string>();
  /** 押した直後の印（保存を待たずに見せる） */
  const [forCeo, setForCeo] = useState<boolean>();
  const startTrash = async () => {
    setErr(undefined);
    try {
      setCheck(await call<TrashCheck>("POST", "/api/documents/trash-check", { ids: [id] }));
    } catch (e) {
      setErr(errorText(e));
    }
  };
  const doTrash = async () => {
    try {
      await call("POST", "/api/documents/trash", { ids: [id] });
      if (onBack) onBack();
      else nav.close();
    } catch (e) {
      setErr(errorText(e));
    }
  };
  const blocked = check?.blocked[0];
  const phone = currentLayout() === "phone";
  const [tab, setTab] = useState<"body" | "info">("body");
  const tabsId = useId();
  const versions = d && d.versions.length > 1 && (
    <select
      className="doc-ver"
      aria-label="版"
      value={d.shownVersion}
      onChange={(e) => setVersion(Number(e.target.value))}
    >
      {d.versions.map((v) => (
        <option key={v.version} value={v.version}>
          第{v.version}版{v.version === d.version ? "（最新）" : ""}
        </option>
      ))}
    </select>
  );
  return (
    <Sheet
      title={d?.title ?? "資料"}
      sub={
        d
          ? [place, personName(org, shown?.authorId ?? d.authorId), when(shown?.createdAt ?? d.updatedAt)].join("・")
          : undefined
      }
      onClose={nav.close}
      onBack={onBack}
      wide
      actions={
        <>
          {!phone && versions}
          {d && !d.trashedAt && (
            <MoreMenu items={[{ label: "ゴミ箱に移す", danger: true, onSelect: () => void startTrash() }]} />
          )}
        </>
      }
      banner={
        check && (
          <div className="confirm-bar" role="alert">
            <span className="confirm-text">
              {blocked
                ? `ゴミ箱に移せません。${blocked.reason}。`
                : (check.records[0]?.note ?? "ゴミ箱に移します。30日間は元に戻せます。")}
            </span>
            <button type="button" className="btn sm" onClick={() => setCheck(undefined)}>
              {blocked ? "閉じる" : "キャンセル"}
            </button>
            {!blocked && (
              <button type="button" className="btn sm danger-fill" onClick={() => void doTrash()}>
                ゴミ箱に移す
              </button>
            )}
          </div>
        )
      }
      tabs={
        <TabBar<"body" | "info">
          id={tabsId}
          label="資料"
          tabs={[
            ["body", "内容"],
            ["info", "情報"],
          ]}
          value={tab}
          onChange={setTab}
        />
      }
    >
      <TabPanel id={tabsId} value={tab}>
        <Notice text={res.error ?? err} />
        {d?.trashedAt && <p className="muted">この資料はゴミ箱にあります。</p>}
        {d && shown && tab === "body" && (
          <>
            {phone && versions && <div className="doc-ver-row">{versions}</div>}
            <Viewer doc={d} fileType={shown.fileType} />
          </>
        )}
        {d && tab === "info" && (
          <DocumentFacts
            doc={d}
            place={place}
            forCeo={forCeo ?? d.forCeo}
            onForCeo={(on) => {
              setErr(undefined);
              setForCeo(on);
              call("PUT", `/api/documents/${id}/for-ceo`, { forCeo: on }).catch((x) => {
                setForCeo(undefined);
                setErr(errorText(x));
              });
            }}
            onVersion={(v) => {
              setVersion(v);
              setTab("body");
            }}
          />
        )}
      </TabPanel>
    </Sheet>
  );
}

/** 資料の「情報」：基本、提出履歴、利用状況 */
function DocumentFacts({
  doc: d,
  place,
  forCeo,
  onForCeo,
  onVersion,
}: {
  doc: DocumentDetail;
  place: string;
  forCeo: boolean;
  onForCeo(on: boolean): void;
  onVersion(v: number): void;
}) {
  const { org, nav } = useApp();
  return (
    <div className="grouped">
      <section className="section">
        <h3>基本</h3>
        <dl className="kv">
          <dt>保存先</dt>
          <dd>{place}</dd>
          <dt>種類</dt>
          <dd>
            {DOCUMENT_KIND[d.kind]}・{FILE_TYPE[d.fileType]}・{sizeText(d.size)}
          </dd>
          {d.projectId && (
            <>
              <dt>プロジェクト</dt>
              <dd>
                <button
                  type="button"
                  className="link"
                  onClick={() => nav.open({ kind: "project", id: d.projectId as string })}
                >
                  {d.projectTitle}
                </button>
              </dd>
            </>
          )}
          {!d.trashedAt && (
            <>
              <dt>CEO向け</dt>
              <dd>
                <label className="check">
                  <input type="checkbox" checked={forCeo} onChange={(e) => onForCeo(e.target.checked)} />
                  Message でほかの資料より先に出す
                </label>
              </dd>
            </>
          )}
        </dl>
      </section>
      {d.submissions.length > 0 && (
        <section className="section">
          <h3>提出履歴</h3>
          <ul className="plain doc-log">
            {d.submissions.map((s) => (
              <li key={`${s.version}-${s.attempt}-${s.submittedAt}`}>
                <button type="button" className="link" onClick={() => onVersion(s.version)}>
                  第{s.version}版
                </button>
                <span className={s.result === "returned" ? "kind warn" : "kind"}>{RESULT[s.result]}</span>
                <span className="muted small">
                  提出 {personName(org, s.submitterId)}・確認 {personName(org, s.reviewerId)}・{when(s.submittedAt)}
                </span>
                {s.comment && <p>{s.comment}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="section">
        <h3>利用状況</h3>
        {d.referencedBy.length === 0 && d.uses.length === 0 && <p className="muted">まだ使われていません。</p>}
        {d.referencedBy.length > 0 && (
          <dl className="kv">
            <dt>参考資料</dt>
            <dd>
              {d.referencedBy.map((r) => (
                <div key={r.projectId}>
                  <button type="button" className="link" onClick={() => nav.open({ kind: "project", id: r.projectId })}>
                    {r.title}
                  </button>
                  <span className="muted small"> 第{r.version}版</span>
                </div>
              ))}
            </dd>
          </dl>
        )}
        {d.uses.length > 0 && (
          <dl className="kv">
            <dt>読んだ社員</dt>
            <dd>
              {d.uses.map((u) => (
                <div key={`${u.at}-${u.employeeId}`}>
                  {personName(org, u.employeeId)}
                  <span className="muted small">
                    {" "}
                    第{u.version}版・{when(u.at)}
                  </span>
                </div>
              ))}
            </dd>
          </dl>
        )}
      </section>
    </div>
  );
}

/** スマホでは、これより大きいPDF・画像・動画は軽い表示を先に出し、元のファイルは選んだときだけ送る */
export const LIGHT_BYTES = 2 * 1024 * 1024;

function Viewer({ doc, fileType }: { doc: DocumentDetail; fileType: DocumentInfo["fileType"] }) {
  const url = fileUrl(doc.id, doc.shownVersion);
  const [full, setFull] = useState(false);
  const heavy =
    (fileType === "pdf" || fileType === "image" || fileType === "svg" || fileType === "video") &&
    doc.size > LIGHT_BYTES;
  if (isPhone() && heavy && !full) return <LightView doc={doc} fileType={fileType} onOpen={() => setFull(true)} />;
  switch (fileType) {
    case "markdown":
      return <MarkdownView text={doc.body ?? ""} />;
    case "text":
    case "subtitle":
      return <div className="doc-body pre">{doc.body}</div>;
    case "pdf":
      return <PdfView url={url} />;
    case "image":
    case "svg":
      return (
        <div className={fileType === "svg" ? "doc-image svg" : "doc-image"}>
          <img src={url} alt={doc.title} />
        </div>
      );
    case "video":
      return <VideoView doc={doc} url={url} />;
    default:
      return (
        <p className="muted">
          この形式（{doc.fileName}）は画面で表示できません。大きさは{sizeText(doc.size)}です。
        </p>
      );
  }
}

/**
 * スマホの軽い表示（要件「成果物の確認」）：大きなファイルは送らずに、内容の手がかり（動画なら字幕の抜粋）と
 * 種類・大きさを先に出す。「元のファイルを開く」を押したときだけ元のファイルを送る
 */
function LightView({
  doc,
  fileType,
  onOpen,
}: {
  doc: DocumentDetail;
  fileType: DocumentInfo["fileType"];
  onOpen(): void;
}) {
  const { org } = useApp();
  const subs = useLive<DocumentInfo[]>(fileType === "video" ? `/api/library/${doc.departmentId ?? "company"}` : null, [
    "library",
  ]);
  const base = doc.fileName.replace(/\.[^.]+$/, "");
  const track = subs.data?.find(
    (x) =>
      x.fileType === "subtitle" && (x.fileName.replace(/\.[^.]+$/, "") === base || x.title === `${doc.title}の字幕`),
  );
  const sub = useLive<DocumentDetail>(track ? `/api/documents/${track.id}` : null, ["library"]);
  // 字幕から時刻と番号を除いた最初の数行
  const lines = (sub.data?.body ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && l !== "WEBVTT" && !/^\d+$/.test(l) && !/-->/.test(l))
    .slice(0, 8);
  return (
    <section className="light" aria-label="軽い表示">
      <dl className="vinfo">
        {(
          [
            ["種類", FILE_TYPE[fileType] ?? fileType],
            ["大きさ", sizeText(doc.size)],
            ["作成者", personName(org, doc.authorId)],
            ["版", `第${doc.shownVersion}版`],
          ] as const
        ).map(([k, v]) => (
          <div key={k} className="kv-row">
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {lines.length > 0 && (
        <>
          <h3 className="light-h">字幕の抜粋</h3>
          <p className="light-text">{lines.join(" ")}</p>
        </>
      )}
      <p className="muted small">
        大きなファイルのため、元のファイルは開いたときだけPCから送ります（通信量が多くなります）。
      </p>
      <button type="button" className="btn" onClick={onOpen}>
        元のファイルを開く（{sizeText(doc.size)}）
      </button>
    </section>
  );
}

/** PDF をページごとに描く（pdf.js） */
function PdfView({ url }: { url: string }) {
  const box = useRef<HTMLElement>(null);
  const [state, setState] = useState<{ pages: number } | { error: string }>();
  useEffect(() => {
    let cancelled = false;
    const el = box.current;
    if (!el) return;
    el.replaceChildren();
    void (async () => {
      try {
        const pdfjs = await import("pdfjs-dist");
        const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
        pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
        const pdf = await pdfjs.getDocument({
          url,
          cMapUrl: new URL("pdfjs/cmaps/", document.baseURI).href,
          cMapPacked: true,
          standardFontDataUrl: new URL("pdfjs/standard_fonts/", document.baseURI).href,
        }).promise;
        if (cancelled) return;
        setState({ pages: pdf.numPages });
        for (let n = 1; n <= pdf.numPages && !cancelled; n++) {
          const page = await pdf.getPage(n);
          // 表示の幅（余白と枠を除く）に合わせる。大きくても2倍まで
          const width = el.clientWidth - 34;
          const scale = Math.max(0.5, Math.min(2, width / page.getViewport({ scale: 1 }).width));
          const viewport = page.getViewport({ scale: scale * window.devicePixelRatio });
          const wrap = document.createElement("div");
          wrap.className = "page";
          const canvas = document.createElement("canvas");
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          canvas.style.width = `${viewport.width / window.devicePixelRatio}px`;
          canvas.setAttribute("role", "img");
          canvas.setAttribute("aria-label", `${n}ページ`);
          const no = document.createElement("span");
          no.className = "pno";
          no.textContent = `${n} / ${pdf.numPages}`;
          wrap.append(canvas, no);
          el.append(wrap);
          await page.render({ canvas, viewport }).promise;
        }
      } catch (e) {
        if (!cancelled) setState({ error: `PDFを表示できませんでした（${errorText(e)}）` });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [url]);
  return (
    <>
      {state && "error" in state && <Notice text={state.error} />}
      {state && "pages" in state && <p className="muted small">{state.pages}ページ</p>}
      <section className="pdf" ref={box} aria-label="PDFのページ" />
    </>
  );
}

/** 動画のプレビュー、字幕（同じ置き場所の、名前が同じ字幕の資料）、情報 */
function VideoView({ doc, url }: { doc: DocumentDetail; url: string }) {
  const { org } = useApp();
  const [duration, setDuration] = useState<number>();
  const subs = useLive<DocumentInfo[]>(`/api/library/${doc.departmentId ?? "company"}`, ["library"]);
  const base = doc.fileName.replace(/\.[^.]+$/, "");
  const track = subs.data?.find(
    (x) =>
      x.fileType === "subtitle" &&
      x.fileName.endsWith(".vtt") &&
      (x.fileName.replace(/\.[^.]+$/, "") === base || x.title === `${doc.title}の字幕`),
  );
  const info: [string, ReactNode][] = [
    ["長さ", duration ? `${Math.floor(duration / 60)}分${Math.round(duration % 60)}秒` : "読み込み中"],
    ["作成者", personName(org, doc.authorId)],
    ["版", `第${doc.shownVersion}版`],
    ["関連するプロジェクト", doc.projectTitle ?? "なし"],
    ["字幕", track ? track.title : "なし"],
    ["大きさ", sizeText(doc.size)],
  ];
  return (
    <div className="videobox">
      {/* biome-ignore lint/a11y/useMediaCaption: 字幕の資料があれば track で付ける */}
      <video controls preload="metadata" src={url} onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}>
        {track && <track kind="subtitles" srcLang="ja" label="日本語" src={fileUrl(track.id, track.version)} default />}
      </video>
      <dl className="vinfo">
        {info.map(([k, v]) => (
          <div key={k} className="kv-row">
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

// ── 参考資料を資料室から選ぶ ─────────────────────────────

/** プロジェクトの参考資料を資料室から選ぶ。選んだ時点の版を読ませる */
export type PickedRef = { id: string; title: string; place: string; version?: number };

export function RefPicker({ value, onChange }: { value: PickedRef[]; onChange(refs: PickedRef[]): void }) {
  const places = useLive<DocumentPlace[]>("/api/library", ["library", "org"]);
  const [place, setPlace] = useState<string>();
  const [query, setQuery] = useState("");
  const list = (places.data ?? []).filter((p) => p.count > 0);
  const current = list.find((p) => p.id === place) ?? list[0];
  const docs = useLive<DocumentInfo[]>(current ? `/api/library/${current.id}` : null, ["library"]);
  const words = query.trim().toLowerCase();
  const shown = (docs.data ?? []).filter(
    (d) => !words || [d.title, d.fileName, d.projectTitle ?? ""].join(" ").toLowerCase().includes(words),
  );
  // プロジェクトごとに分けて並べる
  const groups = [...new Set(shown.map(groupOf))].map((g) => ({ g, items: shown.filter((d) => groupOf(d) === g) }));
  if (places.data && list.length === 0) return <p className="muted">資料室に資料がありません。</p>;
  return (
    <div className="refpick">
      <div className="hist-bar">
        <select aria-label="保存先" value={current?.id ?? ""} onChange={(e) => setPlace(e.target.value)}>
          {list.map((p) => (
            <option key={p.id} value={p.id}>
              {p.id === "company" ? "会社" : p.name}
            </option>
          ))}
        </select>
        <label className="fb-search">
          <Icon name="search" />
          <input
            type="search"
            aria-label="資料を探す"
            placeholder="名前・プロジェクトで探す"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </div>
      {docs.data && shown.length === 0 && <p className="muted">条件に合う資料はありません。</p>}
      {groups.map(({ g, items }) => (
        <fieldset key={g} className="ref-group">
          <legend>{g}</legend>
          {items.map((d) => (
            <label key={d.id} className="check">
              <input
                type="checkbox"
                checked={value.some((x) => x.id === d.id)}
                onChange={(e) =>
                  onChange(
                    e.target.checked
                      ? [...value, { id: d.id, title: d.title, place: current?.name ?? "" }]
                      : value.filter((x) => x.id !== d.id),
                  )
                }
              />
              <span>{d.title}</span>
            </label>
          ))}
        </fieldset>
      ))}
    </div>
  );
}

import type { ApplicationSummary, DocumentDetail, DocumentInfo, DocumentPlace } from "@aidc/shared";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { call, errorText, useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { DOCUMENT_KIND, personName, when } from "./labels.ts";
import { Icon, Notice, Sheet } from "./ui.tsx";

// 資料室（要件「資料室」「資料の閲覧」）。部署ごと・会社の資料室を、プロジェクトと回ごとに分けて並べる。
// 資料は開いて読める：Markdown は整形、PDF はページごと、動画はプレビュー・字幕・情報、画像はそのまま

type Back = { onBack?: () => void };

/** 版のファイルの場所（Electron のメインが実行サービスに中継する） */
export const fileUrl = (id: string, version: number) => `aidc-file://doc/${id}/${version}`;

export const FILE_TYPE: Record<DocumentInfo["fileType"], string> = {
  markdown: "Markdown",
  text: "テキスト",
  pdf: "PDF",
  video: "動画",
  image: "画像",
  subtitle: "字幕",
  other: "ファイル",
};

export function sizeText(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** 置き場所の中の区切り：回の資料はプロジェクトと回ごと、利用申請書は専用の置き場、ほかは部署（会社）の資料 */
function groupOf(d: DocumentInfo) {
  if (d.kind === "application") return "利用申請書";
  if (d.folder) return d.folder;
  if (d.projectId)
    return `プロジェクト「${d.projectTitle ?? "削除したプロジェクト"}」${d.runSeq ? `第${d.runSeq}回` : ""}`;
  return d.departmentId ? "部署の資料" : "会社の資料";
}

export function LibrarySheet({ place: initial, onBack }: { place?: string } & Back) {
  const { nav } = useApp();
  const places = useLive<DocumentPlace[]>("/api/library", ["library", "org"]);
  const [place, setPlace] = useState(initial);
  const current = places.data?.find((p) => p.id === place) ?? places.data?.[0];
  const docs = useLive<DocumentInfo[]>(current ? `/api/library/${current.id}` : null, ["library", "projects"]);
  const [adding, setAdding] = useState(false);
  const apps = useLive<ApplicationSummary[]>(
    current && current.id !== "company" ? `/api/library/${current.id}/applications` : null,
    ["library", "inbox", "projects"],
  );
  const groups = useMemo(() => {
    const m = new Map<string, DocumentInfo[]>();
    for (const d of docs.data ?? []) {
      if (d.kind === "application") continue; // 利用申請書は専用の置き場に出す
      m.set(groupOf(d), [...(m.get(groupOf(d)) ?? []), d]);
    }
    return [...m.entries()];
  }, [docs.data]);
  return (
    <Sheet
      title="資料室"
      sub="部署ごとに成果物と途中の資料を保管します。他部署の資料は、プロジェクトの参考資料に指定したときだけ参照されます。"
      onClose={nav.close}
      onBack={onBack}
      wide
    >
      <div className="seg" role="tablist" aria-label="資料室">
        {(places.data ?? []).map((p) => (
          <button
            key={p.id}
            type="button"
            role="tab"
            aria-selected={p.id === current?.id}
            className={p.id === current?.id ? "active" : ""}
            onClick={() => {
              setPlace(p.id);
              setAdding(false);
            }}
          >
            {p.name}
            <span className="muted">（{p.count}）</span>
          </button>
        ))}
      </div>
      <Notice text={places.error ?? docs.error} />
      {current && (
        <div className="lib-head">
          <p className="muted lib-note">
            {current.id === "company"
              ? "会社共通の資料は、すべての部署から参照できます。解体した部署の資料は「旧〇〇部」にあります。"
              : `${current.name}の部長とメンバーが、担当の作業に必要な範囲で参照します。`}
          </p>
          {!adding && (
            <button type="button" className="btn" onClick={() => setAdding(true)}>
              <Icon name="plus" />
              資料を追加
            </button>
          )}
        </div>
      )}
      {current && adding && <AddDocument place={current} onDone={() => setAdding(false)} />}
      {docs.data?.length === 0 && <p className="empty">資料はまだありません。</p>}
      {groups.map(([g, rows]) => (
        <section key={g} className="section">
          <h3>{g}</h3>
          <DocTable rows={rows} />
        </section>
      ))}
      {(apps.data?.length ?? 0) > 0 && (
        <section className="section">
          <h3>利用申請書</h3>
          <ApplicationTable rows={apps.data ?? []} />
        </section>
      )}
    </Sheet>
  );
}

function DocTable({ rows }: { rows: DocumentInfo[] }) {
  const { org, nav } = useApp();
  const open = (d: DocumentInfo) => nav.open({ kind: "document", id: d.id });
  return (
    <table className="t">
      <thead>
        <tr>
          <th scope="col">名前</th>
          <th scope="col">種類</th>
          <th scope="col">作成</th>
          <th scope="col" className="num">
            版
          </th>
          <th scope="col">更新</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((d) => (
          <tr
            key={d.id}
            className="rowlink"
            tabIndex={0}
            onClick={() => open(d)}
            onKeyDown={(e) => e.key === "Enter" && open(d)}
          >
            <td>
              <span className="doc-name">
                <Icon name="file" />
                {d.title}
              </span>
              <span className="muted small">
                {FILE_TYPE[d.fileType]}・{sizeText(d.size)}
              </span>
            </td>
            <td className="nowrap">{DOCUMENT_KIND[d.kind]}</td>
            <td className="nowrap">{personName(org, d.authorId)}</td>
            <td className="num">第{d.version}版</td>
            <td className="nowrap">{when(d.updatedAt)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** 外部ツール・サービスの利用申請書。承認はプロジェクトの回の間だけ有効 */
function ApplicationTable({ rows }: { rows: ApplicationSummary[] }) {
  const { nav } = useApp();
  const open = (a: ApplicationSummary) => a.documentId && nav.open({ kind: "document", id: a.documentId });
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
            <td className="nowrap">{a.service}</td>
            <td>{a.scope || "—"}</td>
            <td>{a.period}</td>
            <td>
              {a.projectTitle}
              {a.runSeq > 1 && `第${a.runSeq}回`}
            </td>
            <td className="num">{a.uses}件の作業</td>
            <td className="nowrap">
              <span className={a.expired ? "kind" : "kind ceo"}>{a.expired ? "期限切れ" : "有効"}</span>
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
  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await call("POST", "/api/documents", { place: place.id, title, ...(path ? { path } : { body }) });
      onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="addbox"
      aria-label={`${place.name}に資料を追加`}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="field">
        <label htmlFor="ad-title">資料の名前</label>
        <input
          id="ad-title"
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={path ? "省くとファイル名" : "表現ルール"}
        />
      </div>
      {path ? (
        <div className="field">
          <span className="lab">ファイル</span>
          <div className="picked">
            <span>{path.split(/[\\/]/).pop()}</span>
            <button type="button" className="btn sm" onClick={() => setPath(undefined)}>
              選び直す
            </button>
          </div>
        </div>
      ) : (
        <div className="field">
          <label htmlFor="ad-body">本文（Markdown）</label>
          <textarea
            id="ad-body"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder={"# 表現ルール\n- 敬体で書く"}
          />
        </div>
      )}
      <Notice text={error} />
      <div className="btns">
        {pick && !path && (
          <button
            type="button"
            className="btn"
            onClick={async () => {
              const p = await pick();
              if (p) setPath(p);
            }}
          >
            ファイルを選ぶ
          </button>
        )}
        <span className="grow" />
        <button type="button" className="btn" onClick={onDone}>
          やめる
        </button>
        <button type="submit" className="btn primary" disabled={busy}>
          追加する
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
      ? `${org?.departments.find((x) => x.id === d.departmentId)?.name ?? ""}の資料室`
      : d.folder
        ? `会社の資料室・${d.folder}`
        : "会社の資料室"
    : "";
  const shown = d?.versions.find((v) => v.version === d.shownVersion);
  return (
    <Sheet
      title={d?.title ?? "資料"}
      sub={
        d
          ? `${place}・${DOCUMENT_KIND[d.kind]}・第${d.shownVersion}版${d.shownVersion < d.version ? `（最新は第${d.version}版）` : ""}・${personName(org, shown?.authorId ?? d.authorId)}・${when(shown?.createdAt ?? d.updatedAt)}`
          : undefined
      }
      onClose={nav.close}
      onBack={onBack}
      wide
    >
      <Notice text={res.error} />
      {d && d.versions.length > 1 && (
        <div className="field inline">
          <label htmlFor="doc-ver">版</label>
          <select id="doc-ver" value={d.shownVersion} onChange={(e) => setVersion(Number(e.target.value))}>
            {d.versions.map((v) => (
              <option key={v.version} value={v.version}>
                第{v.version}版{v.version === d.version ? "（最新）" : ""}・{when(v.createdAt)}
              </option>
            ))}
          </select>
        </div>
      )}
      {d && shown && <Viewer doc={d} fileType={shown.fileType} />}
      {d && d.submissions.length > 0 && (
        <section className="section">
          <h3>提出履歴</h3>
          <table className="t">
            <thead>
              <tr>
                <th scope="col">版</th>
                <th scope="col">提出</th>
                <th scope="col">確認</th>
                <th scope="col">結果</th>
              </tr>
            </thead>
            <tbody>
              {d.submissions.map((s) => (
                <tr
                  key={`${s.version}-${s.attempt}-${s.submittedAt}`}
                  className={s.version === d.shownVersion ? "rowlink on" : "rowlink"}
                  tabIndex={0}
                  onClick={() => setVersion(s.version)}
                  onKeyDown={(e) => e.key === "Enter" && setVersion(s.version)}
                >
                  <td className="nowrap">第{s.version}版</td>
                  <td className="nowrap">
                    {personName(org, s.submitterId)}・{when(s.submittedAt)}
                  </td>
                  <td className="nowrap">{personName(org, s.reviewerId)}</td>
                  <td>
                    <span className={s.result === "returned" ? "kind warn" : "kind"}>{RESULT[s.result]}</span>
                    {s.comment && <span className="muted"> {s.comment}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      {d && (
        <section className="section">
          <h3>利用状況</h3>
          {d.referencedBy.length === 0 && d.uses.length === 0 && <p className="muted">まだ使われていません。</p>}
          {d.referencedBy.length > 0 && (
            <p>
              参考資料に指定しているプロジェクト：
              {d.referencedBy.map((r, i) => (
                <span key={r.projectId}>
                  {i > 0 && "、"}
                  <button type="button" className="link" onClick={() => nav.open({ kind: "project", id: r.projectId })}>
                    {r.title}
                  </button>
                  （第{r.version}版）
                </span>
              ))}
            </p>
          )}
          {d.uses.length > 0 && (
            <ul className="plain">
              {d.uses.map((u) => (
                <li key={`${u.at}-${u.employeeId}`}>
                  {when(u.at)} {personName(org, u.employeeId)}が第{u.version}版を読みました
                  {u.projectTitle && `（${u.projectTitle}${u.runSeq && u.runSeq > 1 ? `第${u.runSeq}回` : ""}）`}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </Sheet>
  );
}

function Viewer({ doc, fileType }: { doc: DocumentDetail; fileType: DocumentInfo["fileType"] }) {
  const url = fileUrl(doc.id, doc.shownVersion);
  switch (fileType) {
    case "markdown":
      return <MarkdownView text={doc.body ?? ""} />;
    case "text":
    case "subtitle":
      return <div className="doc-body pre">{doc.body}</div>;
    case "pdf":
      return <PdfView url={url} />;
    case "image":
      return (
        <div className="doc-image">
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

/** Markdown を整形して表示する。HTML は書かれていても表示しない。外の画像は読み込まない */
export function MarkdownView({ text }: { text: string }) {
  return (
    <div className="doc-body md">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) =>
            href?.startsWith("https://") ? (
              <a href={href} target="_blank" rel="noreferrer">
                {children}
              </a>
            ) : (
              <span>{children}</span>
            ),
          img: ({ alt }) => <span className="muted">［画像：{alt || "名前なし"}］</span>,
        }}
      >
        {text}
      </Markdown>
    </div>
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
  const { nav } = useApp();
  const places = useLive<DocumentPlace[]>("/api/library", ["library", "org"]);
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<string>();
  const current = places.data?.find((p) => p.id === place) ?? places.data?.[0];
  const docs = useLive<DocumentInfo[]>(open && current ? `/api/library/${current.id}` : null, ["library"]);
  return (
    <div className="refpick">
      {value.length > 0 && (
        <ul className="plain refs">
          {value.map((r) => (
            <li key={r.id}>
              <button type="button" className="link" onClick={() => nav.open({ kind: "document", id: r.id })}>
                {r.title}
              </button>
              <span className="muted small">
                {" "}
                {r.place}
                {r.version ? `・第${r.version}版` : "・選んだ時点の版"}
              </span>
              <button
                type="button"
                className="btn sm"
                aria-label={`「${r.title}」を外す`}
                onClick={() => onChange(value.filter((x) => x.id !== r.id))}
              >
                外す
              </button>
            </li>
          ))}
        </ul>
      )}
      {!open && (
        <button type="button" className="btn refpick-open" onClick={() => setOpen(true)}>
          資料室から選ぶ
        </button>
      )}
      {open && (
        <fieldset className="pickbox">
          <legend>参考資料にする資料</legend>
          <div className="seg" role="tablist" aria-label="資料室">
            {(places.data ?? []).map((p) => (
              <button
                key={p.id}
                type="button"
                role="tab"
                aria-selected={p.id === current?.id}
                className={p.id === current?.id ? "active" : ""}
                onClick={() => setPlace(p.id)}
              >
                {p.name}
              </button>
            ))}
          </div>
          {docs.data?.length === 0 && <p className="muted">資料はありません。</p>}
          <ul className="plain checks">
            {(docs.data ?? []).map((d) => (
              <li key={d.id}>
                <label className="check">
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
                  <span>
                    {d.title}
                    <span className="muted small">
                      {" "}
                      {groupOf(d)}・第{d.version}版
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <div className="btns">
            <button type="button" className="btn sm" onClick={() => setOpen(false)}>
              選び終える
            </button>
          </div>
        </fieldset>
      )}
    </div>
  );
}

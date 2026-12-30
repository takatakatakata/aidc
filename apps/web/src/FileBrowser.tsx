import {
  cleanPath,
  type DocumentInfo,
  displayName,
  type FolderEntry,
  folderView,
  MEMO_FOLDER,
  type Placement,
  pathDirs,
  searchDocs,
  stepOf,
} from "@aidc/shared";
import { useEffect, useMemo, useState } from "react";
import { useApp } from "./context.tsx";
import { FILE_TYPE, fileUrl, sizeText } from "./Library.tsx";
import { DOCUMENT_KIND, personName, when } from "./labels.ts";
import { Icon } from "./ui.tsx";

// 資料をフォルダとファイルのアイコンで見せる（要件 Q129 (1)(2)、v0.128。M24）。
// 資料室とプロジェクトの資料で使う。表の表示にも切り替えられ、選んだ方を覚える

type View = "grid" | "list";
const VIEW_KEY = "aidc.fileView";
const savedView = (): View => (localStorage.getItem(VIEW_KEY) === "list" ? "list" : "grid");

const CODE =
  /\.(cs|ts|tsx|js|jsx|mjs|cjs|py|rb|go|rs|swift|kt|java|c|h|cpp|hpp|m|gd|shader|hlsl|json|ya?ml|toml|tsv|xml|sh)$/i;

/** ファイルのアイコン：種類で形を変える */
function fileIcon(d: DocumentInfo) {
  if (d.fileType === "image" || d.fileType === "svg") return "image" as const;
  if (d.fileType === "video") return "video" as const;
  if (CODE.test(d.fileName) || CODE.test(d.path)) return "code" as const;
  if (d.fileType === "markdown" || d.fileType === "text" || d.fileType === "pdf") return "doc" as const;
  return "file" as const;
}

const hasThumb = (d: DocumentInfo) => d.fileType === "image" || d.fileType === "svg";

/** 名前の下に添える文：作ったステップ。なければ資料の名前（同じファイル名の資料を見分ける）、それもなければ種類 */
function subOf(d: DocumentInfo) {
  const step = stepOf(d);
  if (step) return step;
  return d.title !== displayName(d) ? d.title : FILE_TYPE[d.fileType];
}

/**
 * 回の中のフォルダ：作業フォルダの中の場所。場所のない途中の資料（部長のメモなど）は「部長メモと途中の資料」、
 * 場所のないほかの資料（実績書など）は回のいちばん上に置く（要件 Q129 (2)）
 */
export const restOf = (d: DocumentInfo): string[] =>
  d.path ? pathDirs(d.path) : d.kind === "working" ? [MEMO_FOLDER] : [];

export function FileBrowser({
  docs,
  place,
  rootLabel,
  label = "資料",
  onOpen,
  tools,
}: {
  docs: DocumentInfo[];
  /** 探す欄の右に置く操作。渡すと、現在地を見出しの大きさで出す（資料室） */
  tools?: React.ReactNode;
  /** 資料を置くフォルダ（置き場所の区切りと、作業フォルダの中の場所） */
  place: (d: DocumentInfo) => Placement;
  /** 現在地のいちばん上の名前 */
  rootLabel: string;
  label?: string;
  /** 資料を開く（省くと最新の版を開く） */
  onOpen?: (d: DocumentInfo) => void;
}) {
  const { nav } = useApp();
  const [at, setAt] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [view, setView] = useState<View>(savedView);
  const choose = (v: View) => {
    setView(v);
    localStorage.setItem(VIEW_KEY, v);
  };
  const here = useMemo(() => folderView(docs, place, at), [docs, place, at]);
  const found = useMemo(() => searchDocs(docs, place, at, query), [docs, place, at, query]);
  const searching = query.trim() !== "";
  const go = (next: string[]) => {
    setAt(next);
    setQuery("");
  };
  const open = onOpen ?? ((d: DocumentInfo) => nav.open({ kind: "document", id: d.id }));
  // 現在地がなくなった（資料を消したなど）ときは、いちばん上に戻す
  const gone = at.length > 0 && here.folders.length === 0 && here.files.length === 0;
  useEffect(() => {
    if (gone) setAt([]);
  }, [gone]);

  return (
    <div className={tools ? "fb fb-top" : "fb"}>
      <div className="fb-bar">
        <nav className="crumbs" aria-label="現在地">
          {[rootLabel, ...at].map((name, i) => {
            const last = i === at.length;
            return (
              <span key={[rootLabel, ...at].slice(0, i + 1).join("/")} className="crumb">
                {i > 0 && (
                  <span className="crumb-sep" aria-hidden="true">
                    ›
                  </span>
                )}
                {last ? (
                  <span aria-current="location" className="strong">
                    {name}
                  </span>
                ) : (
                  <button type="button" className="link" onClick={() => go(at.slice(0, i))}>
                    {name}
                  </button>
                )}
              </span>
            );
          })}
        </nav>
        <label className="fb-search">
          <Icon name="search" />
          <input
            type="search"
            value={query}
            placeholder="名前・フォルダで探す"
            aria-label={`${label}を探す（今のフォルダより下）`}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <div className="seg fb-view">
          <button
            type="button"
            className={view === "grid" ? "active" : ""}
            aria-pressed={view === "grid"}
            aria-label="アイコンで表示"
            title="アイコンで表示"
            onClick={() => choose("grid")}
          >
            <Icon name="grid" />
          </button>
          <button
            type="button"
            className={view === "list" ? "active" : ""}
            aria-pressed={view === "list"}
            aria-label="表で表示"
            title="表で表示"
            onClick={() => choose("list")}
          >
            <Icon name="list" />
          </button>
        </div>
        {tools}
      </div>
      {searching ? (
        found.length === 0 ? (
          <p className="empty">
            「{query.trim()}」に合う{label}はありません。
          </p>
        ) : (
          <>
            <p className="muted small">{found.length}件</p>
            <Entries
              view={view}
              folders={[]}
              files={found.map((r) => ({ doc: r.doc, where: r.where.join(" › ") }))}
              onFolder={go}
              onFile={open}
            />
          </>
        )
      ) : here.folders.length === 0 && here.files.length === 0 ? (
        <p className="empty">{label}はまだありません。</p>
      ) : (
        <Entries
          view={view}
          folders={here.folders}
          files={here.files.map((doc) => ({ doc }))}
          onFolder={go}
          onFile={open}
        />
      )}
    </div>
  );
}

type FileRow = { doc: DocumentInfo; where?: string };

function Entries({
  view,
  folders,
  files,
  onFolder,
  onFile,
}: {
  view: View;
  folders: FolderEntry[];
  files: FileRow[];
  onFolder(at: string[]): void;
  onFile(d: DocumentInfo): void;
}) {
  const { org } = useApp();
  if (view === "list") {
    return (
      <table className="t fb-table">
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
          {folders.map((f) => (
            <tr
              key={`f-${f.name}`}
              className="rowlink"
              tabIndex={0}
              onClick={() => onFolder(f.at)}
              onKeyDown={(e) => e.key === "Enter" && onFolder(f.at)}
            >
              <td>
                <span className="doc-name">
                  <Icon name="folder" />
                  {f.name}
                  {f.kind === "ceo" && <span className="ceo-mark">CEO向け</span>}
                </span>
              </td>
              <td className="nowrap muted">フォルダ・{f.count}件</td>
              <td />
              <td />
              <td />
            </tr>
          ))}
          {files.map(({ doc: d, where }) => (
            <tr
              key={d.id}
              className="rowlink"
              tabIndex={0}
              onClick={() => onFile(d)}
              onKeyDown={(e) => e.key === "Enter" && onFile(d)}
            >
              <td>
                <span className="doc-name">
                  <Icon name={fileIcon(d)} />
                  {displayName(d)}
                  {d.forCeo && <span className="ceo-mark">CEO向け</span>}
                </span>
                <span className="muted small">
                  {where || subOf(d)}・{sizeText(d.size)}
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
  return (
    <ul className="fb-grid">
      {folders.map((f) => (
        <li key={`f-${f.name}`}>
          <button type="button" className={f.kind === "ceo" ? "fb-item ceo" : "fb-item"} onClick={() => onFolder(f.at)}>
            <span className="fb-thumb folder">
              <Icon name="folder" />
            </span>
            <span className="fb-name">{f.name}</span>
            <span className="fb-sub">{f.kind === "ceo" ? `CEO向け・${f.count}件` : `${f.count}件`}</span>
          </button>
        </li>
      ))}
      {files.map(({ doc: d, where }) => (
        <li key={d.id}>
          <button
            type="button"
            className={d.forCeo ? "fb-item ceo" : "fb-item"}
            title={d.path ? cleanPath(d.path) : d.title}
            onClick={() => onFile(d)}
          >
            <span className="fb-thumb">
              {hasThumb(d) ? (
                <img src={fileUrl(d.id, d.version)} alt="" loading="lazy" decoding="async" />
              ) : (
                <Icon name={fileIcon(d)} />
              )}
            </span>
            <span className="fb-name">{displayName(d)}</span>
            <span className="fb-sub">
              {d.forCeo && <span className="ceo-mark">CEO向け</span>}
              {where || subOf(d)}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

const reportPlace = (d: DocumentInfo): Placement => ({ base: [], rest: restOf(d) });

/** 資料をファイルの札で並べる。押すと資料の画面を開く */
export function DocButtons({
  docs,
  label,
  onOpen,
}: {
  docs: DocumentInfo[];
  label: string;
  onOpen?: (d: DocumentInfo) => void;
}) {
  const { nav } = useApp();
  const open = onOpen ?? ((d: DocumentInfo) => nav.open({ kind: "document", id: d.id }));
  return (
    <ul className="ask-docs" aria-label={label}>
      {docs.map((d) => (
        <li key={d.id}>
          <button type="button" className="file" title={d.title} onClick={() => open(d)}>
            <Icon name={fileIcon(d)} />
            {displayName(d)}（第{d.version}版）
            {d.forCeo && <span className="ceo-mark">CEO向け</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * メッセージと依頼のカードに添えた資料（要件 Q129 (4)）。CEO向けの資料だけをファイルで出し、ほかは「ほかに◯件」と畳む。
 * 押すとフォルダの表示で開く。CEO向けがなく、3件までなら全部出す。資料は添えた版で開く
 */
export function DocChips({ docs, label }: { docs: DocumentInfo[]; label: string }) {
  const { nav } = useApp();
  const [open, setOpen] = useState(false);
  if (docs.length === 0) return null;
  const ceo = docs.filter((d) => d.forCeo);
  const shown = ceo.length === 0 && docs.length <= 3 ? docs : ceo;
  const rest = docs.filter((d) => !shown.includes(d));
  const show = (d: DocumentInfo) => nav.open({ kind: "document", id: d.id, version: d.version });
  return (
    <div className="doc-chips">
      {shown.length > 0 && <DocButtons docs={shown} label={label} onOpen={show} />}
      {rest.length > 0 && (
        <button type="button" className="link" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "ほかの資料を閉じる" : `${shown.length > 0 ? "ほかに" : "資料"} ${rest.length}件`}
        </button>
      )}
      {open && <FileBrowser docs={rest} place={reportPlace} rootLabel={label} onOpen={show} />}
    </div>
  );
}

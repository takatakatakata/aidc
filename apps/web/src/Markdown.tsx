import { memo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { isMarkdown, prepareMessage, remarkMessage, remarkPlainSyntax } from "./message-markdown.ts";
import { remarkSwatch } from "./swatch.ts";
import { Mentions } from "./ui.tsx";

// 資料（要件 Q082）とメッセージ（要件 Q130）の Markdown の表示。
// HTML は書かれていても HTML として表示しない。外の画像は読み込まない

const PARTS: Components = {
  a: ({ href, children }) =>
    href?.startsWith("https://") ? (
      <a href={href} target="_blank" rel="noreferrer">
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
  img: ({ alt }) => <span className="muted">［画像：{alt || "名前なし"}］</span>,
  // 幅の広い表は本文からはみ出さないよう、表だけ横にスクロールさせる
  table: ({ children }) => (
    <div className="md-table">
      <table>{children}</table>
    </div>
  ),
};

/** 資料の Markdown を整形して表示する */
export function MarkdownView({ text }: { text: string }) {
  return (
    <div className="doc-body md">
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkSwatch]} components={PARTS}>
        {text}
      </ReactMarkdown>
    </div>
  );
}

const readable = (href: string) => {
  try {
    return decodeURI(href);
  } catch {
    return href;
  }
};

const MESSAGE_PARTS: Components = {
  ...PARTS,
  // 開けないリンク（作業フォルダの中の場所など）は、行き先の文字を添えて残す
  a: ({ href, children }) => {
    if (href?.startsWith("https://"))
      return (
        <a href={href} target="_blank" rel="noreferrer">
          {children}
        </a>
      );
    const to = readable(href ?? "");
    const bare = to.replace(/^(mailto:|http:\/\/)/, "");
    const shown = typeof children === "string" ? children : "";
    return (
      <span>
        {children}
        {to && shown !== to && shown !== bare && `（${to}）`}
      </span>
    );
  },
};

const NOBODY: ReadonlySet<string> = new Set();
type Props = { text: string; className?: string; handles?: ReadonlySet<string>; me?: string };

/** メッセージと依頼の文章。Markdown で書かれていれば整形し、ひと言の連絡は文字のまま表示する */
export const MessageText = memo(
  function MessageText({ text, className, handles = NOBODY, me }: Props) {
    const cls = (kind: string) => (className ? `${className} ${kind}` : kind);
    if (!isMarkdown(text))
      return (
        <div className={cls("pre")}>
          <Mentions text={text} handles={handles} me={me} />
        </div>
      );
    return (
      <div className={cls("md compact")}>
        <ReactMarkdown
          remarkPlugins={[remarkPlainSyntax, [remarkGfm, { singleTilde: false }], [remarkMessage, { handles, me }]]}
          components={MESSAGE_PARTS}
        >
          {prepareMessage(text)}
        </ReactMarkdown>
      </div>
    );
  },
  // 組織の情報は読み直すたびに作り直されるため、中身で比べて、長い部屋の描き直しを避ける
  (a, b) =>
    a.text === b.text &&
    a.className === b.className &&
    a.me === b.me &&
    sameSet(a.handles ?? NOBODY, b.handles ?? NOBODY),
);

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a === b || (a.size === b.size && [...a].every((x) => b.has(x)));

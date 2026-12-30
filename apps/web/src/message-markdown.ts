// メッセージの文章を Markdown として整形するための下ごしらえ（要件定義書 Q130）。
// 部長とメンバーの文章は、改行の扱いや箇条書きの終わり方が Markdown の決まりと少し違う。そのまま整形すると、
// 次の行が箇条書きや表に吸い込まれたり、書いた文字が消えたりするため、整形の前後でそろえる
import { splitColors } from "./swatch.ts";

/** mdast の節（ここで使う項目だけ） */
interface MdNode {
  type: string;
  value?: string;
  url?: string;
  children?: MdNode[];
  data?: { hName?: string; hProperties?: Record<string, unknown>; hChildren?: unknown[] };
}

const FENCE = /^\s*(```|~~~)/;
const BULLET = /^\s*[-*+]\s+\S/;
const ORDERED = /^\s*\d{1,3}[.)]\s+\S/;
const TABLE = /^\s*\|.*\|\s*$/;
const SIGNS = [
  /^\s*#{1,6}\s+\S/m,
  /^\s*[-*+]\s+\S/m,
  /^\s*\d{1,3}[.)]\s+\S/m,
  /^\s*(```|~~~)/m,
  /^\s*>\s*\S/m,
  /^\s*\|.*\|\s*\n\s*\|?[\s:|-]*-[\s:|-]*$/m,
  /^\s*([-*_])(\s*\1){2,}\s*$/m,
  /\*\*[^\s*][^\n]*\*\*/,
  /~~[^\s~][^\n]*~~/,
  /`[^`\n]+`/,
  /\[[^\]\n]+\]\([^)\s]+\)/,
  /https:\/\/\S/,
];

/** Markdown の書き方を含むか。含まないひと言の連絡は、文字のまま表示する */
export const isMarkdown = (text: string) => SIGNS.some((r) => r.test(text));

/** 太字の記号の外側に置く目印（私用領域の文字）。整形したあとに取り除く */
const EDGE = "\uE000";
const EDGE_REF = "&#xE000;";

/** 1行の中の記号をそろえる。コード（`…`）の中は変えない */
function fixInline(line: string) {
  const codes: string[] = [];
  return (
    line
      .replace(/(`+)(?!`).*?[^`]\1(?!`)/g, (m) => `\uE001${codes.push(m) - 1}\uE001`)
      // src/**/a.ts のような場所の指定、__init__、3*4 の記号は、強調ではなく文字として残す
      .replace(/(^|[/\s])\*\*\//g, "$1\\*\\*/")
      .replace(/__/g, "\\_\\_")
      .replace(/(?<=[\w)])\*(?=[\w(])/g, "\\*")
      // **「題」**は のように、かっこや記号のすぐ隣に文字が続く太字は、Markdown の決まりでは太字にならない
      .replace(/\*\*(?=[^\s*])([^\n]*?[^\s*\\])\*\*/g, `${EDGE_REF}**$1**${EDGE_REF}`)
      .replace(/\uE001(\d+)\uE001/g, (_, i) => codes[Number(i)] ?? "")
  );
}

/** 整形の前に、部長とメンバーの文章の書き方を Markdown の決まりにそろえる */
export function prepareMessage(text: string) {
  const out: string[] = [];
  let fence: string | undefined;
  /** 直前の行の種類。空行のあとは undefined */
  let prev: "list" | "table" | "quote" | "text" | undefined;
  /** 番号の項目の中身が始まる桁と、その下の字下げに足す桁 */
  let content = 0;
  let shift: number | undefined;
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    const mark = FENCE.exec(raw)?.[1];
    if (fence || mark) {
      if (!fence) fence = mark;
      else if (mark === fence) fence = undefined;
      out.push(raw);
      prev = "text";
      continue;
    }
    if (!raw.trim()) {
      out.push("");
      prev = undefined;
      continue;
    }
    let line = raw;
    const indent = /^ */.exec(raw)?.[0].length ?? 0;
    const flush = !/^\s/.test(raw);
    const bullet = BULLET.test(raw);
    const ordered = ORDERED.test(raw);
    if (flush) {
      content = ordered ? (/^\d+[.)] +/.exec(raw)?.[0].length ?? 0) : 0;
      shift = undefined;
    } else if (content > 0 && indent > 0) {
      // 「1. …」の下の「 - …」は、字下げが足りなくても番号の中の箇条書きにする
      if (shift === undefined && (bullet || ordered)) shift = Math.max(0, content - indent);
      line = " ".repeat(shift ?? 0) + raw;
    }
    const kind = bullet || ordered ? "list" : TABLE.test(raw) ? "table" : /^\s*>/.test(raw) ? "quote" : "text";
    // 字下げのない文は、箇条書き・表・引用の続きではなく新しい段落。番号は途中の番号からでも一覧にする
    const leaves = flush && kind !== prev && (prev === "list" || prev === "table" || prev === "quote");
    if (leaves || (flush && ordered && prev === "text")) out.push("");
    out.push(fixInline(line));
    // 箇条書きの中で字下げして続けた行は、箇条書きの続き
    prev = !flush && prev === "list" ? "list" : kind;
  }
  return out.join("\n");
}

/**
 * 書いた文字が消えたり意味が変わったりする書き方を、Markdown として扱わない：
 * 字下げだけのコード、下線（---）で作る見出し、[名前]: の定義、HTML。react-markdown の remarkPlugins に渡す
 */
export function remarkPlainSyntax(this: unknown) {
  const data = (this as { data(): { micromarkExtensions?: unknown[] } }).data();
  data.micromarkExtensions ??= [];
  data.micromarkExtensions.push({
    disable: { null: ["codeIndented", "setextUnderline", "definition", "htmlFlow", "htmlText"] },
  });
}

/** メンションの色。handles にない @ は文字のまま */
export function splitMentions(value: string, handles: ReadonlySet<string>, me?: string): MdNode[] {
  return value
    .split(/(@[a-z0-9][a-z0-9.-]*)/g)
    .filter((p) => p !== "")
    .map((p) =>
      p.startsWith("@") && handles.has(p.slice(1))
        ? {
            type: "mention",
            data: {
              hName: "span",
              hProperties: { className: p.slice(1) === me ? ["mention", "me"] : ["mention"] },
              hChildren: [{ type: "text", value: p }],
            },
          }
        : { type: "text", value: p },
    );
}

/** 文の節を、改行・メンション・色見本に分ける */
function splitText(value: string, handles: ReadonlySet<string>, me?: string): MdNode[] {
  return value
    .replaceAll(EDGE, "")
    .split("\n")
    .flatMap((line, i) => [
      ...(i > 0 ? [{ type: "break" }] : []),
      ...splitMentions(line, handles, me).flatMap((n) => (n.type === "text" && n.value ? splitColors(n.value) : [n])),
    ]);
}

/** そのまま書いた URL のうしろに続く日本語を、リンクから外す */
function splitLink(node: MdNode): MdNode[] {
  const text = node.children?.length === 1 && node.children[0]?.type === "text" ? node.children[0].value : undefined;
  if (!text || text !== node.url) return [node];
  const at = text.search(/[^\x21-\x7e]/);
  if (at < 0) return [node];
  const url = text.slice(0, at);
  return [
    { ...node, url, children: [{ type: "text", value: url }] },
    { type: "text", value: text.slice(at) },
  ];
}

/** 整形したあとの文に、改行・メンション・色見本を付ける。react-markdown の remarkPlugins に渡す */
export function remarkMessage({ handles, me }: { handles: ReadonlySet<string>; me?: string }) {
  const walk = (node: MdNode) => {
    if (!node.children) return;
    node.children = node.children
      .flatMap((c) => (c.type === "link" ? splitLink(c) : [c]))
      .flatMap((c) => {
        if (c.type === "text") return splitText(c.value ?? "", handles, me);
        walk(c);
        return [c];
      });
  };
  return (tree: MdNode) => walk(tree);
}

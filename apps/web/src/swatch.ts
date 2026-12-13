// Markdown の色の番号（#RRGGBB・#RRGGBBAA）に色見本を添える（要件定義書 Q082）。
// 3桁の #RGB は「#123」のような番号と見分けにくいため対象にしない。コードの塊（```）の中は変えない

/** mdast の節（ここで使う項目だけ） */
interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
  data?: { hName?: string; hProperties?: Record<string, unknown>; hChildren?: unknown[] };
}

const HEX = /(?<![\w&/#-])#([0-9a-fA-F]{8}|[0-9a-fA-F]{6})(?![\w-])/g;

/** 色見本の節。画面では aria-hidden の小さな四角になり、色の番号の文字はそのまま残る */
function swatch(hex: string): MdNode {
  return {
    type: "colorSwatch",
    data: {
      hName: "span",
      hProperties: { className: ["sw"], style: `background-color: #${hex}`, ariaHidden: "true" },
      hChildren: [],
    },
  };
}

/** 文の中の色の番号の前に色見本を差し込む */
export function splitColors(value: string): MdNode[] {
  const out: MdNode[] = [];
  let last = 0;
  for (const m of value.matchAll(HEX)) {
    const at = m.index ?? 0;
    if (at > last) out.push({ type: "text", value: value.slice(last, at) });
    out.push(swatch(m[1] ?? ""), { type: "text", value: m[0] });
    last = at + m[0].length;
  }
  if (last === 0) return [{ type: "text", value }];
  if (last < value.length) out.push({ type: "text", value: value.slice(last) });
  return out;
}

function walk(node: MdNode) {
  if (!node.children) return;
  const next: MdNode[] = [];
  for (const c of node.children) {
    if (c.type === "text" && c.value) next.push(...splitColors(c.value));
    else if (c.type === "inlineCode" && c.value && new RegExp(`^${HEX.source}$`).test(c.value)) {
      // `#FFEEF5` のように、色の番号だけを書いたコード
      next.push(swatch(c.value.slice(1)), c);
    } else {
      walk(c);
      next.push(c);
    }
  }
  node.children = next;
}

/** react-markdown の remarkPlugins に渡す */
export function remarkSwatch() {
  return (tree: MdNode) => walk(tree);
}

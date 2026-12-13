import { describe, expect, it } from "vitest";
import { remarkSwatch, splitColors } from "../src/swatch.ts";

const colors = (v: string) =>
  splitColors(v)
    .filter((n) => n.type === "colorSwatch")
    .map((n) => n.data?.hProperties?.style);

describe("色の番号の色見本", () => {
  it("#RRGGBB と #RRGGBBAA に色見本を添え、文字はそのまま残す", () => {
    const nodes = splitColors("傘は #FFEEF5、影は #00000080 にする");
    expect(nodes.map((n) => n.value ?? `[${n.data?.hProperties?.style}]`).join("")).toBe(
      "傘は [background-color: #FFEEF5]#FFEEF5、影は [background-color: #00000080]#00000080 にする",
    );
  });

  it("3桁・桁の合わない番号・見出しの記号・リンクの中の # には付けない", () => {
    expect(colors("課題 #123 と #12345 と #1234567")).toEqual([]);
    expect(colors("https://example.com/a#ffeef5 と a/#ffeef5")).toEqual([]);
    expect(colors("C#ffeef5 と ##ffeef5")).toEqual([]);
    expect(colors("#ffeef5g")).toEqual([]);
    expect(colors("(#ffeef5)")).toEqual(["background-color: #ffeef5"]);
  });

  it("太字や表の中の文、色の番号だけのコードに付け、コードの塊には付けない", () => {
    const tree = {
      type: "root",
      children: [
        { type: "strong", children: [{ type: "text", value: "#4A3E36" }] },
        { type: "inlineCode", value: "#FF8A3D" },
        { type: "inlineCode", value: "color: #FF8A3D" },
        { type: "code", value: "#FF8A3D" },
      ],
    };
    remarkSwatch()(tree);
    const flat = JSON.stringify(tree);
    expect(flat.match(/colorSwatch/g)).toHaveLength(2);
    expect(flat).toContain("#4A3E36");
    expect(tree.children[1]?.type).toBe("colorSwatch");
  });
});

describe("画面での色見本", () => {
  it("表の中の色の番号の前に、読み上げない色見本が出る", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { default: Markdown } = await import("react-markdown");
    const { default: remarkGfm } = await import("remark-gfm");
    const md = "| 部分 | 色 |\n|---|---|\n| 傘 | **#FFEEF5** |\n| ふち | `#FF8A3D` |\n\n```\n#000000\n```\n";
    const html = renderToStaticMarkup(createElement(Markdown, { remarkPlugins: [remarkGfm, remarkSwatch] }, md));
    expect(html).toContain(
      '<strong><span class="sw" style="background-color:#FFEEF5" aria-hidden="true"></span>#FFEEF5</strong>',
    );
    expect(html).toContain(
      '<span class="sw" style="background-color:#FF8A3D" aria-hidden="true"></span><code>#FF8A3D</code>',
    );
    expect(html.match(/class="sw"/g)).toHaveLength(2);
  });
});

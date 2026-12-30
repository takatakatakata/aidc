import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MessageText } from "../src/Markdown.tsx";
import { isMarkdown } from "../src/message-markdown.ts";

const handles = new Set(["aokurage", "misaki"]);
const html = (text: string) =>
  renderToStaticMarkup(createElement(MessageText, { text, handles, me: "aokurage" }))
    .replace(/^<div class="md compact">|<\/div>$/g, "")
    .replace(/\n+(?=<(ul|ol|table|\/))|(?<=>)\n+(?=<)/g, "")
    .trim();

describe("メッセージの Markdown（要件 Q130）", () => {
  it("ひと言の連絡は、文字のまま表示する", () => {
    const text = "@aokurage すべてのステップが終わりました。完了の承認をお願いします。";
    expect(isMarkdown(text)).toBe(false);
    expect(html(text)).toBe(
      '<div class="pre"><span class="mention me">@aokurage</span> すべてのステップが終わりました。完了の承認をお願いします。',
    );
    for (const t of ["3*4 は 12、-5度、#12 の件", "■ 目的\n・一つ目\n・二つ目", "1.5倍にしました。"])
      expect(isMarkdown(t)).toBe(false);
  });

  it("見出し・箇条書き・太字・コードを整形し、メンションと改行を残す", () => {
    expect(html("@aokurage 終わりました。\n確認をお願いします。\n## 結果\n- **合格**：`a_b.ts`\n- 残り0件")).toBe(
      '<p><span class="mention me">@aokurage</span> 終わりました。<br/>\n確認をお願いします。</p>' +
        "<h2>結果</h2><ul><li><strong>合格</strong>：<code>a_b.ts</code></li><li>残り0件</li></ul>",
    );
  });

  it("箇条書き・表・引用のすぐ下の文を、その中に吸い込まない", () => {
    expect(html("- a\nまとめ")).toBe("<ul><li>a</li></ul><p>まとめ</p>");
    expect(html("> a\nまとめ")).toBe("<blockquote><p>a</p></blockquote><p>まとめ</p>");
    const table = html("判定\n| 項目 | 結果 |\n|---|---|\n| 音 | 可 |\nまとめ");
    expect(table).toContain('<p>判定</p><div class="md-table"><table>');
    expect(table).toContain("</table></div><p>まとめ</p>");
  });

  it("番号の下の字下げの浅い箇条書きを番号の中に入れ、番号を続ける", () => {
    expect(html("1. a\n - b\n - c\n2. d")).toBe("<ol><li>a<ul><li>b</li><li>c</li></ul></li><li>d</li></ol>");
    expect(html("1. a\n説明\n2. b")).toBe('<ol><li>a</li></ol><p>説明</p><ol start="2"><li>b</li></ol>');
    expect(html("- a\n  続き\n- b")).toBe("<ul><li>a<br/>\n続き</li><li>b</li></ul>");
  });

  it("かっこに接する太字を、正しい範囲で太字にする", () => {
    expect(html("**「太字」**は強い。次の**`x`**を見る")).toBe(
      "<p><strong>「太字」</strong>は強い。次の<strong><code>x</code></strong>を見る</p>",
    );
  });

  it("書いた文字を消さない", () => {
    expect(html("- a\n\n[注意]: 消えない")).toBe("<ul><li>a</li></ul><p>[注意]: 消えない</p>");
    expect(html("**a** <b>x</b> 3*4 と 5*6、__init__.py、src/**/a と b/**/c")).toBe(
      "<p><strong>a</strong> &lt;b&gt;x&lt;/b&gt; 3*4 と 5*6、__init__.py、src/**/a と b/**/c</p>",
    );
    expect(html("本文\n---\n次 ~1~ と ~2~")).toBe("<p>本文</p><hr/><p>次 ~1~ と ~2~</p>");
    expect(html("- a\n\n    字下げの文")).not.toContain("<pre>");
    expect(html("```\n- a\n**b** @misaki\n```")).toBe("<pre><code>- a\n**b** @misaki</code></pre>");
  });

  it("リンクは https だけを開けるようにし、ほかは行き先の文字を残す", () => {
    expect(html("https://example.com/aを見る")).toBe(
      '<p><a href="https://example.com/a" target="_blank" rel="noreferrer">https://example.com/a</a>を見る</p>',
    );
    expect(html("[手引き](docs/手引き.md)")).toBe("<p><span>手引き（docs/手引き.md）</span></p>");
    expect(html("[押す](javascript:alert(1))")).not.toContain("href");
    expect(html("![図](https://example.com/a.png)")).not.toContain("<img");
  });
});

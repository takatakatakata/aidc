import { describe, expect, it } from "vitest";
import { lineDiff } from "../src/index.ts";

// 相談役の編集の案で、長い文章の変更前と変更後を行ごとに比べる

describe("行ごとの違い", () => {
  it("同じ行は残し、消えた行を先に、足された行を後に示す", () => {
    expect(
      lineDiff("# 調査\n要点を整理する。\n報告する。", "# 調査\n一次情報を先に当たる。\n要点を整理する。\n報告する。"),
    ).toEqual([
      { kind: "same", text: "# 調査" },
      { kind: "add", text: "一次情報を先に当たる。" },
      { kind: "same", text: "要点を整理する。" },
      { kind: "same", text: "報告する。" },
    ]);
    expect(lineDiff("a\nb\nc", "a\nB\nc")).toEqual([
      { kind: "same", text: "a" },
      { kind: "del", text: "b" },
      { kind: "add", text: "B" },
      { kind: "same", text: "c" },
    ]);
  });

  it("空の文章との違いと、同じ文章", () => {
    expect(lineDiff("", "x")).toEqual([
      { kind: "del", text: "" },
      { kind: "add", text: "x" },
    ]);
    expect(lineDiff("x\ny", "x\ny").every((l) => l.kind === "same")).toBe(true);
  });
});

describe("末尾の改行", () => {
  it("末尾の改行だけの違いは示さない", () => {
    expect(lineDiff("a\nb\n", "a\nB").map((l) => l.kind)).toEqual(["same", "del", "add"]);
  });
});

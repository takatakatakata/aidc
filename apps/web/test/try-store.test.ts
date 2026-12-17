import { describe, expect, it } from "vitest";
import { keepStore, readStore } from "../src/try-store.ts";

/** ブラウザの保存場所の代わり（鍵を一覧できる） */
const box = () => {
  const b = {} as Record<string, string>;
  const hide = (k: string, value: unknown) => Object.defineProperty(b, k, { value, enumerable: false });
  hide("getItem", (k: string) => b[k] ?? null);
  hide("setItem", (k: string, v: string) => {
    b[k] = v;
  });
  hide("removeItem", (k: string) => delete b[k]);
  return b as unknown as Storage;
};

describe("動かしてみるのアプリが保存したもの", () => {
  it("アプリごとに預かり、文字でないものと大きすぎるものは残さない", () => {
    const b = box();
    expect(readStore("a", b)).toBe("{}");
    keepStore("a", { best: "42", bad: { x: 1 } }, b);
    expect(JSON.parse(readStore("a", b))).toEqual({ best: "42" });
    expect(readStore("b", b)).toBe("{}");
    keepStore("a", { best: "x".repeat(600_000) }, b);
    keepStore("a", "文字", b);
    expect(JSON.parse(readStore("a", b))).toEqual({ best: "42" });
  });

  it("新しいものから8つだけ残し、AIDC のほかの保存には触れない", () => {
    const b = box();
    b.setItem("aidc.layout", "x");
    for (let i = 0; i < 10; i++) keepStore(`p${i}`, { n: String(i) }, b, 1000 + i);
    expect(readStore("p0", b)).toBe("{}");
    expect(readStore("p1", b)).toBe("{}");
    expect(JSON.parse(readStore("p9", b))).toEqual({ n: "9" });
    expect(b.getItem("aidc.layout")).toBe("x");
  });
});

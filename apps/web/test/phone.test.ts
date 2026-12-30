import { describe, expect, it } from "vitest";
import { viewportContent } from "../src/phone.ts";

describe("スマホの表示サイズ", () => {
  it("標準のときだけ、入力欄に触れたときの自動の拡大を止める指定を足す", () => {
    const base = "width=device-width, initial-scale=1, viewport-fit=cover";
    const fixed = viewportContent(base, true);
    expect(fixed).toBe(`${base}, maximum-scale=1`);
    // くり返しても増えず、大きめに変えると元に戻る
    expect(viewportContent(fixed, true)).toBe(fixed);
    expect(viewportContent(fixed, false)).toBe(base);
  });
});

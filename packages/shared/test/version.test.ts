import { describe, expect, it } from "vitest";
import { compareVersions } from "../src/index.ts";

// 新しい版のお知らせ（M10⑥）で、GitHub の最新リリースの版番号といまの版を比べる

describe("版番号の比べ方", () => {
  it("数として比べる（文字の順ではない）", () => {
    expect(compareVersions("0.10.0", "0.9.9")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "0.99.99")).toBeGreaterThan(0);
    expect(compareVersions("0.1.0", "0.2.0")).toBeLessThan(0);
  });

  it("先頭の v、足りない桁、-以降の印を無視する", () => {
    expect(compareVersions("v0.2.0", "0.2.0")).toBe(0);
    expect(compareVersions("0.2", "0.2.0")).toBe(0);
    expect(compareVersions("0.2.1", "0.2")).toBeGreaterThan(0);
    expect(compareVersions("0.3.0-beta.1", "0.3.0")).toBe(0);
  });
});

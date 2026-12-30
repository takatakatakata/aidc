import { beforeEach, describe, expect, it, vi } from "vitest";

const store = () => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    size: () => m.size,
  };
};

describe("書きかけのコメント（要件 Q078 (3)）", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
  });

  it("依頼ごとに分けて残し、空にすると消す", async () => {
    const box = store();
    vi.stubGlobal("sessionStorage", box);
    const { keepText, readKept } = await import("../src/kept-text.ts");
    keepText("r1", "見出しを直して");
    keepText("r2", "別の依頼");
    expect(readKept("r1")).toBe("見出しを直して");
    expect(readKept("r2")).toBe("別の依頼");
    keepText("r1", "");
    expect(readKept("r1")).toBe("");
    expect(box.size()).toBe(1);
  });

  it("画面を読み直しても残る", async () => {
    vi.stubGlobal("sessionStorage", store());
    (await import("../src/kept-text.ts")).keepText("r1", "途中まで");
    vi.resetModules();
    expect((await import("../src/kept-text.ts")).readKept("r1")).toBe("途中まで");
  });

  it("保存場所が使えなくても、画面にいる間は残る", async () => {
    vi.stubGlobal("sessionStorage", {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {},
    });
    const { keepText, readKept } = await import("../src/kept-text.ts");
    keepText("r1", "途中まで");
    expect(readKept("r1")).toBe("途中まで");
  });
});

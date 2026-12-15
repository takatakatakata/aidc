import { describe, expect, it } from "vitest";
import {
  afterLabel,
  areaOverlap,
  areaProblem,
  concurrentPairs,
  concurrentWith,
  parseAfter,
  parseArea,
  startableSteps,
  stepColumns,
  waitingFor,
} from "../src/index.ts";

describe("計画書のステップの依存関係（Q045・Q115）", () => {
  it("after を省くと1つ前のステップのあと、空の一覧は最初から", () => {
    expect(parseAfter(undefined, 1)).toEqual({ after: [] });
    expect(parseAfter(undefined, 3)).toEqual({ after: [2] });
    expect(parseAfter(null, 2)).toEqual({ after: [1] });
    expect(parseAfter([], 4)).toEqual({ after: [] });
    expect(parseAfter([3, 1], 4)).toEqual({ after: [1, 3] });
  });

  it("ない番号・自分以降の番号・重なり・番号でない値を断る", () => {
    expect(parseAfter([2], 2)).toMatchObject({ error: expect.stringMatching(/自分以降のステップ2/) });
    expect(parseAfter([5], 3)).toMatchObject({ error: expect.stringMatching(/自分以降のステップ5/) });
    expect(parseAfter([1, 1], 3)).toMatchObject({ error: expect.stringMatching(/ステップ1が重なって/) });
    expect(parseAfter([0], 3)).toMatchObject({ error: expect.stringMatching(/番号ではない値/) });
    expect(parseAfter(["1"], 3)).toMatchObject({ error: expect.stringMatching(/番号ではない値/) });
    expect(parseAfter(1.5 as unknown, 3)).toMatchObject({ error: expect.stringMatching(/番号の一覧/) });
    expect(parseAfter(2, 3)).toMatchObject({ error: expect.stringMatching(/番号の一覧/) });
  });

  it("列：依存のない順の計画書は1列ずつ、分かれて合流する計画書は同じ列にまとまる", () => {
    const serial = [1, 2, 3].map((seq) => ({ seq, after: seq > 1 ? [seq - 1] : [] }));
    expect([...stepColumns(serial)]).toEqual([
      [1, 0],
      [2, 1],
      [3, 2],
    ]);
    // 1 要件 → 2 設計 → 3・4・5 開発と6 試験の手順 → 7 統合（3・4・5のあと）→ 8 試験（6・7のあと）
    const branched = [
      { seq: 1, after: [] },
      { seq: 2, after: [1] },
      { seq: 3, after: [2] },
      { seq: 4, after: [2] },
      { seq: 5, after: [2] },
      { seq: 6, after: [2] },
      { seq: 7, after: [3, 4, 5] },
      { seq: 8, after: [6, 7] },
    ];
    expect(Object.fromEntries(stepColumns(branched))).toEqual({ 1: 0, 2: 1, 3: 2, 4: 2, 5: 2, 6: 2, 7: 3, 8: 4 });
    // 最初から始められるステップが複数ある
    expect(
      Object.fromEntries(
        stepColumns([
          { seq: 1, after: [] },
          { seq: 2, after: [] },
          { seq: 3, after: [1, 2] },
        ]),
      ),
    ).toEqual({ 1: 0, 2: 0, 3: 1 });
  });

  it("始められるステップと、待っているステップ", () => {
    const steps = [
      { seq: 1, after: [], status: "done" },
      { seq: 2, after: [1], status: "in_progress" },
      { seq: 3, after: [1], status: "pending" },
      { seq: 4, after: [1], status: "pending" },
      { seq: 5, after: [2, 3], status: "pending" },
      { seq: 6, after: [], status: "awaiting_approval" },
      { seq: 7, after: [6], status: "pending" },
    ];
    expect(startableSteps(steps).map((s) => s.seq)).toEqual([3, 4]);
    expect(waitingFor(steps[4] as (typeof steps)[number], steps)).toEqual([2, 3]);
    expect(waitingFor(steps[6] as (typeof steps)[number], steps)).toEqual([6]);
  });

  it("依存の書き方", () => {
    expect(afterLabel([])).toBe("最初から");
    expect(afterLabel([2, 3])).toBe("ステップ2・3のあと");
  });
});

describe("書いてよい場所（M13 段階C）", () => {
  it("「、」「,」改行で区切った場所を読み、外を指すものと作業フォルダ全体を断る", () => {
    expect(parseArea("src/ui/、 index.html, ./style.css\nsrc/ui/", 2)).toEqual({
      paths: ["src/ui/", "index.html", "style.css"],
    });
    expect(parseArea("", 1)).toEqual({ paths: [] });
    for (const bad of ["/etc", "~/x", "C:/x", "../x", "src/../../x", "."]) {
      expect(parseArea(bad, 3)).toHaveProperty("error");
    }
  });

  it("重なりは同じ場所か、一方が他方の下にあるとき", () => {
    expect(areaOverlap(["src/ui/"], ["src/store/"])).toBeUndefined();
    expect(areaOverlap(["src/"], ["src/ui/a.js"])).toEqual(["src/", "src/ui/a.js"]);
    expect(areaOverlap(["index.html"], ["index.html"])).toEqual(["index.html", "index.html"]);
    expect(areaOverlap(["src/ui"], ["src/uix/"])).toBeUndefined();
  });

  it("同時に進みうる組は、依存をたどって前後がないもの", () => {
    // 1 → 2・3・4 → 5（2・3のあと）→ 6（4・5のあと）
    const steps = [
      { seq: 1, after: [] },
      { seq: 2, after: [1] },
      { seq: 3, after: [1] },
      { seq: 4, after: [1] },
      { seq: 5, after: [2, 3] },
      { seq: 6, after: [4, 5] },
    ];
    expect(concurrentPairs(steps)).toEqual([
      [2, 3],
      [2, 4],
      [3, 4],
      [4, 5],
    ]);
    expect(concurrentWith(4, steps)).toEqual([2, 3, 5]);
  });

  it("同時に進みうるステップに場所がない・重なるときは直し方を返し、終わったステップと順に進むだけの計画書は確かめない", () => {
    const base = [
      { seq: 1, after: [], area: [] },
      { seq: 2, after: [1], area: ["src/ui/"] },
      { seq: 3, after: [1], area: ["src/store/"] },
      { seq: 4, after: [2, 3], area: [] },
    ];
    expect(areaProblem(base)).toBeUndefined();
    expect(areaProblem(base.map((s) => (s.seq === 3 ? { ...s, area: [] } : s)))).toMatch(
      /ステップ2とステップ3は同時に進みうるため、ステップ3にも書いてよい場所/,
    );
    expect(areaProblem(base.map((s) => (s.seq === 3 ? { ...s, area: ["src/"] } : s)))).toMatch(
      /重なっています（src\/ui\/ と src\/）/,
    );
    // 引き継いだ（終わった）ステップは確かめない
    expect(
      areaProblem([
        { seq: 1, after: [], area: [], done: true },
        { seq: 2, after: [], area: ["a/"] },
      ]),
    ).toBeUndefined();
    // 順に進むだけなら場所は要らない
    expect(
      areaProblem([
        { seq: 1, after: [], area: [] },
        { seq: 2, after: [1], area: [] },
      ]),
    ).toBeUndefined();
  });
});

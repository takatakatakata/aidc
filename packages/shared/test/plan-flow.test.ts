import { describe, expect, it } from "vitest";
import { afterLabel, parseAfter, startableSteps, stepColumns, waitingFor } from "../src/index.ts";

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

import { openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
import { runUsage } from "../src/queries.ts";

describe("回の利用枠の使い方（要件 Q083）", () => {
  it("上限で止まった回数と、次の実行までの時間、週の枠の最初と最後の値を出す", () => {
    const store = openStore(":memory:");
    store.db.exec("PRAGMA foreign_keys = OFF");
    const add = (id: string, start: string, end: string, reason: string, usage: unknown, error = "") =>
      store.db
        .prepare(
          "INSERT INTO agent_runs (id, run_id, employee_id, status, reason, error, started_at, ended_at, usage, cost_usd) VALUES (?, 'r1', 'e1', 'completed', ?, ?, ?, ?, ?, 1)",
        )
        .run(id, reason, error, start, end, usage === "" ? "" : JSON.stringify(usage));
    const week = (u: number) => [
      { name: "five_hour", utilization: 0.5 },
      { name: "seven_day", utilization: u },
    ];
    expect(runUsage(store.db, "r1")).toEqual({ runs: 0, costUsd: 0, limitStops: 0, limitMinutes: 0, week: null });
    add("a", "2026-12-21T14:00:00.000Z", "2026-12-21T14:10:00.000Z", "completed", week(0.031));
    add("b", "2026-12-21T14:05:00.000Z", "2026-12-21T17:14:00.000Z", "limit", "");
    add("c", "2026-12-21T20:00:00.000Z", "2026-12-21T20:12:00.000Z", "completed", week(0.18));
    add("d", "2026-12-21T20:30:00.000Z", "2026-12-21T20:40:00.000Z", "completed", "読めない記録");
    // 上限の文言を見分けられなかった前の版の記録は、文言から数える。ほかの失敗は数えない
    add(
      "e",
      "2026-12-21T21:00:00.000Z",
      "2026-12-21T21:10:00.000Z",
      "error",
      "",
      "You've hit your 5-hour limit · resets 5am",
    );
    add("f", "2026-12-21T21:30:00.000Z", "2026-12-21T21:40:00.000Z", "error", "", "一時的な障害");
    expect(runUsage(store.db, "r1")).toEqual({
      runs: 6,
      costUsd: 6,
      limitStops: 2,
      // 17:14 に上限で止まり次は 20:00（166分）、21:10 に止まり次は 21:30（20分）
      limitMinutes: 186,
      week: { first: 3, last: 18 },
    });
  });
});

import { describe, expect, it } from "vitest";
import {
  checkSchedule,
  cronToForm,
  defaultSchedule,
  describeCron,
  formatRun,
  formToCron,
  instantOf,
  parseCron,
  type Schedule,
  upcomingRuns,
  wallOf,
} from "../src/schedule.ts";

// 定期実行の設定（要件「定期実行の設定」）：フォーム⇔Cron式、説明、検証、タイムゾーンつきの次回の予定

const desc = (e: string) => {
  const c = parseCron(e);
  return c.ok ? describeCron(c) : c.err;
};

describe("Cron式", () => {
  it("言葉にする", () => {
    expect(desc("0 9 * * 1,3,5")).toBe("毎週月・水・金曜 9:00");
    expect(desc("0 9 * * 1-5")).toBe("平日 9:00");
    expect(desc("30 7 * * *")).toBe("毎日 7:30");
    expect(desc("0 9 L * *")).toBe("毎月末日 9:00");
    expect(desc("0 9-18/2 * * *")).toBe("9時〜18時の2時間ごと（0分）");
    expect(desc("0 9 1 * MON")).toBe("毎月1日と毎週月曜 9:00");
    expect(desc("@daily")).toBe("毎日 0:00");
    expect(desc("0 9 * * 0,7")).toBe("毎週日曜 9:00");
  });

  it("書式の誤り・範囲外・実行される日がない式・1時間より短い間隔は理由を返す", () => {
    expect(parseCron("0 9 * *")).toMatchObject({ ok: false, err: expect.stringContaining("5つの項目") });
    expect(parseCron("0 25 * * *")).toMatchObject({ ok: false, err: "時は0〜23で指定してください" });
    expect(parseCron("0 9 31 2 *")).toMatchObject({ ok: false, err: "この式では実行される日がありません" });
    expect(parseCron("*/30 * * * *")).toMatchObject({ ok: false, err: "1時間より短い間隔では実行できません" });
    expect(parseCron("0 9 * * L")).toMatchObject({ ok: false, err: "L（末日）は日の項目だけに使えます" });
    expect(parseCron("0 9,17 * * *").ok).toBe(true);
  });

  it("フォームとCron式を相互に変換する。フォームで表せない式は undefined", () => {
    const base = defaultSchedule(Date.UTC(2026, 11, 7)).form;
    expect(formToCron({ ...base, mode: "weekly", days: [1, 3, 5], time: "09:00" })).toBe("0 9 * * 1,3,5");
    expect(formToCron({ ...base, mode: "weekly", days: [1, 2, 3, 4, 5], time: "09:00" })).toBe("0 9 * * 1-5");
    expect(formToCron({ ...base, mode: "monthly", dom: "L", time: "18:30" })).toBe("30 18 L * *");
    expect(formToCron({ ...base, mode: "hourly", every: 2, minute: 15, from: 9, to: 18 })).toBe("15 9-18/2 * * *");
    expect(formToCron({ ...base, mode: "hourly", every: 1, minute: 0, from: 0, to: 23 })).toBe("0 * * * *");
    expect(cronToForm("45 7 * * 2,4")).toEqual({ mode: "weekly", time: "07:45", days: [2, 4] });
    expect(cronToForm("0 9 L * *")).toEqual({ mode: "monthly", time: "09:00", dom: "L" });
    expect(cronToForm("15 9-18/2 * * *")).toEqual({ mode: "hourly", minute: 15, every: 2, from: 9, to: 18 });
    expect(cronToForm("0 9,17 * * *")).toBeUndefined();
    expect(cronToForm("0 9 30 * *")).toBeUndefined();
  });
});

describe("予定", () => {
  const s = (o: Partial<Schedule> & { cron: string }): Schedule => ({
    ...defaultSchedule(Date.UTC(2026, 11, 7)),
    form: { ...defaultSchedule().form, mode: "cron", cron: o.cron },
    ...o,
  });

  it("タイムゾーンの時刻で次回から3回分を出す", () => {
    // 2026-12-07（月）00:00 UTC = 日本時間 9:00
    const at = Date.UTC(2026, 11, 7, 0, 0);
    const runs = upcomingRuns(s({ cron: "0 9 * * 1,3,5", start: "2026-12-07" }), 3, at);
    expect(runs.map((r) => formatRun(r, "Asia/Tokyo", at))).toEqual([
      "12月9日（水）9:00",
      "12月11日（金）9:00",
      "12月14日（月）9:00",
    ]);
    // 同じ式でも協定世界時なら9時間あと
    const utc = upcomingRuns(s({ cron: "0 9 * * 1,3,5", tz: "UTC", start: "2026-12-07" }), 1, at);
    expect(new Date(utc[0] as number).toISOString()).toBe("2026-12-07T09:00:00.000Z");
  });

  it("開始日より前は数えず、終了日と回数で終える", () => {
    const at = Date.UTC(2026, 11, 7, 0, 0);
    const daily = s({ cron: "0 9 * * *", start: "2026-12-10", end: "date", until: "2026-12-11" });
    expect(upcomingRuns(daily, 5, at).map((r) => formatRun(r, "Asia/Tokyo", at))).toEqual([
      "12月10日（木）9:00",
      "12月11日（金）9:00",
    ]);
    const counted = s({ cron: "0 9 * * *", start: "2026-12-07", end: "count", count: 3 });
    expect(upcomingRuns(counted, 5, at, 1)).toHaveLength(2);
    expect(upcomingRuns(counted, 5, at, 3)).toHaveLength(0);
  });

  it("夏時間をまたいでも壁時計の時刻で実行する", () => {
    // 2027-03-14 に米国は夏時間に入る（太平洋時間 -8 → -7）
    const at = Date.UTC(2027, 2, 12, 0, 0);
    const runs = upcomingRuns(s({ cron: "0 9 * * *", tz: "America/Los_Angeles", start: "2027-03-12" }), 3, at);
    expect(runs.map((r) => new Date(r).toISOString())).toEqual([
      "2027-03-12T17:00:00.000Z",
      "2027-03-13T17:00:00.000Z",
      "2027-03-14T16:00:00.000Z",
    ]);
    const w = Date.UTC(2027, 2, 14, 9, 0);
    expect(wallOf(instantOf(w, "America/Los_Angeles"), "America/Los_Angeles")).toBe(w);
  });

  it("保存前の確かめ", () => {
    const ok = defaultSchedule(Date.UTC(2026, 11, 7));
    expect(checkSchedule(ok)).toBeUndefined();
    expect(checkSchedule({ ...ok, end: "date", until: "2026-12-01" })).toBe("終了日は開始日より後にしてください");
    expect(checkSchedule({ ...ok, end: "count", count: 0 })).toBe("回数は1〜999で指定してください");
    expect(checkSchedule({ ...ok, tz: "Mars/Base" })).toBe("タイムゾーンが読めません");
    expect(checkSchedule({ ...ok, form: { ...ok.form, mode: "cron", cron: "*/10 * * * *" } })).toBe(
      "1時間より短い間隔では実行できません",
    );
  });
});

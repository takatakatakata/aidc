import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultSchedule, type Schedule } from "@aidc/shared";
import { openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
import { createProject, Engine, queries, updateProject } from "../src/index.ts";
import { TurnConnector } from "./turns.ts";

// 定期プロジェクト（M5⑤〜⑦）：設定の保存、予定回の検知、待機、2回目以降の計画の流用

function setup() {
  const store = openStore(":memory:");
  const engine = new Engine({
    seed: "sample",
    store,
    agent: new TurnConnector({}),
    dataDir: mkdtempSync(join(tmpdir(), "aidc-sched-")),
    replayScenario: "t",
    manual: true,
  });
  return { db: store.db, ctx: engine.ctx, engine };
}

const weekly = (o: Partial<Schedule> = {}): Schedule => ({
  ...defaultSchedule(Date.UTC(2026, 11, 7)),
  start: "2026-12-07",
  ...o,
});

describe("定期実行の設定", () => {
  it("保存し、説明と設定を詳細に出す。誤った設定は理由つきで断る", () => {
    const s = setup();
    const id = createProject(s.ctx, {
      title: "週次の動画",
      body: "作る",
      goal: "30秒",
      completionApproval: false,
      schedule: weekly({ form: { ...weekly().form, days: [1, 3, 5] } }),
    });
    const p = queries.project(s.db, id);
    expect(p?.recurring).toBe("毎週月・水・金曜 9:00");
    expect(p?.schedule?.cron).toBe("0 9 * * 1,3,5");
    expect(() =>
      createProject(s.ctx, {
        title: "x",
        body: "x",
        goal: "x",
        completionApproval: false,
        schedule: weekly({ form: { ...weekly().form, mode: "cron", cron: "*/5 * * * *" } }),
      }),
    ).toThrow("定期実行：1時間より短い間隔では実行できません");
    // 定期実行をやめる
    updateProject(s.ctx, id, {
      title: "週次の動画",
      body: "作る",
      goal: "30秒",
      completionApproval: false,
      schedule: null,
      version: 1,
    });
    expect(queries.project(s.db, id)?.recurring).toBe("");
  });
});

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultSchedule } from "@aidc/shared";
import { openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
import { createProject, Engine, queries, requestProject } from "../src/index.ts";
import { finishRun } from "../src/ops.ts";
import { TurnConnector } from "./turns.ts";

// プロジェクトの完了の演出：完了の直後に、部長が部署の部屋でメンバー全員にメンションして労う

function setup() {
  const store = openStore(":memory:");
  const engine = new Engine({
    seed: "sample",
    store,
    agent: new TurnConnector({}),
    dataDir: mkdtempSync(join(tmpdir(), "aidc-celebrate-")),
    replayScenario: "t",
    manual: true,
  });
  const db = store.db;
  const ctx = engine.ctx;
  const dept = queries.org(db).departments[0];
  if (!dept?.managerId) throw new Error("部署がありません");
  const start = (title: string, recurring = false) => {
    const id = createProject(ctx, {
      title,
      body: "書く",
      goal: "1ページ",
      completionApproval: false,
      ...(recurring ? { schedule: { ...defaultSchedule(Date.UTC(2026, 11, 7)), start: "2026-12-07" } } : {}),
    });
    requestProject(ctx, id, dept.id, 1);
    return queries.project(db, id)?.run?.id ?? "";
  };
  const room = () => queries.messages(db, dept.id);
  const members = () => queries.org(db).employees.filter((e) => e.departmentId === dept.id && e.position === "member");
  return { db, ctx, dept, start, room, members };
}

describe("プロジェクトの完了の労い", () => {
  it("完了すると、部長がメンバー全員にメンションした投稿だけが部屋に残る", () => {
    const s = setup();
    const runId = s.start("議事録の手引き");
    finishRun(s.ctx, runId, "completed");
    const room = s.room();
    expect(room).toHaveLength(1);
    const m = room[0];
    const members = s.members();
    expect(members.length).toBeGreaterThan(0);
    expect(m).toMatchObject({ senderId: s.dept.managerId, kind: "text", tag: "celebrate" });
    expect(new Set(m?.mentions)).toEqual(new Set(members.map((e) => e.id)));
    for (const e of members) expect(m?.body).toContain(`@${e.handle}`);
    expect(m?.body).toContain("議事録の手引き");
  });

  it("中止、定期プロジェクトの各回の完了では労わない", () => {
    const s = setup();
    finishRun(s.ctx, s.start("やめる"), "cancelled");
    expect(s.room()).toEqual([]);
    finishRun(s.ctx, s.start("毎週の速報", true), "completed");
    expect(s.room()).toEqual([]);
  });

  it("メンバーがいない部署では労わない", () => {
    const s = setup();
    s.db
      .prepare("UPDATE employees SET department_id = NULL WHERE department_id = ? AND position = 'member'")
      .run(s.dept.id);
    finishRun(s.ctx, s.start("ひとりで"), "completed");
    expect(s.room()).toEqual([]);
  });
});

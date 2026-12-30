import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore, type Store } from "@aidc/store";
import { describe, expect, it } from "vitest";
import {
  createProject,
  decide,
  Engine,
  postCeoMessage,
  queries,
  requestProject,
  searchHistory,
  settingsOf,
  updateSettings,
  usageOf,
} from "../src/index.ts";
import { type Turn, TurnConnector } from "./turns.ts";

// 利用枠の上限・同時実行・設定の版・業務履歴（M3④）を、台本の接続先で確かめる。

const PLAN = {
  tool: "submit_plan",
  input: {
    summary: "調査して報告します。",
    steps: [{ title: "調査", detail: "調べる", assignee: "@ren", deliverable: "research.md", check_method: "5観点" }],
  },
};

const later = (min: number) => new Date(Date.now() + min * 60_000).toISOString();
const earlier = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

function setup(turns: Record<string, Turn>, opts: { manual?: boolean } = {}) {
  const store = openStore(":memory:");
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-limits-"));
  const agent = new TurnConnector(turns);
  const engine = new Engine({
    seed: "sample",
    store,
    agent,
    dataDir,
    replayScenario: "t",
    manual: opts.manual ?? true,
    retryDelayMs: 0,
  });
  const db = store.db;
  const dept = queries.org(db).departments[0];
  if (!dept) throw new Error("部署がありません");
  return { store, db, agent, engine, dept };
}

function project(engine: Engine, departmentId: string, title = "調査") {
  const pid = createProject(engine.ctx, { title, body: "調べる", goal: "5観点", completionApproval: false });
  requestProject(engine.ctx, pid, departmentId, 1);
  return pid;
}

/** 2つ目の部署（部長 @kenta）を足す */
function secondDepartment(store: Store) {
  const db = store.db;
  db.prepare("INSERT INTO departments (id, name, domain, policy) VALUES ('dept_2', '開発部', '', '')").run();
  db.prepare(
    `INSERT INTO employees (id, handle, name, kana, position, role_id, department_id, model, effort, skill)
     VALUES ('emp_kenta', 'kenta', '佐藤 健太', 'さとう けんた', 'manager', 'role_management', 'dept_2', NULL, NULL, '')`,
  ).run();
  db.prepare("UPDATE departments SET manager_id = 'emp_kenta' WHERE id = 'dept_2'").run();
  return "dept_2";
}

const employee = (store: Store, handle: string) => queries.org(store.db).employees.find((e) => e.handle === handle);

describe("使用制限", () => {
  const reset = later(90);
  const rejected = {
    kind: "limit" as const,
    status: "rejected",
    windows: [
      { name: "five_hour", utilization: 1, resetsAt: reset, status: "rejected" },
      { name: "seven_day", utilization: 0.42, resetsAt: later(60 * 24 * 3), status: "allowed" },
    ],
  };

  it("上限に達したら新しい作業を始めず使用制限の解除待ちにし、リセット後に回復を確認して続きから再開する", async () => {
    const { store, db, engine, agent, dept } = setup({
      "misaki-01": { limit: rejected, fail: "limit" },
      "misaki-02": { actions: [PLAN] },
    });
    const pid = project(engine, dept.id);
    await engine.step();

    // リセット予定まで止める。回数には数えない
    expect(await engine.step()).toBe(false);
    const ev = db.prepare("SELECT tries, wait_reason, interrupted FROM manager_events").get();
    expect(ev).toEqual({ tries: 0, wait_reason: "limit", interrupted: 1 });
    expect(employee(store, "misaki")).toMatchObject({ state: "作業待ち" });
    expect(employee(store, "misaki")?.stateDetail).toMatch(/^使用制限の解除待ち/);
    expect(queries.messages(db, dept.id).at(-1)?.body).toMatch(/使用制限に達したため/);

    // 利用枠の画面：使用率・リセット予定・上限に達した枠・利用枠待ちの仕事
    const u = usageOf(db, { mode: "claude-code", available: true, detail: "", authMethod: "claude.ai", plan: "max" });
    expect(u.limitedUntil).toBe(reset);
    expect(u.windows).toEqual([
      { name: "five_hour", label: "5時間ごとの枠", percent: 100, resetsAt: reset, reached: true },
      expect.objectContaining({ name: "seven_day", label: "週の枠", percent: 42, reached: false }),
    ]);
    expect(u.waiting).toEqual([expect.objectContaining({ kind: "manager", employeeName: "高橋 美咲" })]);
    expect(u.auth).toEqual({ mode: "claude-code", method: "claude.ai", plan: "max" });
    expect(u.today).toEqual([expect.objectContaining({ name: "企画部", runs: 1 })]);

    // リセット予定を過ぎた：次の実行で回復を確かめ、途中で止まった対応の続きとして進める
    db.prepare("UPDATE usage_state SET limited_until = ?").run(earlier(1));
    db.prepare("UPDATE manager_events SET not_before = ?").run(earlier(1));
    expect(usageOf(db, undefined).waiting).toHaveLength(1);
    await engine.step();
    expect(agent.requests[1]?.prompt).toMatch(/^【前回の対応が途中で止まりました】/);
    expect(queries.project(db, pid)?.phase).toBe("plan_review");
    expect(db.prepare("SELECT limited_until FROM usage_state").get()).toEqual({ limited_until: null });
    expect(usageOf(db, undefined).waiting).toEqual([]);
    // プロジェクトの詳細：上限で止まった回数と、実行の中で届いた週の枠の使用率（要件 Q083）
    expect(queries.project(db, pid)?.run?.usage).toMatchObject({
      runs: 2,
      limitStops: 1,
      week: { first: 42, last: 42 },
    });
  });

  it("リセット予定が分からないまま上限で止まったら、しばらく待ってから試す", async () => {
    const { db, engine, dept } = setup({ "misaki-01": { fail: "limit" } });
    project(engine, dept.id);
    await engine.step();
    const until = usageOf(db, undefined).limitedUntil;
    expect(until && Date.parse(until) - Date.now()).toBeGreaterThan(10 * 60_000);
    expect(await engine.step()).toBe(false);
  });

  it("メンバーの作業が上限で止まったら、作業を使用制限の解除待ちとして示す", async () => {
    const { store, db, engine, dept } = setup({
      "misaki-01": { actions: [PLAN] },
      "misaki-02": { actions: [{ tool: "request_work", input: { step: 1, instruction: "調べて research.md に" } }] },
      "ren-01": { limit: rejected, fail: "limit" },
    });
    const pid = project(engine, dept.id);
    await engine.step();
    const req = queries.requests(db).find((r) => r.kind === "plan_review");
    if (!req) throw new Error("計画の確認がありません");
    decide(engine.ctx, req.id, { decision: "approve", version: req.version, approvalStepIds: [] });
    await engine.step();
    await engine.step();
    const task = queries.project(db, pid)?.run?.tasks[0];
    expect(task).toMatchObject({ state: "待機", waitReason: "limit", tries: 0 });
    expect(task?.stateReason).toMatch(/^使用制限の解除待ち/);
    expect(employee(store, "ren")?.stateDetail).toMatch(/使用制限の解除待ち/);
  });
});

describe("同時実行", () => {
  it("既定は1つずつ。設定で増やすと別のプロジェクトを並行して動かす", async () => {
    let open1: () => void = () => {};
    let open2: () => void = () => {};
    const g1 = new Promise<void>((r) => (open1 = r));
    const g2 = new Promise<void>((r) => (open2 = r));
    const { store, engine, agent, dept } = setup(
      { "misaki-01": { actions: [PLAN], gate: g1 }, "kenta-01": { actions: [PLAN], gate: g2 } },
      { manual: false },
    );
    const d2 = secondDepartment(store);
    project(engine, dept.id, "調査A");
    project(engine, d2, "調査B");
    await agent.hung;
    await new Promise((r) => setTimeout(r, 30));
    expect(agent.requests).toHaveLength(1);
    open1();
    for (let i = 0; i < 50 && agent.requests.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
    expect(agent.requests).toHaveLength(2);
    open2();
    await engine.idle();

    // 並行数を2にすると、2つの部署の部長が同時に動く
    let open3: () => void = () => {};
    const g3 = new Promise<void>((r) => (open3 = r));
    const b = setup(
      { "misaki-01": { actions: [PLAN], gate: g3 }, "kenta-01": { actions: [PLAN], gate: g3 } },
      {
        manual: false,
      },
    );
    const d2b = secondDepartment(b.store);
    updateSettings(b.engine.ctx, { values: { "run.concurrency": "2" }, version: 0 });
    project(b.engine, b.dept.id, "調査A");
    project(b.engine, d2b, "調査B");
    for (let i = 0; i < 50 && b.agent.requests.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
    expect(b.agent.requests).toHaveLength(2);
    open3();
    await b.engine.idle();
    await b.engine.stop();
    await engine.stop();
  });
});

describe("設定と実行の記録", () => {
  it("設定は版を確認して保存し、変更を記録する。実行記録には接続先と設定版を残す", async () => {
    const { db, engine, agent, dept } = setup({ "misaki-01": { actions: [PLAN] } });
    expect(settingsOf(db)).toMatchObject({ version: 0, values: { "run.concurrency": "1", "run.retries": "2" } });

    expect(() => updateSettings(engine.ctx, { values: { "run.retries": "9" }, version: 0 })).toThrow(/0〜5/);
    expect(() => updateSettings(engine.ctx, { values: { "ai.manager.model": "gpt" }, version: 0 })).toThrow(
      /fable・opus・sonnet・haiku/,
    );
    expect(() => updateSettings(engine.ctx, { values: { "run.retries": "3" }, version: 5 })).toThrow(/ほかの画面/);

    // 部長のモデルを社員に決めていなければ、設定の管理役の初期値を使う
    db.prepare("UPDATE employees SET model = NULL, effort = NULL WHERE handle = 'misaki'").run();
    const s = updateSettings(
      engine.ctx,
      { values: { "run.retries": "3", "ai.manager.model": "opus", "ai.manager.effort": "high" }, version: 0 },
      { device: "PC" },
    );
    expect(s.version).toBe(1);
    expect(s.history.map((h) => [h.key, h.previous, h.value, h.device])).toEqual([
      ["ai.manager.effort", "", "high", "PC"],
      ["ai.manager.model", "", "opus", "PC"],
      ["run.retries", "2", "3", "PC"],
    ]);
    // 変わらない保存は版を上げない
    expect(updateSettings(engine.ctx, { values: { "run.retries": "3" }, version: 1 }).version).toBe(1);

    project(engine, dept.id);
    await engine.step();
    expect(agent.requests[0]).toMatchObject({ model: "opus", effort: "high" });
    expect(db.prepare("SELECT connector, settings_version, model, effort FROM agent_runs").get()).toEqual({
      connector: "replay",
      settings_version: 1,
      model: "opus",
      effort: "high",
    });
  });
});

describe("業務履歴", () => {
  it("部署・プロジェクト・種類・キーワードで絞り込み、新しい順に続きを読める", async () => {
    const { db, engine, dept } = setup({ "misaki-01": { actions: [PLAN] } });
    const pid = project(engine, dept.id, "市場調査");
    await engine.step();
    updateSettings(engine.ctx, { values: { "run.retries": "1" }, version: 0 }, { device: "PC" });

    const all = searchHistory(db, {});
    expect(all.items.map((h) => h.kind)).toEqual([
      "settings_changed",
      "agent_run",
      "tool:submit_plan",
      "project_requested",
      "project_created",
    ]);
    // 回から部署とプロジェクトを補っている
    expect(all.items.find((h) => h.kind === "agent_run")).toMatchObject({
      category: "run",
      departmentName: "企画部",
      projectTitle: "市場調査",
      actorName: "高橋 美咲",
    });
    expect(all.items[0]).toMatchObject({ category: "settings", device: "PC", actorName: "CEO" });

    expect(searchHistory(db, { category: "project" }).items.map((h) => h.kind)).toEqual(["project_created"]);
    expect(searchHistory(db, { category: "instruction" }).items.map((h) => h.kind)).toEqual(["project_requested"]);
    expect(searchHistory(db, { category: "report" }).items.map((h) => h.kind)).toEqual(["tool:submit_plan"]);
    expect(searchHistory(db, { projectId: pid }).items).toHaveLength(4);
    expect(searchHistory(db, { departmentId: dept.id, category: "run" }).items).toHaveLength(1);
    expect(searchHistory(db, { q: "やり直す回数" }).items.map((h) => h.kind)).toEqual(["settings_changed"]);
    expect(searchHistory(db, { q: "100%_" }).items).toEqual([]);

    const page = searchHistory(db, { limit: 2 });
    expect(page.hasMore).toBe(true);
    const rest = searchHistory(db, { limit: 10, before: page.items[1]?.id });
    expect(rest.items.map((h) => h.kind)).toEqual(["tool:submit_plan", "project_requested", "project_created"]);
    expect(rest.hasMore).toBe(false);
  });
});

describe("部長の会話の引き継ぎ", () => {
  it("会話が設定の回数に達したら、部屋のやり取りと状況を引き継いで新しい会話にする", async () => {
    const store = openStore(":memory:");
    const dataDir = mkdtempSync(join(tmpdir(), "aidc-handover-"));
    const agent = new TurnConnector({
      "misaki-01": { actions: [PLAN] },
      "misaki-02": { result: "承知しました" },
      "misaki-03": { result: "承知しました" },
    });
    const engine = new Engine({
      seed: "sample",
      store,
      agent,
      dataDir,
      replayScenario: "t",
      manual: true,
      managerTurns: 2,
    });
    const dept = queries.org(store.db).departments[0];
    if (!dept) throw new Error("部署がありません");
    project(engine, dept.id);
    await engine.step();
    postCeoMessage(engine.ctx, dept.id, "対象は新人向けでお願いします");
    await engine.step();
    postCeoMessage(engine.ctx, dept.id, "見本は架空の定例会議にしてください");
    await engine.step();

    const [first, second, third] = agent.requests;
    expect(second?.sessionId).toBe(first?.newSessionId);
    expect(third?.newSessionId).toBeTruthy();
    expect(third?.newSessionId).not.toBe(first?.newSessionId);
    expect(third?.prompt).toMatch(/^【引き継ぎ】/);
    expect(third?.prompt).toMatch(/CEO（@ceo）：対象は新人向けでお願いします/);
    expect(third?.prompt).toMatch(/【出来事】\nCEOが部屋に投稿しました：見本は架空の定例会議にしてください/);
    expect(third?.prompt).toMatch(/CEOへの未対応の依頼：\n- 計画書の確認/);
    expect(searchHistory(store.db, { q: "引き継ぎ" }).items.map((h) => h.kind)).toEqual(["manager_handover"]);
  });
});

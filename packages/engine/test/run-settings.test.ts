import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WORKFLOW_MAX_CONCURRENT } from "@aidc/shared";
import { openStore, type Store } from "@aidc/store";
import { describe, expect, it } from "vitest";
import {
  appCapabilities,
  capabilitiesOf,
  createProject,
  decide,
  Engine,
  externalAllowed,
  folderAllowed,
  judge,
  pauseProject,
  queries,
  requestProject,
  resumeProject,
  safetyDevices,
  toolsFor,
  updateSettings,
  usedMinutes,
} from "../src/index.ts";
import { settingValue, workflowSize } from "../src/setting-values.ts";
import { type Turn, TurnConnector } from "./turns.ts";

// 設定 › 実行の残りの項目と権限（M7⑥）

const PLAN = {
  tool: "submit_plan",
  input: {
    summary: "調べてまとめます。",
    steps: [{ title: "調査", detail: "調べる", assignee: "@ren", deliverable: "r.md", check_method: "見る" }],
  },
};
const REQUEST = { tool: "request_work", input: { step: 1, instruction: "調べて r.md に" } };

function setup(turns: Record<string, Turn>, opts: { taskLimitMs?: number; store?: Store; dataDir?: string } = {}) {
  const store = opts.store ?? openStore(":memory:");
  const agent = new TurnConnector(turns);
  const dataDir = opts.dataDir ?? mkdtempSync(join(tmpdir(), "aidc-runset-"));
  const engine = new Engine({
    seed: "sample",
    store,
    agent,
    dataDir,
    replayScenario: "t",
    manual: true,
    retryDelayMs: 0,
    taskLimitMs: opts.taskLimitMs,
  });
  const db = store.db;
  const ctx = engine.ctx;
  const dept = queries.org(db).departments[0];
  if (!dept) throw new Error("部署がありません");
  const set = (values: Record<string, string>, device?: string) =>
    updateSettings(ctx, { values, version: settingsVersion() }, { device });
  const settingsVersion = () =>
    (db.prepare("SELECT max(version) AS v FROM settings_history").get() as { v: number | null }).v ?? 0;
  return { store, agent, engine, db, ctx, dept, set, dataDir };
}

async function started(t: ReturnType<typeof setup>) {
  const pid = createProject(t.ctx, { title: "調査", body: "調べる", goal: "まとまる", completionApproval: false });
  requestProject(t.ctx, pid, t.dept.id, 1);
  await t.engine.step();
  const plan = queries.requests(t.db).find((r) => r.kind === "plan_review" && r.status === "open");
  if (!plan) throw new Error("計画の確認依頼がありません");
  decide(t.ctx, plan.id, { decision: "approve", version: plan.version });
  const project = () => {
    const p = queries.project(t.db, pid);
    if (!p) throw new Error("プロジェクトがありません");
    return p;
  };
  const runId = project().run?.id ?? "";
  const system = () =>
    queries
      .messages(t.db, t.dept.id)
      .filter((m) => m.kind === "system")
      .map((m) => m.body);
  return { pid, project, runId, system };
}

describe("実行管理：時間の上限", () => {
  it("1回の作業が時間の上限を超えたら止めて失敗にし、やり直さずに部長に判断を任せる", async () => {
    const t = setup(
      { "misaki-01": { actions: [PLAN] }, "misaki-02": { actions: [REQUEST] }, "ren-01": { untilAbort: true } },
      { taskLimitMs: 30 },
    );
    const p = await started(t);
    await t.engine.step(); // 部長が依頼する
    await t.engine.step(); // メンバーの作業が上限を超える
    const task = p.project().run?.tasks[0];
    expect(task?.status).toBe("failed");
    const ar = t.db
      .prepare("SELECT status, reason, error FROM agent_runs WHERE task_id = ? ORDER BY started_at DESC")
      .get(task?.id ?? "") as { status: string; reason: string; error: string };
    expect(ar).toMatchObject({ status: "failed", reason: "timeout" });
    expect(ar.error).toMatch(/時間の上限/);
    // やり直しの予定は入れず、部長への知らせになる
    const ev = t.db.prepare("SELECT body FROM manager_events WHERE kind = 'task_failed'").get() as
      | { body: string }
      | undefined;
    expect(ev?.body).toMatch(/時間の上限を超えたため止めました/);
    expect(ev?.body).toMatch(/作業を分けて/);
  });

  it("1回のプロジェクトの総実行時間が上限に達したら中断してCEOに知らせ、再開するとそこから数え直す", async () => {
    const t = setup({
      "misaki-01": { actions: [PLAN] },
      "misaki-02": { actions: [REQUEST] },
      "ren-01": { actions: [{ tool: "submit_report", input: { summary: "まとめました" } }] },
    });
    t.set({ "run.totalMinutes": "30" });
    const p = await started(t);
    // 計画づくりに40分かかったことにする
    t.db
      .prepare("UPDATE agent_runs SET started_at = ?, ended_at = ? WHERE run_id = ?")
      .run(new Date(Date.now() - 41 * 60_000).toISOString(), new Date(Date.now() - 60_000).toISOString(), p.runId);
    expect(usedMinutes(t.db, p.runId)).toBeGreaterThanOrEqual(39);
    await t.engine.step(); // 部長が依頼する。終わったところで上限を確かめる
    expect(p.project()).toMatchObject({ paused: true });
    expect(p.system().some((b) => /総実行時間の上限（30分）に達したため/.test(b))).toBe(true);
    const report = queries.requests(t.db).find((r) => r.kind === "report" && r.status === "open");
    expect(report?.title).toMatch(/総実行時間の上限で中断しました/);
    // 中断中は動かない
    expect(await t.engine.step()).toBe(false);
    resumeProject(t.ctx, p.pid, p.project().version);
    expect(usedMinutes(t.db, p.runId)).toBeLessThan(1);
    await t.engine.step();
    expect(p.project()).toMatchObject({ paused: false });
    expect(p.project().run?.tasks[0]?.status).not.toBe("queued");
  });
});

describe("実行管理：中断と起動", () => {
  it("中断したときの作業を「すぐに止める」にすると、実行中の作業も止め、再開で続きから進める", async () => {
    const t = setup({
      "misaki-01": { actions: [PLAN] },
      "misaki-02": { actions: [REQUEST] },
      "ren-01": { untilAbort: true },
    });
    t.set({ "run.onPause": "now" });
    const p = await started(t);
    await t.engine.step();
    const running = t.engine.step();
    await t.agent.hung;
    pauseProject(t.ctx, p.pid, p.project().version);
    await running;
    const task = p.project().run?.tasks[0];
    expect(task).toMatchObject({ status: "queued" });
    expect(t.db.prepare("SELECT interrupted FROM tasks WHERE id = ?").get(task?.id ?? "")).toEqual({
      interrupted: 1,
    });
    expect(p.system().some((b) => /実行中の作業もすぐに止めます/.test(b))).toBe(true);
  });

  it("起動したときの再開を「中断して待つ」にすると、続きのあるプロジェクトを中断して起動する", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "aidc-runset-"));
    const t = setup({ "misaki-01": { actions: [PLAN] } }, { dataDir });
    const p = await started(t);
    // 計画の承認で、部長への知らせが残っている
    t.set({ "run.resumeOnStart": "hold" });
    expect(p.project()).toMatchObject({ paused: false });
    // 同じ保存データで起動し直す
    setup({}, { store: t.store, dataDir });
    expect(p.project()).toMatchObject({ paused: true });
    expect(p.system().some((b) => /AIDCを起動したため.*中断しました/.test(b))).toBe(true);
  });

  it("既定（自動で続ける）では、起動しても中断しない", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "aidc-runset-"));
    const t = setup({ "misaki-01": { actions: [PLAN] } }, { dataDir });
    const p = await started(t);
    setup({}, { store: t.store, dataDir });
    expect(p.project()).toMatchObject({ paused: false });
  });
});

describe("権限", () => {
  const own = (t: ReturnType<typeof setup>) =>
    queries.org(t.db).employees.find((e) => e.handle === "ren")?.capabilities;

  it("アプリ全体で止めた操作は、社員の権限にあっても渡さず、権限の追加も依頼できない", async () => {
    const t = setup({ "misaki-01": { actions: [PLAN] } });
    const p = await started(t);
    expect(appCapabilities(t.db)).toEqual(["web", "command", "browser", "install"]);
    expect(toolsFor(t.db, ["web", "command"]).tools).toContain("Bash");
    t.set({ "access.capabilities": "web" });
    expect(toolsFor(t.db, ["web", "command"])).toMatchObject({ sandbox: false });
    expect(toolsFor(t.db, ["web", "command"]).tools).not.toContain("Bash");
    expect(judge(t.db, p.runId, "command")).toEqual({ ok: false, reason: "app" });
    // 社員の権限の設定は書き換えない（アプリ全体で戻せば、元どおり使える）
    expect(own(t)).toEqual(["web", "command", "browser"]);
  });

  it("外部への送信を止めると、WebSearch・WebFetch と承認済みの利用申請も使わせない。権限の設定は残る", async () => {
    const t = setup({ "misaki-01": { actions: [PLAN] } });
    const p = await started(t);
    expect(externalAllowed(t.db)).toBe(true);
    const ren = queries.org(t.db).employees.find((e) => e.handle === "ren")?.id ?? "";
    const caps = () => capabilitiesOf(t.db, { employeeId: ren, runId: p.runId });
    expect(caps()).toEqual(["web", "command", "browser"]);
    t.set({ "access.external": "read" });
    expect(externalAllowed(t.db)).toBe(true);
    expect(caps()).toEqual(["web", "command", "browser"]);
    t.set({ "access.external": "none" });
    expect(externalAllowed(t.db)).toBe(false);
    expect(caps()).toEqual(["command", "browser"]);
    expect(toolsFor(t.db, ["web"]).tools).not.toContain("WebSearch");
    expect(judge(t.db, p.runId, "web")).toEqual({ ok: false, reason: "external" });
    expect(own(t)).toEqual(["web", "command", "browser"]);
  });

  it("専用フォルダの範囲を登録すると、その中のフォルダだけを選べ、外のものは実行の時点でも止める", () => {
    const t = setup({});
    const root = mkdtempSync(join(tmpdir(), "aidc-allowed-"));
    const inside = join(root, "案件A");
    mkdirSync(inside);
    const outside = mkdtempSync(join(tmpdir(), "aidc-outside-"));
    // 登録がなければ、これまでどおり選べる
    const before = createProject(t.ctx, {
      title: "外",
      body: "b",
      goal: "g",
      completionApproval: false,
      folder: outside,
    });
    expect(folderAllowed(t.db, outside)).toBe(true);
    t.set({ "access.folders": JSON.stringify([root]) });
    expect(folderAllowed(t.db, inside)).toBe(true);
    expect(folderAllowed(t.db, outside)).toBe(false);
    expect(() =>
      createProject(t.ctx, { title: "外2", body: "b", goal: "g", completionApproval: false, folder: outside }),
    ).toThrow(/専用フォルダの範囲」の外/);
    expect(
      createProject(t.ctx, { title: "中", body: "b", goal: "g", completionApproval: false, folder: inside }),
    ).toBeTruthy();
    expect(queries.project(t.db, before)?.folder).toBe(outside.replace(/^\/var\//, "/private/var/"));
  });

  it("設定の値を確認し、モデルと権限はPCでだけ変えられる", () => {
    const t = setup({});
    expect(() => t.set({ "access.folders": "[" })).toThrow(/読めません/);
    expect(() => t.set({ "access.folders": JSON.stringify(["/no/such/folder"]) })).toThrow(/見つかりません/);
    expect(() => t.set({ "access.capabilities": "web,rm" })).toThrow(/選んでください/);
    expect(() => t.set({ "run.taskMinutes": "1" })).toThrow(/5〜240/);
    // 外部への送信を止める・下げるのはスマホからもできる。広げるのはPCだけ（Q114）
    expect(t.set({ "access.external": "read" }, "スマホ").values["access.external"]).toBe("read");
    expect(t.set({ "access.external": "none" }, "スマホ").values["access.external"]).toBe("none");
    expect(() => t.set({ "access.external": "read" }, "スマホ")).toThrow(/「外部送信の制限」の変更はPCで行います/);
    expect(() => t.set({ "access.external": "approved" })).toThrow(/選んでください/);
    expect(() => t.set({ "access.capabilities": "web" }, "スマホ")).toThrow(/PCで行います/);
    expect(() => t.set({ "ai.manager.model": "opus" }, "スマホ")).toThrow(/「部長の既定モデル」の変更はPCで行います/);
    expect(t.set({ "office.motion": "0" }, "スマホ").values["office.motion"]).toBe("0");
  });

  it("UltraCode（Q127）：アプリ全体の上限に足せる。規模は小・中・大で、既定は小", () => {
    const t = setup({});
    expect(appCapabilities(t.db)).not.toContain("ultracode");
    expect(t.set({ "access.capabilities": "web,command,browser,ultracode" }).values["access.capabilities"]).toBe(
      "web,command,browser,ultracode",
    );
    expect(appCapabilities(t.db)).toContain("ultracode");
    expect(() => t.set({ "access.capabilities": "web,ultra" })).toThrow(/UltraCode（ultracode）/);
    expect(settingValue(t.db, "run.workflowSize")).toBe("small");
    expect(workflowSize(t.db)).toBe("small");
    expect(t.set({ "run.workflowSize": "large" }).values["run.workflowSize"]).toBe("large");
    expect(workflowSize(t.db)).toBe("large");
    expect(WORKFLOW_MAX_CONCURRENT[workflowSize(t.db)]).toBe(16);
    expect(() => t.set({ "run.workflowSize": "huge" })).toThrow(/small・medium・large/);
    // スマホからも変えられる（設定 › 実行の項目）
    expect(t.set({ "run.workflowSize": "medium" }, "スマホ").values["run.workflowSize"]).toBe("medium");
    // 保存した値が壊れていても既定の小で動かす
    t.db.prepare("UPDATE settings SET value = 'huge' WHERE key = 'run.workflowSize'").run();
    expect(workflowSize(t.db)).toBe("small");
  });
});

describe("安全対策", () => {
  it("5つの安全対策を内容といまの状態とともに返す。会社全体の許可ルールと伏せ字の設定に合わせて変わる", () => {
    const t = setup({});
    const state = (key: string) => safetyDevices(t.db).find((d) => d.key === key)?.state ?? "";
    expect(safetyDevices(t.db).map((d) => d.name)).toEqual([
      "送信前の確認",
      "ログイン情報の保護",
      "強制 push の制限",
      "機密情報の伏せ字",
      "外部の文章の扱い",
    ]);
    expect(state("confirm")).toBe("毎回は確認しないコマンド：会社全体はなし、プロジェクトごとはなし");
    expect(state("push")).toBe("禁止しているコマンド：会社全体はなし");
    expect(state("mask")).toMatch(/^登録した機密値 0 件。APIキーなどの形式 \d+ 種類は伏せます$/);
    const rule = t.db.prepare(
      "INSERT INTO permission_rules (id, kind, scope, target_id, pattern, action, outside) VALUES (?, 'command', ?, ?, ?, ?, ?)",
    );
    rule.run("r1", "company", "", "gh *", "allow", 1);
    rule.run("r2", "company", "", "git push --force *", "deny", 0);
    rule.run("r3", "project", "p1", "git push *", "allow", 1);
    expect(state("confirm")).toBe("毎回は確認しないコマンド：会社全体は gh *、プロジェクトごとは1件");
    expect(state("push")).toBe("禁止しているコマンド：会社全体は git push --force *");
    t.db
      .prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('data.maskPatterns', '0', '')")
      .run();
    expect(state("mask")).toContain("伏せません");
  });
});

describe("プロジェクト一覧の既定の絞り込み（v0.133）", () => {
  it("はじめは依頼中。前の版で「完了・中止」を選んでいたら「完了」で開き、もう選べない", () => {
    const store = openStore(":memory:");
    expect(settingValue(store.db, "office.listFilter")).toBe("active");
    store.db.prepare("INSERT INTO settings (key, value) VALUES ('office.listFilter', 'done')").run();
    expect(settingValue(store.db, "office.listFilter")).toBe("completed");
  });
});

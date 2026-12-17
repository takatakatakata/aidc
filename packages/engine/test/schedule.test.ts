import { existsSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { defaultSchedule, type Schedule } from "@aidc/shared";
import { openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
import {
  addDocument,
  callTool,
  cancelProject,
  createProject,
  decide,
  Engine,
  pauseProject,
  queries,
  requestProject,
  resumeProject,
  setRecurringApprovals,
  tickSchedules,
  updateProject,
} from "../src/index.ts";
import { finishRun, workspaceDir } from "../src/ops.ts";
import { projectBlock } from "../src/prompts.ts";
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

// ── 予定回の検知・待機・計画の流用 ─────────────

const H = 60 * 60_000;
/** 2026-12-07（月）0:00 UTC から毎時0分（UTC） */
const hourly = (o: Partial<Schedule> = {}): Schedule =>
  weekly({
    tz: "UTC",
    form: { ...weekly().form, mode: "hourly", every: 1, minute: 0, from: 0, to: 23 },
    ...o,
  });
const T0 = Date.UTC(2026, 11, 7, 0, 30); // 依頼した時刻

function recurringSetup(schedule: Schedule = hourly(), completionApproval = false) {
  const s = setup();
  const dept = queries.org(s.db).departments[0];
  if (!dept?.managerId) throw new Error("部署がありません");
  const id = createProject(s.ctx, { title: "毎時の速報", body: "書く", goal: "200字", completionApproval, schedule });
  const project = () => {
    const p = queries.project(s.db, id);
    if (!p) throw new Error("プロジェクトがありません");
    return p;
  };
  const manager = { role: "manager" as const, employeeId: dept.managerId, runId: "", agentRunId: "" };
  /** いまの回の計画書を出して承認する（承認するステップ番号を選べる） */
  const approvePlan = (stages: number[] = []) => {
    const runId = project().run?.id ?? "";
    const r = callTool(s.ctx, { ...manager, runId }, "submit_plan", {
      summary: "2ステップ",
      steps: [
        { title: "調査", detail: "調べる", assignee: "@ren", deliverable: "a.md", check_method: "読む" },
        { title: "執筆", detail: "書く", assignee: "@aoi", deliverable: "b.md", check_method: "読む" },
      ],
    });
    if (r.isError) throw new Error(r.text);
    const req = queries.requests(s.db).find((x) => x.kind === "plan_review" && x.status === "open");
    if (!req) throw new Error("確認依頼がありません");
    const steps = project().run?.plan?.steps ?? [];
    decide(s.ctx, req.id, {
      decision: "approve",
      version: req.version,
      approvalStepIds: stages.map((n) => steps[n - 1]?.id ?? ""),
    });
  };
  /** いまの回を終える（作業の流れは flow.test で確かめる） */
  const finish = (status: "completed" | "cancelled" = "completed") => finishRun(s.ctx, project().run?.id ?? "", status);
  return { ...s, dept, id, project, approvePlan, finish };
}

describe("定期プロジェクトの実行", () => {
  it("依頼で初回が始まり、予定の時刻に次の回が届く。2回目以降は前回の計画書を流用し、確認なしで始まる", () => {
    const t = recurringSetup();
    requestProject(t.ctx, t.id, t.dept.id, 1);
    expect(t.project().run).toMatchObject({ seq: 1, phase: "planning" });
    expect(t.project().nextRunAt).toBeTruthy();
    t.approvePlan([2]);
    t.finish();
    // 回の合間：依頼済みのまま、次の予定を待つ
    expect(t.project()).toMatchObject({ status: "requested", run: { seq: 1, phase: "completed" } });

    const at = Date.parse(t.project().nextRunAt ?? "");
    expect(tickSchedules(t.ctx, at + 30_000)).toBe(true);
    const p = t.project();
    expect(p.run).toMatchObject({ seq: 2, phase: "running" });
    expect(p.run?.plan).toMatchObject({ status: "approved", revision: 1 });
    expect(p.run?.plan?.steps.map((x) => [x.title, x.status, x.needsApproval])).toEqual([
      ["調査", "pending", false],
      ["執筆", "pending", true],
    ]);
    expect(p.rounds.map((r) => r.seq)).toEqual([2, 1]);
    expect(p.rounds[0]?.slotAt).toBe(new Date(at).toISOString());
    // 同じ予定回は二度処理しない
    expect(tickSchedules(t.ctx, at + 60_000)).toBe(false);
    expect(t.project().rounds).toHaveLength(2);
    // 部長への知らせ：前回の計画書を流用する
    const ev = t.db.prepare("SELECT body FROM manager_events WHERE run_id = ?").get(p.run?.id ?? "") as {
      body: string;
    };
    expect(ev.body).toContain("前回の承認済みの計画書を流用");
  });

  it("完了の承認なしの回は、部長の完了の報告がCEOの受信箱に残る（回ごとに届く）", () => {
    const t = recurringSetup();
    requestProject(t.ctx, t.id, t.dept.id, 1);
    t.approvePlan();
    const runId = t.project().run?.id ?? "";
    t.db
      .prepare("UPDATE plan_steps SET status = 'done' WHERE plan_id IN (SELECT id FROM plans WHERE run_id = ?)")
      .run(runId);
    const manager = { role: "manager" as const, employeeId: t.dept.managerId ?? "", runId, agentRunId: "" };
    const r = callTool(t.ctx, manager, "report_completion", {
      summary: "完成",
      assessment: "満たす",
      record: "# 実績書",
    });
    expect(r.isError).toBeFalsy();
    expect(t.project().run).toMatchObject({ seq: 1, phase: "completed" });
    const report = queries.requests(t.db).find((x) => x.kind === "report");
    expect(report).toMatchObject({ status: "open", title: "完了の報告：毎時の速報" });
    decide(t.ctx, report?.id ?? "", { decision: "acknowledge", version: report?.version ?? 0 });
    expect(queries.requests(t.db).find((x) => x.kind === "report")?.status).toBe("acknowledged");
  });

  it("前の回が終わっていなければ次の回は待機し、待機できるのは一つまで。終わったら待機中の回が始まる", () => {
    const t = recurringSetup();
    requestProject(t.ctx, t.id, t.dept.id, 1);
    t.approvePlan();
    const first = Date.parse(t.project().nextRunAt ?? "");
    tickSchedules(t.ctx, first + 1000);
    expect(t.project()).toMatchObject({ waiting: true, run: { seq: 1 } });
    tickSchedules(t.ctx, first + H + 1000);
    expect(t.project().slots.map((x) => [x.outcome, x.reason])).toEqual([
      ["skipped", "前の回が終わっておらず、待機できる回は一つまでのため"],
      ["waiting", "前の回が終わっていないため待機"],
    ]);
    t.finish();
    expect(t.project()).toMatchObject({ waiting: false, run: { seq: 2, phase: "running" } });
    expect(t.project().rounds[0]?.slotAt).toBe(new Date(first).toISOString());
  });

  it("予定を逃したら、スキップする設定では記録だけ残し、復帰後に実行する設定では最新の一回だけを補う", () => {
    for (const missed of ["skip", "catchup"] as const) {
      const t = recurringSetup(hourly({ missed }));
      requestProject(t.ctx, t.id, t.dept.id, 1);
      t.approvePlan();
      t.finish();
      const first = Date.parse(t.project().nextRunAt ?? "");
      // 3時間スリープしていた（3つの予定回を逃した）
      tickSchedules(t.ctx, first + 2 * H + 20 * 60_000);
      const p = t.project();
      if (missed === "skip") {
        expect(p.rounds).toHaveLength(1);
        expect(p.slots.filter((x) => x.outcome === "skipped")).toHaveLength(3);
      } else {
        expect(p.rounds.map((r) => r.seq)).toEqual([2, 1]);
        expect(p.rounds[0]?.slotAt).toBe(new Date(first + 2 * H).toISOString());
        expect(p.slots.filter((x) => x.outcome === "skipped").map((x) => x.reason)[0]).toContain("最新の予定回だけ");
      }
      expect(Date.parse(t.project().nextRunAt ?? "")).toBe(first + 3 * H);
    }
  });

  it("中断中に来た予定回はスキップし、再開すると予定に戻る", () => {
    const t = recurringSetup();
    requestProject(t.ctx, t.id, t.dept.id, 1);
    t.approvePlan();
    t.finish();
    pauseProject(t.ctx, t.id, t.project().version);
    expect(t.project()).toMatchObject({ paused: true });
    const first = Date.parse(t.project().nextRunAt ?? "");
    tickSchedules(t.ctx, first + 1000);
    expect(t.project().slots[0]).toMatchObject({ outcome: "skipped", reason: "中断中のため" });
    resumeProject(t.ctx, t.id, t.project().version);
    tickSchedules(t.ctx, first + H + 1000);
    expect(t.project().run).toMatchObject({ seq: 2 });
  });

  it("回数で終える設定では、最後の回が終わったら完了にする", () => {
    const t = recurringSetup(hourly({ end: "count", count: 2 }));
    requestProject(t.ctx, t.id, t.dept.id, 1);
    t.approvePlan();
    t.finish();
    tickSchedules(t.ctx, Date.parse(t.project().nextRunAt ?? "") + 1000);
    expect(t.project()).toMatchObject({ nextRunAt: null, run: { seq: 2 } });
    t.finish();
    expect(t.project().status).toBe("completed");
  });

  it("中止はプロジェクト全体の中止：待機中の回を取り除き、以後の回も始めない", () => {
    const t = recurringSetup();
    requestProject(t.ctx, t.id, t.dept.id, 1);
    t.approvePlan();
    t.finish();
    cancelProject(t.ctx, t.id, t.project().version);
    expect(t.project()).toMatchObject({ status: "cancelled", nextRunAt: null });
    expect(tickSchedules(t.ctx, T0 + 10 * H)).toBe(false);
    expect(t.project().rounds).toHaveLength(1);
  });

  it("進行中の部署にも依頼でき、初回は待機して、進行中のプロジェクトが終わってから依頼した順に始まる", () => {
    const t = recurringSetup();
    const other = createProject(t.ctx, { title: "通常", body: "x", goal: "x", completionApproval: false });
    requestProject(t.ctx, other, t.dept.id, 1);
    // 通常のプロジェクトは進行中の部署に依頼できない
    const third = createProject(t.ctx, { title: "通常2", body: "x", goal: "x", completionApproval: false });
    expect(() => requestProject(t.ctx, third, t.dept.id, 1)).toThrow(/定期プロジェクトを除く/);
    requestProject(t.ctx, t.id, t.dept.id, 1);
    const second = createProject(t.ctx, {
      title: "毎時の速報2",
      body: "x",
      goal: "x",
      completionApproval: false,
      schedule: hourly(),
    });
    requestProject(t.ctx, second, t.dept.id, 1);
    expect(t.project()).toMatchObject({ status: "requested", waiting: true, run: null });
    expect(queries.org(t.db).departments[0]).toMatchObject({ activeProjectId: other });
    finishRun(t.ctx, queries.project(t.db, other)?.run?.id ?? "", "completed");
    // 依頼した順：先に依頼した定期プロジェクトの初回が計画書から始まる
    expect(t.project()).toMatchObject({ waiting: false, run: { seq: 1, phase: "planning" } });
    expect(queries.project(t.db, second)).toMatchObject({ waiting: true });
  });

  it("承認段階と完了承認は依頼後も変えられ、承認段階は次の回から使う", () => {
    const t = recurringSetup(hourly(), true);
    requestProject(t.ctx, t.id, t.dept.id, 1);
    t.approvePlan([1, 2]);
    setRecurringApprovals(t.ctx, t.id, { version: t.project().version, completionApproval: false, approvalSteps: [] });
    expect(t.project()).toMatchObject({ completionApproval: false, approvalSteps: [] });
    // いまの回の承認段階は変えない
    expect(t.project().run?.plan?.steps.every((x) => x.needsApproval)).toBe(true);
    t.finish();
    tickSchedules(t.ctx, Date.parse(t.project().nextRunAt ?? "") + 1000);
    expect(t.project().run?.plan?.steps.some((x) => x.needsApproval)).toBe(false);
  });
});

describe("専用フォルダ", () => {
  it("指定したプロジェクトでは各回がそのフォルダで作業し、参考資料のコピーは .aidc に置く", () => {
    const s = setup();
    const folder = mkdtempSync(join(tmpdir(), "aidc-own-"));
    writeFileSync(join(folder, "index.html"), "<h1>商品サイト</h1>");
    const dept = queries.org(s.db).departments[0];
    const id = createProject(s.ctx, {
      title: "サイト修正",
      body: "直す",
      goal: "表示",
      completionApproval: false,
      folder,
    });
    expect(queries.project(s.db, id)?.folder).toBe(realpathSync(folder));
    requestProject(s.ctx, id, dept?.id, 1);
    const runId = queries.project(s.db, id)?.run?.id ?? "";
    expect(workspaceDir(s.ctx, runId)).toBe(realpathSync(folder));
    // 作業フォルダの道具は専用フォルダの中のファイルを扱う
    const manager = { role: "manager" as const, employeeId: dept?.managerId ?? "", runId, agentRunId: "" };
    expect(callTool(s.ctx, manager, "count_text", { file: "index.html" }).text).toMatch(/字/);
    addDocument(s.ctx, { place: "company", path: writeTmp("図.png", Buffer.from([1, 2])) });
    const r = callTool(s.ctx, manager, "read_document", { title: "図.png" });
    expect(r.text).toContain(join(".aidc", "参考資料"));
    expect(existsSync(join(folder, ".aidc", "参考資料", "図.png_第1版.png"))).toBe(true);
  });

  it("部長には、作業場所と、その外に置けない理由（権限の不足ではない）を伝える", () => {
    const s = setup();
    const base = { body: "作る", goal: "動く", completionApproval: false };
    const folder = mkdtempSync(join(tmpdir(), "aidc-own-"));
    const prompt = (title: string, f?: string) => {
      const id = createProject(s.ctx, { ...base, title, ...(f ? { folder: f } : {}) });
      return projectBlock(s.db, id);
    };
    const none = prompt("指定なし");
    expect(none).toContain("作業場所：AIDC が用意した、この回の作業フォルダ");
    expect(none).toContain("書き込みの許可ではありません");
    const own = prompt("指定あり", folder);
    expect(own).toContain(`作業場所：CEOが選んだ専用フォルダ（${realpathSync(folder)}）`);
    expect(own).toContain("作業場所の外に置くよう頼まれたとき");
  });

  it("フォルダでない・データ領域・ホームフォルダは指定できず、スマホからは指定できない", () => {
    const s = setup();
    const base = { title: "x", body: "x", goal: "x", completionApproval: false };
    expect(() => createProject(s.ctx, { ...base, folder: "relative/dir" })).toThrow(/PCのフォルダを選んで/);
    expect(() => createProject(s.ctx, { ...base, folder: "/no/such/dir" })).toThrow(/見つかりません/);
    expect(() => createProject(s.ctx, { ...base, folder: s.ctx.dataDir })).toThrow(/データ領域/);
    expect(() => createProject(s.ctx, { ...base, folder: homedir() })).toThrow(/ホームフォルダ/);
    const folder = mkdtempSync(join(tmpdir(), "aidc-own-"));
    expect(() => createProject({ ...s.ctx, device: "スマホ" }, { ...base, folder })).toThrow(/PCで行います/);
  });
});

function writeTmp(name: string, data: Buffer) {
  const p = join(mkdtempSync(join(tmpdir(), "aidc-src-")), name);
  writeFileSync(p, data);
  return p;
}

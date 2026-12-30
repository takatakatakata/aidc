import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore, type Store } from "@aidc/store";
import { describe, expect, it } from "vitest";
import {
  cancelProject,
  createProject,
  decide,
  Engine,
  pauseProject,
  queries,
  requestProject,
  resumeProject,
} from "../src/index.ts";
import { type Turn, TurnConnector } from "./turns.ts";

// 中断・再開・中止、手詰まりの報告、必須項目の訂正（M3②）

const step = (title: string, assignee: string, approval = false) => ({
  title,
  detail: `${title}をする`,
  assignee,
  deliverable: `${title}.md`,
  check_method: "見て確かめる",
  approval,
});
const PLAN2 = {
  tool: "submit_plan",
  input: { summary: "2ステップで進めます。", steps: [step("調査", "@ren"), step("執筆", "@aoi")] },
};
const REQUEST1 = { tool: "request_work", input: { step: 1, instruction: "調べて 調査.md に" } };
const REPORT1 = [
  { write: "調査.md", content: "# 調査" },
  { tool: "submit_report", input: { summary: "まとめました", files: ["調査.md"] } },
];

function setup(turns: Record<string, Turn>, approvalStep?: number) {
  const store: Store = openStore(":memory:");
  const agent = new TurnConnector(turns);
  const engine = new Engine({
    seed: "sample",
    store,
    agent,
    dataDir: mkdtempSync(join(tmpdir(), "aidc-control-")),
    replayScenario: "t",
    manual: true,
    retryDelayMs: 0,
  });
  const db = store.db;
  const ctx = engine.ctx;
  const dept = queries.org(db).departments[0];
  if (!dept) throw new Error("部署がありません");
  const pid = createProject(ctx, { title: "手引き", body: "作る", goal: "1ページ", completionApproval: false });
  requestProject(ctx, pid, dept.id, 1);
  const project = () => {
    const p = queries.project(db, pid);
    if (!p) throw new Error("プロジェクトがありません");
    return p;
  };
  /** 計画書を出させて承認する */
  const approvePlan = async () => {
    await engine.step();
    const req = queries.requests(db).find((r) => r.kind === "plan_review" && r.status === "open");
    if (!req) throw new Error("計画の確認依頼がありません");
    const steps = project().run?.proposedPlan?.steps ?? project().run?.plan?.steps ?? [];
    const ids = approvalStep ? [steps[approvalStep - 1]?.id ?? ""] : [];
    decide(ctx, req.id, { decision: "approve", version: req.version, approvalStepIds: ids });
  };
  const state = (handle: string) => queries.org(db).employees.find((e) => e.handle === handle)?.state;
  return { store, agent, engine, db, ctx, dept, pid, project, approvePlan, state };
}

describe("中断・再開", () => {
  it("中断すると新しい作業を始めず、実行中の作業は結果を受け取ってから止める。再開で続きから進む", async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const t = setup({
      "misaki-01": { actions: [PLAN2] },
      "misaki-02": { actions: [REQUEST1] },
      "ren-01": { actions: REPORT1, gate },
      "misaki-03": { actions: [{ tool: "review_work", input: { step: 1, decision: "accept", comment: "良い" } }] },
    });
    await t.approvePlan();
    await t.engine.step();

    // メンバーの作業中に中断する
    const running = t.engine.step();
    await t.agent.hung;
    expect(() => pauseProject(t.ctx, t.pid, t.project().version - 1)).toThrow(/すでに対応済み|最新/);
    pauseProject(t.ctx, t.pid, t.project().version);
    expect(t.project()).toMatchObject({ paused: true });
    expect(() => pauseProject(t.ctx, t.pid, t.project().version)).toThrow(/すでに中断/);
    expect(t.state("ren")).toBe("作業中");
    expect(t.state("aoi")).toBe("中断中");

    // 実行中の作業の結果は受け取る
    release();
    await running;
    expect(t.project().run?.tasks[0]?.status).toBe("reported");
    expect(t.state("misaki")).toBe("中断中");
    // 部長への知らせは中断中は動かない
    expect(await t.engine.step()).toBe(false);

    resumeProject(t.ctx, t.pid, t.project().version);
    expect(t.project()).toMatchObject({ paused: false });
    await t.engine.step();
    expect(t.agent.results["misaki-03"]?.[0]).toMatch(/^OK/);
    const sys = queries
      .messages(t.db, t.dept.id)
      .filter((m) => m.kind === "system")
      .map((m) => m.body);
    expect(sys.some((b) => /中断しました/.test(b))).toBe(true);
    expect(sys.some((b) => /再開しました/.test(b))).toBe(true);
  });
});

describe("中止", () => {
  it("中止すると、実行中の作業を止めて取り消し、未対応の依頼を取り下げ、部長が中止時点の実績書を出す", async () => {
    const t = setup({
      "misaki-01": { actions: [PLAN2] },
      "misaki-02": { actions: [REQUEST1, { tool: "message_ceo", input: { body: "確認です", question: true } }] },
      "ren-01": { actions: [{ write: "調査.md", content: "# 途中" }], untilAbort: true },
      "misaki-03": {
        actions: [
          { tool: "request_work", input: { step: 2, instruction: "書いて" } },
          { tool: "report_cancellation", input: { record: "# 中止時点の実績書\n調査の途中で中止" } },
        ],
      },
    });
    await t.approvePlan();
    await t.engine.step();
    expect(queries.requests(t.db).filter((r) => r.status === "open")).toHaveLength(1);

    const running = t.engine.step();
    await t.agent.hung;
    cancelProject(t.ctx, t.pid, t.project().version, "方針が変わったため");
    await running;
    expect(t.project()).toMatchObject({ cancelling: true, status: "requested", endedAt: null });
    expect(t.project().run?.tasks[0]).toMatchObject({ status: "cancelled", state: "取消" });
    expect(queries.requests(t.db).filter((r) => r.status === "open")).toHaveLength(0);
    // 中止の受付のあとは、再開・中断・二重の中止はできない
    expect(() => pauseProject(t.ctx, t.pid, t.project().version)).toThrow(/中止を受け付けています/);
    expect(() => cancelProject(t.ctx, t.pid, t.project().version)).toThrow(/中止を受け付けています/);

    await t.engine.step();
    expect(t.agent.requests.at(-1)?.prompt).toMatch(/方針が変わったため/);
    expect(t.agent.results["misaki-03"]?.[0]).toMatch(/^NG .*report_cancellation/);
    expect(t.agent.results["misaki-03"]?.[1]).toMatch(/^OK .*中止しました/);
    const p = t.project();
    expect(p).toMatchObject({ status: "cancelled", phase: "cancelled", cancelling: false });
    // 全体進捗で終わった札を1日で外すために、終わった日時を返す（v0.133）
    expect(Date.parse(p.endedAt ?? "")).toBeGreaterThan(0);
    const record = p.run?.documents.find((d) => d.kind === "record");
    expect(record?.title).toMatch(/（中止）$/);
    expect(queries.messages(t.db, t.dept.id)).toHaveLength(0);
    expect(await t.engine.step()).toBe(false);
    // 部署は次のプロジェクトを受けられる
    const next = createProject(t.ctx, { title: "次", body: "x", goal: "x", completionApproval: false });
    expect(() => requestProject(t.ctx, next, t.dept.id, 1)).not.toThrow();
  });

  it("部長が実績書を出さずに終えたら、AIDCが記録から中止時点の実績書をまとめる", async () => {
    const t = setup({
      "misaki-01": { actions: [PLAN2] },
      "misaki-02": { actions: [], result: "中止を了解しました。調査は未着手です。" },
    });
    await t.engine.step();
    cancelProject(t.ctx, t.pid, t.project().version);
    await t.engine.step();
    const p = t.project();
    expect(p.status).toBe("cancelled");
    const doc = p.run?.documents.find((d) => d.kind === "record");
    const path = t.db.prepare("SELECT path FROM document_versions WHERE document_id = ?").get(doc?.id ?? "") as {
      path: string;
    };
    const body = readFileSync(path.path, "utf8");
    expect(body).toMatch(/AIDCが記録からまとめました/);
    expect(body).toMatch(/中止を了解しました/);
  });

  it("承認段階の確認で中止を選べる", async () => {
    const t = setup(
      {
        "misaki-01": { actions: [PLAN2] },
        "misaki-02": { actions: [REQUEST1] },
        "ren-01": { actions: REPORT1 },
        "misaki-03": {
          actions: [
            { tool: "review_work", input: { step: 1, decision: "accept", comment: "良い" } },
            { tool: "complete_step", input: { step: 1, summary: "調査を終えた" } },
          ],
        },
        "misaki-04": { actions: [{ tool: "report_cancellation", input: { record: "# 実績書（中止）" } }] },
      },
      1,
    );
    await t.approvePlan();
    await t.engine.step();
    await t.engine.step();
    await t.engine.step();
    const stage = queries.requests(t.db).find((r) => r.kind === "stage_approval" && r.status === "open");
    if (!stage) throw new Error("承認段階の確認依頼がありません");
    decide(t.ctx, stage.id, { decision: "cancel", comment: "ここで止めます", version: stage.version });
    expect(queries.requests(t.db, { id: stage.id })[0]?.status).toBe("withdrawn");
    await t.engine.step();
    expect(t.project().status).toBe("cancelled");
  });
});

describe("手詰まりの報告", () => {
  it("メンバーは理由・影響・選択肢を添えて部長に報告し、部長は判断して依頼し直せる", async () => {
    const t = setup({
      "misaki-01": { actions: [PLAN2] },
      "misaki-02": { actions: [REQUEST1] },
      "ren-01": {
        actions: [
          { tool: "report_blocker", input: { reason: "対象が分からない", impact: "調査が始められない" } },
          {
            tool: "report_blocker",
            input: {
              reason: "対象の範囲が書かれていない",
              impact: "調査の観点が決められない",
              options: ["社内向けに絞る", "CEOに確認する"],
            },
          },
        ],
      },
      "misaki-03": { actions: [{ tool: "request_work", input: { step: 1, instruction: "社内向けに絞って調べて" } }] },
    });
    await t.approvePlan();
    await t.engine.step();
    await t.engine.step();
    expect(t.agent.results["ren-01"]?.[0]).toMatch(/^NG report_blocker: 必須項目が足りません：options（選択肢）/);
    const task = t.project().run?.tasks[0];
    expect(task).toMatchObject({ status: "failed", state: "確認待ち", stateOwner: "部長" });
    expect(task?.blocker).toMatch(/1\. 社内向けに絞る\n2\. CEOに確認する/);

    await t.engine.step();
    expect(t.agent.requests.at(-1)?.prompt).toMatch(/手詰まりの報告/);
    expect(t.agent.results["misaki-03"]?.[0]).toMatch(/^OK .*2回目/);
  });
});

describe("必須項目の訂正", () => {
  it("メンバーの報告は回数まで訂正を求め、超えたら原文と不足項目を部長に渡す", async () => {
    const empty = { tool: "submit_report", input: { summary: " ", files: [] } };
    const t = setup({
      "misaki-01": { actions: [PLAN2] },
      "misaki-02": { actions: [REQUEST1] },
      "ren-01": { actions: [empty, empty, empty] },
    });
    t.store.setSetting("run.corrections", "2");
    await t.approvePlan();
    await t.engine.step();
    await t.engine.step();
    const out = t.agent.results["ren-01"] ?? [];
    expect(out[0]).toMatch(/^NG .*訂正の依頼 1\/2回目/);
    expect(out[1]).toMatch(/^NG .*訂正の依頼 2\/2回目/);
    expect(out[2]).toMatch(/^OK .*部長に渡しました/);
    const task = t.project().run?.tasks[0];
    expect(task).toMatchObject({ status: "reported", state: "確認待ち" });
    const ev = t.db.prepare("SELECT body FROM manager_events WHERE kind = 'correction_escalated'").get() as {
      body: string;
    };
    expect(ev.body).toMatch(/不足している項目：summary（報告の内容）/);
    expect(ev.body).toMatch(/原文（submit_report）/);
  });

  it("部長の計画書は、足りない項目をまとめて示し、超えたらCEOに渡す", async () => {
    const bad = {
      tool: "submit_plan",
      input: { summary: "計画", steps: [{ ...step("調査", "@ren"), check_method: "" }, { title: "執筆" }] },
    };
    const t = setup({ "misaki-01": { actions: [bad, bad] } });
    t.store.setSetting("run.corrections", "1");
    await t.engine.step();
    const out = t.agent.results["misaki-01"] ?? [];
    expect(out[0]).toMatch(/ステップ1の check_method.*ステップ2の detail.*ステップ2の assignee/);
    expect(out[1]).toMatch(/^OK .*CEOに渡しました/);
    const report = queries.requests(t.db).find((r) => r.kind === "report");
    expect(report?.title).toMatch(/必須項目が足りない提出/);
    expect(report?.body).toMatch(/原文（submit_plan）/);
    expect(t.project().phase).toBe("planning");
  });
});

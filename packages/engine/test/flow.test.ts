import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentConnector, AgentEvent, AgentRunRequest } from "@aidc/agent";
import { openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
import {
  createProject,
  decide,
  documentDetail,
  Engine,
  postCeoMessage,
  queries,
  requestProject,
} from "../src/index.ts";

/** 台本どおりに道具を呼ぶ試験用の接続先。社員ごとの回（@ID-01 など）に、呼ぶ道具を決めておく */
type Action = { tool: string; input: Record<string, unknown> } | { write: string; content: string };
class ScriptConnector implements AgentConnector {
  readonly mode = "replay" as const;
  readonly results: Record<string, string[]> = {};
  readonly requests: AgentRunRequest[] = [];
  constructor(private readonly script: Record<string, Action[]>) {}
  async status() {
    return { mode: this.mode, available: true, detail: "台本" };
  }
  async *run(req: AgentRunRequest): AsyncIterable<AgentEvent> {
    this.requests.push(req);
    const key = (req.replayKey ?? "").split("/")[1] ?? "";
    const actions = this.script[key];
    if (!actions) throw new Error(`台本がありません: ${key}`);
    yield { kind: "started", sessionId: req.sessionId ?? req.newSessionId };
    const out: string[] = [];
    for (const a of actions) {
      if ("write" in a) {
        writeFileSync(join(req.cwd, a.write), a.content);
        continue;
      }
      const res = await req.toolHandler?.(a.tool, a.input);
      out.push(`${res?.isError ? "NG" : "OK"} ${a.tool}: ${res?.text}`);
    }
    this.results[key] = out;
    yield { kind: "finished", ok: true, result: "対応しました", costUsd: 0.01 };
  }
}

const setup = (script: Record<string, Action[]>) => {
  const store = openStore(":memory:");
  const agent = new ScriptConnector(script);
  const engine = new Engine({
    seed: "sample",
    store,
    agent,
    dataDir: mkdtempSync(join(tmpdir(), "aidc-flow-")),
    replayScenario: "t",
    manual: true,
  });
  const db = store.db;
  const org = queries.org(db);
  const dept = org.departments[0];
  if (!dept) throw new Error("部署がありません");
  return { store, agent, engine, db, ctx: engine.ctx, dept, org };
};

const plan3 = {
  tool: "submit_plan",
  input: {
    summary: "調査・執筆・レビューの3ステップで進めます。",
    steps: [
      {
        title: "調査",
        detail: "良い議事録の要素を調べる",
        assignee: "@ren",
        deliverable: "research.md",
        check_method: "観点が5つ以上",
      },
      {
        title: "執筆",
        detail: "1ページにまとめる",
        assignee: "aoi",
        deliverable: "guide.md",
        check_method: "A4で1ページ",
      },
      {
        title: "レビュー",
        detail: "確認する",
        assignee: "yamato",
        deliverable: "review.md",
        check_method: "全観点に判定",
      },
    ],
  },
};

describe("一連の流れ（依頼から完了まで）", () => {
  it("計画書の承認、依頼、差し戻し、承認段階、完了承認までを AIDC の道具で進める", async () => {
    const { engine, db, ctx, dept, agent } = setup({
      "misaki-01": [
        { tool: "submit_plan", input: { ...plan3.input, steps: [{ ...plan3.input.steps[0], assignee: "@taro" }] } },
        plan3,
      ],
      "misaki-02": [
        { tool: "request_work", input: { step: 2, instruction: "先に執筆" } },
        { tool: "request_work", input: { step: 1, instruction: "良い議事録の要素を research.md にまとめて" } },
      ],
      "ren-01": [
        { write: "research.md", content: "# 調査\n- 決定事項\n" },
        { tool: "submit_report", input: { summary: "まとめました", files: ["research.md"] } },
      ],
      "misaki-03": [
        { tool: "review_work", input: { step: 1, decision: "accept", comment: "十分です" } },
        { tool: "complete_step", input: { step: 1, summary: "観点を整理" } },
        { tool: "request_work", input: { step: 2, instruction: "research.md をもとに guide.md を書いて" } },
      ],
      "aoi-01": [
        { write: "guide.md", content: "# 議事録の書き方（初稿）\n" },
        { tool: "submit_report", input: { summary: "初稿です", files: ["guide.md"] } },
      ],
      "misaki-04": [{ tool: "review_work", input: { step: 2, decision: "return", comment: "例を足してください" } }],
      "aoi-02": [
        { write: "guide.md", content: "# 議事録の書き方\n例：…\n" },
        { tool: "submit_report", input: { summary: "例を足しました", files: ["guide.md"] } },
      ],
      "misaki-05": [
        { tool: "review_work", input: { step: 2, decision: "accept", comment: "良いです" } },
        { tool: "complete_step", input: { step: 2, summary: "1ページにまとまった" } },
        { tool: "request_work", input: { step: 3, instruction: "レビューして" } },
      ],
      "misaki-06": [{ tool: "request_work", input: { step: 2, instruction: "日付の書き方を直して" } }],
      "aoi-03": [
        { write: "guide.md", content: "# 議事録の書き方\n日付：2026-12-07\n" },
        { tool: "submit_report", input: { summary: "日付を直しました", files: ["guide.md"] } },
      ],
      "misaki-07": [
        { tool: "review_work", input: { step: 2, decision: "accept", comment: "直りました" } },
        { tool: "complete_step", input: { step: 2, summary: "日付を修正", documents: ["ない.md"] } },
        { tool: "complete_step", input: { step: 2, summary: "日付を修正", documents: ["guide.md"] } },
      ],
      "misaki-08": [
        { tool: "mark_for_ceo", input: { documents: ["research.md"] } },
        { tool: "request_work", input: { step: 3, instruction: "guide.md をレビューして review.md に" } },
      ],
      "yamato-01": [
        { write: "review.md", content: "合格\n" },
        { tool: "submit_report", input: { summary: "合格です", files: ["review.md"] } },
      ],
      "misaki-09": [
        { tool: "review_work", input: { step: 3, decision: "accept", comment: "確認しました" } },
        { tool: "complete_step", input: { step: 3, summary: "合格" } },
        { tool: "save_document", input: { title: "良い議事録の書き方", kind: "deliverable", file: "guide.md" } },
        { tool: "save_document", input: { title: "外", kind: "working", file: "../../x" } },
        {
          tool: "report_completion",
          input: { summary: "完成", assessment: "1ページ：満たす", record: "# 実績書\n差し戻し1回" },
        },
      ],
    });

    const pid = createProject(ctx, {
      title: "議事録の書き方",
      body: "新人向けに1ページ",
      goal: "1ページ",
      completionApproval: true,
    });
    requestProject(ctx, pid, dept.id, 1);
    expect(queries.project(db, pid)).toMatchObject({ status: "requested", phase: "planning" });
    // 進行中の部署には別のプロジェクトを依頼できない
    const other = createProject(ctx, { title: "別", body: "x", goal: "x", completionApproval: false });
    expect(() => requestProject(ctx, other, dept.id, 1)).toThrow(/進行中/);

    // 部長が計画書を出す（部署にいない社員は断られ、出し直す）
    await engine.step();
    expect(agent.results["misaki-01"]?.[0]).toMatch(/^NG .*@taro はこの部署のメンバーではありません/);
    expect(queries.project(db, pid)?.phase).toBe("plan_review");
    const planReq = queries.requests(db).find((r) => r.kind === "plan_review");
    if (!planReq) throw new Error("計画の確認依頼がありません");

    // 古い版での操作は断られる
    expect(() => decide(ctx, planReq.id, { decision: "approve", version: 0 })).toThrow(/すでに対応済み/);
    const steps = queries.project(db, pid)?.run?.plan?.steps ?? [];
    decide({ ...ctx, device: "PC" }, planReq.id, {
      decision: "approve",
      version: planReq.version,
      approvalStepIds: [steps[1]?.id ?? ""],
    });
    expect(queries.requests(db, { id: planReq.id })[0]?.decidedDevice).toBe("PC");
    // 同じ依頼への2回目の操作（スマホから同時に押した場合など）は、どこで対応済みかを示して断られる
    expect(() =>
      decide({ ...ctx, device: "スマホ（iPhone）" }, planReq.id, { decision: "approve", version: planReq.version }),
    ).toThrow("すでに対応済みです（PCで承認済み）");
    expect(queries.project(db, pid)?.phase).toBe("running");

    // 部長がステップ1を依頼（ステップ2を先に依頼しようとすると断られる）
    await engine.step();
    expect(agent.results["misaki-02"]?.[0]).toMatch(/^NG .*ステップ1「調査」が終わっていない/);
    expect(agent.results["misaki-02"]?.[1]).toMatch(/^OK/);

    await engine.step(); // ren が調査して報告
    await engine.step(); // 部長が受理してステップ2を依頼
    expect(agent.results["misaki-03"]?.every((x) => x.startsWith("OK"))).toBe(true);
    await engine.step(); // aoi が初稿
    await engine.step(); // 部長が差し戻し
    await engine.step(); // aoi がやり直し（同じ会話を続ける）
    expect(agent.requests.at(-1)?.sessionId).toBeTruthy();
    expect(agent.requests.at(-1)?.prompt).toMatch(/差し戻し/);
    await engine.step(); // 部長が受理し、ステップ2は承認段階なので止まる
    expect(agent.results["misaki-05"]?.[2]).toMatch(/^NG .*CEOの承認待ち/);
    expect(queries.project(db, pid)?.phase).toBe("awaiting_approval");
    expect(await engine.step()).toBe(false); // CEOの承認まで何も動かない

    // CEO が承認段階で差し戻す → 部長がやり直しを依頼
    const stage = queries.requests(db).find((r) => r.kind === "stage_approval" && r.status === "open");
    if (!stage) throw new Error("承認段階の依頼がありません");
    expect(() => decide(ctx, stage.id, { decision: "return", version: stage.version })).toThrow(/理由/);
    decide(ctx, stage.id, { decision: "return", comment: "日付の書き方をそろえて", version: stage.version });
    await engine.step(); // 部長がやり直しを依頼
    await engine.step(); // aoi が直す
    await engine.step(); // 部長が受理して出し直す
    const stage2 = queries.requests(db).find((r) => r.kind === "stage_approval" && r.status === "open");
    if (!stage2) throw new Error("承認段階の依頼がありません");
    // 部長が依頼に添えた資料はCEO向けになり、依頼のカードの先頭に出る。回にない資料は断られる（要件 Q129 (3)）
    expect(agent.results["misaki-07"]?.[1]).toMatch(/^NG .*ない\.md/);
    expect(stage2.documents[0]).toMatchObject({ title: "執筆（guide.md）", forCeo: true, path: "guide.md" });
    expect(stage2.documents.filter((d) => d.title === "執筆（guide.md）")).toHaveLength(1);
    decide(ctx, stage2.id, { decision: "approve", version: stage2.version });
    await engine.step(); // 部長がステップ3を依頼
    expect(agent.results["misaki-08"]?.[0]).toMatch(/^OK .*CEO向けの印を付けました/);
    // 報告のメッセージに添えた資料は、印の付いた物がわかる（CEO向けだけを出し、ほかを畳む）
    const reportDocs = queries
      .messages(db, dept.id)
      .filter((m) => m.kind === "report")
      .flatMap((m) => m.attachments);
    expect(reportDocs.find((d) => d.title === "調査（research.md）")?.forCeo).toBe(true);
    await engine.step(); // yamato がレビュー
    await engine.step(); // 部長が受理、資料を保存、完了を報告
    const done = agent.results["misaki-09"] ?? [];
    expect(done[3]).toMatch(/^NG .*(外|ありません)/); // 作業フォルダの外は保存できない
    expect(done[4]).toMatch(/^OK .*完了の承認をCEOに依頼/);
    expect(queries.project(db, pid)?.phase).toBe("completion_review");

    const detail = queries.project(db, pid);
    const step2 = detail?.run?.plan?.steps[1];
    expect(step2?.returnCount).toBe(2); // 部長の差し戻し1回 + CEOの差し戻し1回
    // 提出した成果物は提出のたびに資料室の版になる（調査・執筆・レビューの提出と、部長が保存した成果物）
    expect(detail?.run?.documents.map((d) => d.kind).sort()).toEqual([
      "deliverable",
      "deliverable",
      "deliverable",
      "deliverable",
      "record",
    ]);
    // 執筆の成果は3回提出され、版ごとに確認の結果が残る。作業フォルダの最新とは別に、前の版の中身も読める
    const guide = detail?.run?.documents.find((d) => d.title === "執筆（guide.md）");
    expect(guide?.version).toBe(3);
    const gd = documentDetail(db, guide?.id ?? "", 1);
    expect(gd?.body).toBe("# 議事録の書き方（初稿）\n");
    expect(gd?.submissions.map((x) => `${x.version}:${x.result}`)).toEqual(["3:accepted", "2:accepted", "1:returned"]);
    expect(gd?.submissions.at(-1)?.comment).toBe("例を足してください");
    // 報告のメッセージから、そのとき提出した版を開ける
    const reports = queries.messages(db, dept.id).filter((m) => m.kind === "report" && m.attachments.length);
    expect(reports.map((m) => m.attachments.map((a) => `${a.title}:${a.version}`).join())).toEqual([
      "調査（research.md）:1",
      "執筆（guide.md）:1",
      "執筆（guide.md）:2",
      "執筆（guide.md）:3",
      "レビュー（review.md）:1",
    ]);

    // 部屋に依頼・報告・差し戻しが残っている
    const kinds = queries.messages(db, dept.id).map((m) => m.kind);
    expect(kinds).toEqual(expect.arrayContaining(["request", "report", "review", "ceo_request", "decision"]));

    // CEO が完了を承認 → 完了し、部屋が整理される（業務履歴は残る）。部長の労いの投稿だけが残る
    const fin = queries.requests(db).find((r) => r.kind === "completion_approval" && r.status === "open");
    if (!fin) throw new Error("完了承認の依頼がありません");
    decide(ctx, fin.id, { decision: "approve", version: fin.version });
    expect(queries.project(db, pid)).toMatchObject({ status: "completed", phase: "completed" });
    expect(queries.messages(db, dept.id).map((m) => [m.senderId, m.tag])).toEqual([[dept.managerId, "celebrate"]]);
    const history = db.prepare("SELECT count(*) AS n FROM history").get() as { n: number };
    expect(history.n).toBeGreaterThan(10);
    // 部署は次のプロジェクトを受けられる
    requestProject(ctx, other, dept.id, 1);
    expect(queries.project(db, other)?.status).toBe("requested");
  });

  it("CEO の投稿は部長への出来事になる", async () => {
    const { engine, db, ctx, dept } = setup({ "misaki-01": [plan3], "misaki-02": [] });
    const pid = createProject(ctx, { title: "x", body: "x", goal: "x", completionApproval: false });
    requestProject(ctx, pid, dept.id, 1);
    await engine.step();
    postCeoMessage(ctx, dept.id, "レビューの観点に読みやすさも入れて");
    expect(await engine.step()).toBe(true);
    expect(queries.messages(db, dept.id).some((m) => m.body.includes("読みやすさ"))).toBe(true);
  });

  it("メンバーが報告の道具を使わずに終えたら、最後の返答を報告として扱う", async () => {
    const { engine, db, ctx, dept } = setup({
      "misaki-01": [plan3],
      "misaki-02": [{ tool: "request_work", input: { step: 1, instruction: "調べて" } }],
      "ren-01": [],
    });
    const pid = createProject(ctx, { title: "x", body: "x", goal: "x", completionApproval: false });
    requestProject(ctx, pid, dept.id, 1);
    await engine.step();
    const req = queries.requests(db).find((r) => r.kind === "plan_review");
    if (!req) throw new Error("no request");
    decide(ctx, req.id, { decision: "approve", version: req.version });
    await engine.step();
    await engine.step();
    const task = queries.project(db, pid)?.run?.tasks[0];
    expect(task).toMatchObject({ status: "reported", report: "対応しました" });
  });

  it("実行中に計画を変える：完了したステップを引き継ぎ、CEOの確認を経て新しい計画書で進める", async () => {
    const [research, writing, review] = plan3.input.steps as unknown as [
      Record<string, unknown>,
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    const changed = (steps: Record<string, unknown>[]) => ({
      tool: "submit_plan",
      input: { summary: "レビューの指摘を直すステップを足します", steps },
    });
    const { engine, db, ctx, dept, agent } = setup({
      "misaki-01": [plan3],
      "misaki-02": [
        { tool: "request_work", input: { step: 1, instruction: "調べて" } },
        // 依頼中の作業があるうちは計画を変えられない
        changed([{ ...research, carry_over: 1 }, writing]),
      ],
      "ren-01": [{ tool: "submit_report", input: { summary: "調べました", files: [] } }],
      "misaki-03": [
        { tool: "review_work", input: { step: 1, decision: "accept", comment: "良い" } },
        { tool: "complete_step", input: { step: 1, summary: "調査済み" } },
        // まだ終わっていないステップは引き継げない
        changed([{ ...research, carry_over: 1 }, { ...writing, carry_over: 2 }, review]),
        // 引き継ぐステップは前に並べる
        changed([writing, { ...research, carry_over: 1 }]),
        changed([{ ...research, carry_over: 1 }, { ...writing, title: "執筆（例を多めに）" }, review]),
      ],
      // 部長は承認を勧めるステップに ceo_approval を付ける。引き継いだステップには付かない（要件 Q060、v0.128）
      "misaki-04": [
        changed([
          { ...research, carry_over: 1, ceo_approval: true },
          writing,
          { ...review, ceo_approval: true },
          { ...review, title: "再レビュー" },
        ]),
      ],
      "misaki-05": [{ tool: "request_work", input: { step: 2, instruction: "書いて" } }],
    });
    const pid = createProject(ctx, { title: "x", body: "x", goal: "x", completionApproval: true });
    requestProject(ctx, pid, dept.id, 1);
    await engine.step();
    const first = queries.requests(db).find((r) => r.kind === "plan_review");
    if (!first) throw new Error("no request");
    decide(ctx, first.id, { decision: "approve", version: first.version });
    await engine.step(); // ステップ1を依頼。変更は断られる
    expect(agent.results["misaki-02"]?.[1]).toMatch(/^NG .*依頼中の作業があります/);
    await engine.step(); // ren が報告
    await engine.step(); // 受理して計画を変更
    const r3 = agent.results["misaki-03"] ?? [];
    expect(r3[2]).toMatch(/^NG .*ステップ2はまだ終わっていません/);
    expect(r3[3]).toMatch(/^NG .*前に並べて/);
    expect(r3[4]).toMatch(/^OK .*1ステップは完了済みとして引き継ぎ/);
    expect(queries.project(db, pid)?.phase).toBe("plan_review");

    // 確認中も、いまの計画書（第1版）は残る。変更は別に見える
    let run = queries.project(db, pid)?.run;
    expect(run?.plan?.revision).toBe(1);
    expect(run?.proposedPlan?.revision).toBe(2);
    expect(run?.proposedPlan?.steps[0]?.status).toBe("done");

    // CEOが変更を差し戻すと、いまの計画書のまま実行中に戻る
    const change = queries.requests(db).find((r) => r.kind === "plan_review" && r.status === "open");
    if (!change) throw new Error("no change request");
    expect(change.title).toMatch(/^計画の変更の確認/);
    decide(ctx, change.id, { decision: "return", comment: "再レビューも入れて", version: change.version });
    run = queries.project(db, pid)?.run;
    expect(run?.phase).toBe("running");
    expect(run?.plan?.revision).toBe(1);
    expect(run?.proposedPlan).toBeNull();
    expect(run?.planRevisions).toBe(1);

    // 出し直した変更を承認すると、新しい計画書（ステップ1は完了済み）で進む
    await engine.step();
    const change2 = queries.requests(db).find((r) => r.kind === "plan_review" && r.status === "open");
    if (!change2) throw new Error("no change request");
    const steps = queries.project(db, pid)?.run?.proposedPlan?.steps ?? [];
    expect(steps.map((s) => s.approvalHint)).toEqual([false, false, true, false]);
    expect(steps.some((s) => s.needsApproval)).toBe(false);
    decide(ctx, change2.id, { decision: "approve", version: change2.version, approvalStepIds: [steps[1]?.id ?? ""] });
    run = queries.project(db, pid)?.run;
    expect(run?.plan).toMatchObject({ revision: 3, status: "approved" });
    expect(run?.plan?.steps.map((s) => s.status)).toEqual(["done", "pending", "pending", "pending"]);
    await engine.step();
    expect(agent.results["misaki-05"]?.[0]).toMatch(/^OK/);
    expect(queries.project(db, pid)?.run?.plan?.steps[1]?.status).toBe("in_progress");
  });

  it("初期データ：部署1つ、部長1人、メンバー3人、役割と共通スキル", () => {
    const { org, db } = setup({});
    expect(org.company).toMatchObject({ name: "AIDC" });
    expect(org.departments).toHaveLength(1);
    expect(org.departments[0]?.memberIds).toHaveLength(3);
    const skills = db.prepare("SELECT count(*) AS n FROM role_skills").get() as { n: number };
    expect(skills.n).toBeGreaterThanOrEqual(8);
  });
});

describe("見出しの繰り返し", () => {
  it("AIが文の頭に見出しと同じ文を書いても、投稿では見出しが1回だけになる", async () => {
    const { engine, db, ctx, dept } = setup({
      "misaki-01": [plan3],
      "misaki-02": [
        {
          tool: "request_work",
          input: {
            step: 1,
            instruction:
              "@ren ステップ1「調査」をお願いします。\n@ren ステップ1「調査」をお願いします。\n\n【目的】観点を集める",
          },
        },
      ],
      "ren-01": [
        {
          tool: "submit_report",
          input: {
            summary: "@misaki ステップ1「調査」の報告です。\nステップ1「調査」の結果です。観点は5つです",
            files: [],
          },
        },
      ],
      "misaki-03": [
        { tool: "review_work", input: { step: 1, decision: "return", comment: "差し戻します。例を足して" } },
      ],
      "ren-02": [{ tool: "submit_report", input: { summary: "例を足しました", files: [] } }],
      "misaki-04": [{ tool: "review_work", input: { step: 1, decision: "accept", comment: "受理します。十分です" } }],
    });
    const pid = createProject(ctx, { title: "x", body: "x", goal: "x", completionApproval: false });
    requestProject(ctx, pid, dept.id, 1);
    await engine.step();
    const req = queries.requests(db).find((r) => r.kind === "plan_review");
    if (!req) throw new Error("no request");
    decide(ctx, req.id, { decision: "approve", version: req.version });
    for (let i = 0; i < 5; i++) await engine.step();
    const bodies = (kind: string) =>
      (db.prepare("SELECT body FROM messages WHERE kind = ? ORDER BY created_at").all(kind) as { body: string }[]).map(
        (m) => m.body.replace(/^<@[\w-]+> /, ""),
      );
    expect(bodies("request").slice(1)).toEqual(["ステップ1「調査」をお願いします。\n【目的】観点を集める"]);
    expect(bodies("report")).toEqual([
      "ステップ1「調査」の報告です。\n観点は5つです",
      "ステップ1「調査」の報告です。\n例を足しました",
    ]);
    expect(bodies("review")).toEqual([
      "ステップ1を差し戻します。例を足して",
      "ステップ1の成果を受理しました。十分です",
    ]);
    const task = db.prepare("SELECT instruction FROM tasks WHERE attempt = 1").get() as { instruction: string };
    expect(task.instruction).toBe("【目的】観点を集める");
  });
});

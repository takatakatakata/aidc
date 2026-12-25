import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentConnector, AgentRunRequest } from "@aidc/agent";
import { ReplayConnector } from "@aidc/agent";
import { openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
import {
  createProject,
  decide,
  Engine,
  historyDetail,
  postToAdvisor,
  queries,
  requestProject,
  threads,
  updateSettings,
  usageOf,
} from "../src/index.ts";
import { opOf, workflowMeta } from "../src/op-confirm.ts";
import { type Turn, TurnConnector } from "./turns.ts";

// UltraCode（Q127）：権限のある部長・メンバーの起動に Workflow を渡す、ワークフローの間は読むのをやめない、
// サブエージェントのトークン数と起動の記録を残す、指示文の段落を権限のあるときだけ出す。

const PLAN = {
  tool: "submit_plan",
  input: {
    summary: "調査して報告します。",
    steps: [{ title: "調査", detail: "調べる", assignee: "@ren", deliverable: "research.md", check_method: "5観点" }],
  },
};
const WORK = { tool: "request_work", input: { step: 1, instruction: "調べて research.md に" } };
const REPORT = { write: "research.md", content: "# 調査\n" };
const SUBMIT = { tool: "submit_report", input: { summary: "まとめました", files: ["research.md"] } };

const SCRIPT = `export const meta = {
  name: "survey",
  description: "観点ごとに並列で調べる",
  phases: [{ title: "調べる", detail: "3つの agent" }, { title: "確かめる" }],
}
phase("調べる")
return await parallel([() => agent("a"), () => agent("b")])`;

const setApp = (db: ReturnType<typeof openStore>["db"], caps: string) =>
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('access.capabilities', ?)").run(caps);
const setCaps = (db: ReturnType<typeof openStore>["db"], handle: string, caps: string[]) =>
  db.prepare("UPDATE employees SET capabilities = ? WHERE handle = ?").run(JSON.stringify(caps), handle);

function setup(agent: AgentConnector, opts: { app?: string } = {}) {
  const store = openStore(":memory:");
  const engine = new Engine({
    seed: "sample",
    store,
    agent,
    dataDir: mkdtempSync(join(tmpdir(), "aidc-ultra-")),
    replayScenario: "t",
    manual: true,
    retryDelayMs: 0,
  });
  const db = store.db;
  setApp(db, opts.app ?? "web,command,browser,ultracode");
  const dept = queries.org(db).departments[0];
  if (!dept) throw new Error("部署がありません");
  return { store, db, engine, dept };
}

/** 部長の計画 → CEO の承認 → 部長の依頼 → メンバーの作業 まで進める */
async function toMember(t: ReturnType<typeof setup>) {
  const pid = createProject(t.engine.ctx, { title: "調査", body: "調べる", goal: "5観点", completionApproval: false });
  requestProject(t.engine.ctx, pid, t.dept.id, 1);
  await t.engine.step();
  const req = queries.requests(t.db).find((r) => r.kind === "plan_review");
  if (!req) throw new Error("計画の確認がありません");
  decide(t.engine.ctx, req.id, { decision: "approve", version: req.version, approvalStepIds: [] });
  await t.engine.step();
  await t.engine.step();
  return pid;
}

const MEMBER_TURNS = (ren: Turn): Record<string, Turn> => ({
  "misaki-01": { actions: [PLAN] },
  "misaki-02": { actions: [WORK] },
  "ren-01": ren,
  "misaki-03": { result: "確かめました" },
});

describe("UltraCode の起動（Q127）", () => {
  it("権限のある部長とメンバーには Workflow を渡し、規模は設定の値を使う", async () => {
    const agent = new TurnConnector(MEMBER_TURNS({ actions: [REPORT, SUBMIT] }));
    const t = setup(agent);
    setCaps(t.db, "misaki", ["ultracode"]);
    setCaps(t.db, "ren", ["web", "ultracode"]);
    await toMember(t);
    const [manager, , member] = agent.requests;
    expect(manager?.workflow).toEqual({ sizeGuideline: "small", maxConcurrentAgents: 4 });
    expect(member?.workflow).toEqual({ sizeGuideline: "small", maxConcurrentAgents: 4 });
    // 権限の一覧にも、確認なしで許す道具の一覧にも Workflow は engine では足さない（buildArgs が足す）
    expect(member?.tools).not.toContain("Workflow");

    updateSettings(t.engine.ctx, { values: { "run.workflowSize": "large" }, version: 0 });
    await t.engine.step();
    expect(agent.requests.at(-1)?.workflow).toEqual({ sizeGuideline: "large", maxConcurrentAgents: 16 });
  });

  it("権限のない社員と、アプリ全体で止めているときは渡さない", async () => {
    const agent = new TurnConnector(MEMBER_TURNS({ actions: [REPORT, SUBMIT] }));
    const t = setup(agent);
    setCaps(t.db, "misaki", []);
    setCaps(t.db, "ren", ["web"]);
    await toMember(t);
    expect(agent.requests.map((r) => r.workflow)).toEqual([undefined, undefined, undefined]);

    const off = new TurnConnector(MEMBER_TURNS({ actions: [REPORT, SUBMIT] }));
    const o = setup(off, { app: "web,command,browser" });
    setCaps(o.db, "misaki", ["ultracode"]);
    setCaps(o.db, "ren", ["ultracode"]);
    await toMember(o);
    expect(off.requests.map((r) => r.workflow)).toEqual([undefined, undefined, undefined]);
    expect(off.requests[2]?.prompt).not.toMatch(/【UltraCode/);
  });

  it("相談役には渡さない", async () => {
    const agent = new TurnConnector({ "advisor-01": { result: "答えました" } });
    const t = setup(agent);
    t.db.prepare("UPDATE employees SET capabilities = '[\"ultracode\"]' WHERE position = 'advisor'").run();
    const th = threads(t.db)[0];
    if (!th) throw new Error("スレッドがありません");
    postToAdvisor(t.engine.ctx, th.id, "組織を教えて");
    await t.engine.step();
    expect(agent.requests[0]?.workflow).toBeUndefined();
  });
});

describe("UltraCode の指示文（Q127）", () => {
  it("権限があるときだけ、部長とメンバーそれぞれの段落を出す", async () => {
    const agent = new TurnConnector(MEMBER_TURNS({ actions: [REPORT, SUBMIT] }));
    const t = setup(agent);
    setCaps(t.db, "misaki", ["ultracode"]);
    setCaps(t.db, "ren", ["ultracode"]);
    await toMember(t);
    const [manager, , member] = agent.requests;
    expect(manager?.prompt).toMatch(/【UltraCode（Workflow の道具）】/);
    expect(manager?.prompt).toMatch(/request_work でメンバーに依頼/);
    expect(manager?.prompt).toMatch(/isolation: 'worktree' は使いません/);
    expect(member?.prompt).toMatch(/【UltraCode（Workflow の道具）】/);
    expect(member?.prompt).toMatch(/完了の前に報告しないでください/);
    expect(member?.prompt).toMatch(/重ならないファイル/);
    expect(member?.prompt).not.toMatch(/request_work でメンバーに依頼/);

    const none = new TurnConnector(MEMBER_TURNS({ actions: [REPORT, SUBMIT] }));
    const n = setup(none);
    setCaps(n.db, "misaki", []);
    setCaps(n.db, "ren", ["web"]);
    await toMember(n);
    for (const r of none.requests) expect(r.prompt).not.toMatch(/【UltraCode/);
  });
});

describe("ワークフローの監視と記録（Q127）", () => {
  it("報告済みでも、裏のワークフローが動いている間は最初の result で切り上げず、最後の result を使う", async () => {
    const agent = new TurnConnector(
      MEMBER_TURNS({
        actions: [REPORT, SUBMIT],
        workflow: { script: SCRIPT, tokens: 12345 },
        result: "結果を確かめて報告しました",
        costUsd: 0.5,
        // 最後の result のあとも終わらない（切り上げなければ止まったままになる）
        linger: true,
      }),
    );
    const t = setup(agent);
    setCaps(t.db, "ren", ["ultracode"]);
    const pid = await toMember(t);
    const row = t.db
      .prepare(
        "SELECT a.id, a.status, a.result, a.cost_usd, a.subagent_tokens FROM agent_runs a JOIN employees e ON e.id = a.employee_id WHERE e.handle = 'ren'",
      )
      .get() as { id: string; status: string; result: string; cost_usd: number; subagent_tokens: number };
    expect(row).toMatchObject({
      status: "completed",
      result: "結果を確かめて報告しました",
      cost_usd: 0.5,
      subagent_tokens: 12345,
    });
    expect(agent.ended.has("ren-01")).toBe(true);

    // 起動したワークフローは、操作の記録に名前・説明・段階で残る
    const h = t.db.prepare("SELECT id, summary, data FROM history WHERE kind = 'op:workflow'").all() as {
      id: number;
      summary: string;
      data: string;
    }[];
    expect(h).toHaveLength(1);
    expect(h[0]?.summary).toBe("ワークフロー：survey（観点ごとに並列で調べる） 段階：調べる・確かめる");
    expect(JSON.parse(h[0]?.data ?? "{}")).toMatchObject({ name: "survey", phases: ["調べる", "確かめる"] });

    // 利用量と実行記録にサブエージェントのトークン数を返す
    expect(queries.project(t.db, pid)?.run?.usage.subagentTokens).toBe(12345);
    const today = usageOf(t.db, undefined).today;
    expect(today.find((u) => u.departmentId === t.dept.id)?.subagentTokens).toBe(12345);
    const runHistory = t.db
      .prepare("SELECT id FROM history WHERE kind = 'agent_run' AND data LIKE ?")
      .get(`%${row.id}%`) as { id: number };
    expect(historyDetail(t.db, runHistory.id)?.run?.subagentTokens).toBe(12345);
  });

  it("保存したファイル（scriptPath）での起動も、操作の記録から漏らさない", async () => {
    const agent = new TurnConnector(
      MEMBER_TURNS({
        actions: [REPORT, SUBMIT],
        workflow: { script: "", input: { scriptPath: "/s/wf.js", resumeFromRunId: "wf_1" }, tokens: 1 },
      }),
    );
    const t = setup(agent);
    setCaps(t.db, "ren", ["ultracode"]);
    await toMember(t);
    const h = t.db.prepare("SELECT summary FROM history WHERE kind = 'op:workflow'").all() as { summary: string }[];
    expect(h).toHaveLength(1);
    expect(h[0]?.summary).toMatch(/^ワークフロー：.*\/s\/wf\.js/);
  });

  it("ワークフローを使わない実行は、サブエージェントのトークン数を記録しない", async () => {
    const agent = new TurnConnector(MEMBER_TURNS({ actions: [REPORT, SUBMIT] }));
    const t = setup(agent);
    const pid = await toMember(t);
    const rows = t.db.prepare("SELECT subagent_tokens FROM agent_runs").all() as { subagent_tokens: null }[];
    expect(rows.every((r) => r.subagent_tokens === null)).toBe(true);
    expect(queries.project(t.db, pid)?.run?.usage.subagentTokens).toBeUndefined();
  });

  it("完了の知らせが来ないまま終わったら、成功の result でも中断として扱う", async () => {
    const agent = new TurnConnector(MEMBER_TURNS({ actions: [REPORT], workflow: { script: SCRIPT, done: false } }));
    const t = setup(agent);
    setCaps(t.db, "ren", ["ultracode"]);
    await toMember(t);
    const row = t.db
      .prepare(
        "SELECT a.status, a.error, a.subagent_tokens FROM agent_runs a JOIN employees e ON e.id = a.employee_id WHERE e.handle = 'ren'",
      )
      .get();
    expect(row).toEqual({
      status: "failed",
      error: "ワークフローが完了する前に実行が終わりました",
      subagent_tokens: null,
    });
  });

  it("記録した応答（fixtures/ultracode-workflow.jsonl）を再生し、2回の result の最後を使う", async () => {
    const replay = new ReplayConnector(fileURLToPath(new URL("../../agent/fixtures", import.meta.url)));
    const turns = new TurnConnector(MEMBER_TURNS({}));
    // メンバーの回だけ記録した応答を再生する（部長の回は台本）
    const agent: AgentConnector = {
      mode: "replay",
      status: () => turns.status(),
      run: (req: AgentRunRequest) =>
        req.replayKey?.endsWith("/ren-01") ? replay.run({ ...req, replayKey: "ultracode-workflow" }) : turns.run(req),
    };
    const t = setup(agent);
    setCaps(t.db, "ren", ["ultracode"]);
    await toMember(t);
    const row = t.db
      .prepare(
        "SELECT a.status, a.result, a.subagent_tokens FROM agent_runs a JOIN employees e ON e.id = a.employee_id WHERE e.handle = 'ren'",
      )
      .get() as { status: string; result: string; subagent_tokens: number };
    expect(row.status).toBe("completed");
    expect(row.result).toMatch(/^2人の agent がそれぞれ/);
    expect(row.subagent_tokens).toBeGreaterThan(0);
    const h = t.db.prepare("SELECT summary FROM history WHERE kind = 'op:workflow'").get() as { summary: string };
    expect(h.summary).toBe("ワークフロー：notes（2人の agent が area にメモを書く） 段階：書く");
  });
});

describe("ワークフローの meta と確認の印（Q127）", () => {
  it("meta の名前・説明・段階を抜き出す。なければ空", () => {
    expect(workflowMeta(SCRIPT)).toEqual({
      name: "survey",
      description: "観点ごとに並列で調べる",
      phases: ["調べる", "確かめる"],
    });
    expect(workflowMeta("export const meta = { name: 'a', phases: ['x', \"y\"] }")).toEqual({
      name: "a",
      description: "",
      phases: ["x", "y"],
    });
    expect(workflowMeta("return 1")).toEqual({ name: "", description: "", phases: [] });
  });

  it("確認の印はスクリプトの全文ではなく meta の名前で作る", () => {
    const a = opOf("Workflow", { script: SCRIPT });
    const b = opOf("Workflow", { script: SCRIPT.replace('agent("a")', 'agent("c")') });
    expect(a.key).toBe(b.key);
    expect(a).toMatchObject({ label: "ワークフローを起動する", detail: "survey：観点ごとに並列で調べる" });
    expect(opOf("Workflow", { script: "return 1" }).key).not.toBe(opOf("Workflow", { script: "return 2" }).key);
    // スクリプトを渡さない起動（保存したファイル・名前）は、その指定で印を分ける
    expect(opOf("Workflow", { scriptPath: "/a.js" }).key).not.toBe(opOf("Workflow", { scriptPath: "/b.js" }).key);
    expect(opOf("Workflow", { name: "x" }).detail).toBe('{"name":"x"}');
  });
});

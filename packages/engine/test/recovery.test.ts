import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentConnector, AgentEvent, AgentRunRequest, FinishReason } from "@aidc/agent";
import { openStore, type Store } from "@aidc/store";
import { describe, expect, it } from "vitest";
import { createProject, decide, Engine, postCeoMessage, queries, requestProject } from "../src/index.ts";

// 停止と復旧（T3）。AIDCが実行の途中で止まった場合、一時的な失敗、ログインしていない場合を、台本の接続先で確かめる。

type Action = { tool: string; input: Record<string, unknown> } | { write: string; content: string };
type Turn = {
  actions?: Action[];
  /** 道具を呼んだあと、終わらずに止まる（AIDCが強制終了した場面） */
  hang?: boolean;
  fail?: FinishReason;
};

class TurnConnector implements AgentConnector {
  readonly mode = "replay" as const;
  readonly requests: AgentRunRequest[] = [];
  readonly results: Record<string, string[]> = {};
  readonly stopped: number[] = [];
  /** 止まった実行が道具を呼び終えたら解決する */
  hung?: Promise<void>;
  private onHung?: () => void;
  constructor(private readonly turns: Record<string, Turn>) {
    this.hung = new Promise((r) => {
      this.onHung = r;
    });
  }
  async status() {
    return { mode: this.mode, available: true, detail: "台本" };
  }
  stopLeftover(pid: number) {
    this.stopped.push(pid);
    return true;
  }
  async *run(req: AgentRunRequest): AsyncIterable<AgentEvent> {
    this.requests.push(req);
    const key = (req.replayKey ?? "").split("/")[1] ?? "";
    const turn = this.turns[key];
    if (!turn) throw new Error(`台本がありません: ${key}`);
    if (turn.fail) {
      yield {
        kind: "finished",
        ok: false,
        reason: turn.fail,
        error: turn.fail === "error" ? "一時的な障害" : "未ログイン",
      };
      return;
    }
    yield { kind: "process", pid: 424242 };
    yield { kind: "started", sessionId: req.sessionId ?? req.newSessionId };
    const out: string[] = [];
    for (const a of turn.actions ?? []) {
      if ("write" in a) {
        writeFileSync(join(req.cwd, a.write), a.content);
        continue;
      }
      const res = await req.toolHandler?.(a.tool, a.input);
      out.push(`${res?.isError ? "NG" : "OK"} ${a.tool}: ${res?.text}`);
    }
    this.results[key] = out;
    if (turn.hang) {
      this.onHung?.();
      await new Promise(() => {});
    }
    yield { kind: "finished", ok: true, result: "対応しました" };
  }
}

const PLAN = {
  tool: "submit_plan",
  input: {
    summary: "調査して報告します。",
    steps: [{ title: "調査", detail: "調べる", assignee: "@ren", deliverable: "research.md", check_method: "5観点" }],
  },
};

function start(store: Store, dataDir: string, turns: Record<string, Turn>) {
  const agent = new TurnConnector(turns);
  const engine = new Engine({ store, agent, dataDir, replayScenario: "t", manual: true, retryDelayMs: 0 });
  return { agent, engine };
}

function setup() {
  const store = openStore(":memory:");
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-recovery-"));
  const db = store.db;
  const first = start(store, dataDir, {});
  const dept = queries.org(db).departments[0];
  if (!dept) throw new Error("部署がありません");
  const pid = createProject(first.engine.ctx, {
    title: "調査",
    body: "調べる",
    goal: "5観点",
    completionApproval: false,
  });
  requestProject(first.engine.ctx, pid, dept.id, 1);
  return { store, dataDir, db, dept, pid };
}

const employee = (store: Store, handle: string) => queries.org(store.db).employees.find((e) => e.handle === handle);

describe("停止と復旧（T3）", () => {
  it("部長の対応の途中でAIDCが止まると、再起動で確認待ちにし、同じ会話を再開して重ねて登録しない", async () => {
    const { store, dataDir, db, dept, pid } = setup();
    const note = { tool: "save_document", input: { title: "方針メモ", kind: "working", body: "調査の観点" } };
    const ask = { tool: "message_ceo", input: { body: "対象は社内向けでよいですか", question: true } };
    const a = start(store, dataDir, { "misaki-01": { actions: [note, ask, PLAN], hang: true } });
    void a.engine.step();
    await a.agent.hung;
    expect(a.agent.results["misaki-01"]?.every((r) => r.startsWith("OK"))).toBe(true);
    const session = a.agent.requests[0]?.newSessionId;

    // 再起動：実行中だった記録は中断になり、残ったプロセスを止め、出来事は確認待ちになる
    const b = start(store, dataDir, { "misaki-02": { actions: [note, ask, PLAN] } });
    expect(b.agent.stopped).toEqual([424242]);
    const runs = db.prepare("SELECT status, reason FROM agent_runs").all();
    expect(runs).toEqual([{ status: "aborted", reason: "interrupted" }]);
    expect(employee(store, "misaki")).toMatchObject({ state: "確認待ち" });
    expect(queries.messages(db, dept.id).some((m) => m.kind === "system" && /途中で止まりました/.test(m.body))).toBe(
      true,
    );

    // 続きは同じ会話を再開し、状況を確かめるよう伝える。済んだ登録は重ならない
    await b.engine.step();
    const req = b.agent.requests[0];
    expect(req?.sessionId).toBe(session);
    expect(req?.prompt).toMatch(/^【前回の対応が途中で止まりました】/);
    expect(b.agent.results["misaki-02"]?.[0]).toMatch(/新しい版は作りませんでした/);
    expect(b.agent.results["misaki-02"]?.[1]).toMatch(/すでにCEOに出しています/);
    expect(b.agent.results["misaki-02"]?.[2]).toMatch(/^NG/);
    expect(db.prepare("SELECT count(*) AS n FROM document_versions").get()).toEqual({ n: 1 });
    expect(db.prepare("SELECT count(*) AS n FROM plans").get()).toEqual({ n: 1 });
    expect(queries.requests(db).filter((r) => r.kind === "question")).toHaveLength(1);
    expect(queries.project(db, pid)?.phase).toBe("plan_review");
    expect(employee(store, "misaki")?.state).not.toBe("確認待ち");
  });

  it("メンバーの作業の途中でAIDCが止まると、作業を確認待ちにし、続きから仕上げさせる", async () => {
    const { store, dataDir, db, pid } = setup();
    const a = start(store, dataDir, {
      "misaki-01": { actions: [PLAN] },
      "misaki-02": { actions: [{ tool: "request_work", input: { step: 1, instruction: "調べて" } }] },
      "ren-01": { actions: [{ write: "research.md", content: "# 途中" }], hang: true },
    });
    await a.engine.step();
    const plan = queries.requests(db).find((r) => r.kind === "plan_review");
    if (!plan) throw new Error("計画の確認依頼がありません");
    decide(a.engine.ctx, plan.id, { decision: "approve", version: plan.version });
    await a.engine.step();
    void a.engine.step();
    await a.agent.hung;
    expect(queries.project(db, pid)?.run?.tasks[0]?.state).toBe("実行中");

    const b = start(store, dataDir, {
      "ren-02": {
        actions: [
          { write: "research.md", content: "# 調査\n1. 観点" },
          { tool: "submit_report", input: { summary: "まとめました", files: ["research.md"] } },
        ],
      },
    });
    const task = queries.project(db, pid)?.run?.tasks[0];
    expect(task).toMatchObject({ status: "queued", state: "確認待ち", stateOwner: "メンバー" });
    expect(employee(store, "ren")).toMatchObject({ state: "確認待ち" });

    await b.engine.step();
    const req = b.agent.requests[0];
    expect(req?.prompt).toMatch(/^【前回の作業が途中で止まりました】/);
    expect(req?.sessionId).toBe(a.agent.requests[2]?.newSessionId);
    expect(queries.project(db, pid)?.run?.tasks).toHaveLength(1);
    expect(queries.project(db, pid)?.run?.tasks[0]).toMatchObject({
      status: "reported",
      state: "確認待ち",
      stateOwner: "部長",
    });
  });

  it("一時的な失敗は設定の回数までやり直し、続けて失敗したら止めてCEOに知らせる。CEOの指示でやり直す", async () => {
    const { store, dataDir, db, dept, pid } = setup();
    store.setSetting("run.retries", "2");
    const { engine, agent } = start(store, dataDir, {
      "misaki-01": { fail: "error" },
      "misaki-02": { fail: "error" },
      "misaki-03": { fail: "error" },
      "misaki-04": { actions: [PLAN] },
      "misaki-05": { actions: [] },
    });
    await engine.step();
    expect(db.prepare("SELECT tries, failed_at FROM manager_events").get()).toMatchObject({
      tries: 1,
      failed_at: null,
    });
    await engine.step();
    await engine.step();
    // 3回目で止まり、もう動かない
    expect(await engine.step()).toBe(false);
    const report = queries.requests(db).find((r) => r.kind === "report");
    expect(report?.title).toMatch(/部長の実行が止まっています/);
    expect(queries.messages(db, dept.id).some((m) => /3回続けて失敗したため止めました/.test(m.body))).toBe(true);

    // CEOが部屋で指示すると、止まった対応からやり直す
    postCeoMessage(engine.ctx, dept.id, "もう一度お願いします");
    await engine.step();
    expect(agent.results["misaki-04"]?.[0]).toMatch(/^OK/);
    expect(queries.project(db, pid)?.phase).toBe("plan_review");
    await engine.step();
    expect(await engine.step()).toBe(false);
    expect(agent.requests).toHaveLength(5);
  });

  it("メンバーの作業が続けて失敗したら、作業を失敗にして部長に判断を求める", async () => {
    const { store, dataDir, db, pid } = setup();
    store.setSetting("run.retries", "1");
    const { engine, agent } = start(store, dataDir, {
      "misaki-01": { actions: [PLAN] },
      "misaki-02": { actions: [{ tool: "request_work", input: { step: 1, instruction: "調べて" } }] },
      "ren-01": { fail: "error" },
      "ren-02": { fail: "error" },
      "misaki-03": { actions: [] },
    });
    await engine.step();
    const plan = queries.requests(db).find((r) => r.kind === "plan_review");
    if (!plan) throw new Error("計画の確認依頼がありません");
    decide(engine.ctx, plan.id, { decision: "approve", version: plan.version });
    await engine.step();
    await engine.step();
    expect(queries.project(db, pid)?.run?.tasks[0]).toMatchObject({ status: "queued", tries: 1 });
    await engine.step();
    expect(queries.project(db, pid)?.run?.tasks[0]).toMatchObject({ status: "failed", state: "失敗" });
    await engine.step();
    expect(agent.requests.at(-1)?.prompt).toMatch(/2回続けて失敗しました/);
  });

  it("ログインしていないときは、回数に数えずに待ってから試す", async () => {
    const { store, dataDir, db, dept } = setup();
    const { engine } = start(store, dataDir, { "misaki-01": { fail: "not-logged-in" } });
    await engine.step();
    const ev = db.prepare("SELECT tries, interrupted, not_before FROM manager_events").get() as {
      tries: number;
      interrupted: number;
      not_before: string;
    };
    expect(ev).toMatchObject({ tries: 0, interrupted: 0 });
    expect(Date.parse(ev.not_before)).toBeGreaterThan(Date.now() + 30_000);
    expect(await engine.step()).toBe(false);
    expect(queries.messages(db, dept.id).some((m) => /ログインしていないため/.test(m.body))).toBe(true);
  });
});

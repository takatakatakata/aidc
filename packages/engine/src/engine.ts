import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentConnector, AgentRunRequest, Effort } from "@aidc/agent";
import type { Store } from "@aidc/store";
import { ChangeBus } from "./bus.ts";
import { handleRpc } from "./mcp.ts";
import { addHistory, addManagerEvent, type Ctx, postMessage, workspaceDir } from "./ops.ts";
import { managerPrompt, managerSystem, memberPrompt, memberSystem } from "./prompts.ts";
import { ACTIVE_PHASES, employeeById } from "./queries.ts";
import { seedIfEmpty } from "./seed.ts";
import { type Caller, callTool, MANAGER_TOOLS, MEMBER_TOOLS } from "./tools.ts";
import { newId, now, one, run } from "./util.ts";

export interface EngineOptions {
  store: Store;
  agent: AgentConnector;
  /** 利用者のデータ領域 */
  dataDir: string;
  /** 試験用の応答を再生するときの一連の流れの名前（fixtures/<名前>/<@ID>-<回>.jsonl） */
  replayScenario?: string;
  /** 実際のAIの出力を記録するフォルダ（試験用の応答を作るとき） */
  recordDir?: string;
  /** 自動で実行を始めない（試験で1つずつ進めるとき） */
  manual?: boolean;
}

const activeIn = `(${ACTIVE_PHASES.map((p) => `'${p}'`).join(", ")})`;
const MANAGER_BUILTIN_TOOLS = ["Read", "Glob", "Grep"];
const MEMBER_BUILTIN_TOOLS = ["Read", "Write", "Edit", "Glob", "Grep"];

type Job =
  | { kind: "manager"; eventId: string; runId: string; body: string }
  | { kind: "member"; taskId: string; runId: string };

/**
 * 実行管理。部長に届いた出来事と、メンバーへの依頼を、1件ずつ（初版の同時実行は1つ）AIに渡す。
 * 部長は常駐させず、出来事ごとに同じ会話を再開して短く動かす。状態は AIDC が持つ。
 */
export class Engine {
  readonly bus = new ChangeBus();
  readonly ctx: Ctx;
  private mcpUrl?: string;
  private readonly callers = new Map<string, Caller>();
  private busy = false;
  private scheduled = false;
  private stopped = false;
  private current?: AbortController;
  private idleWaiters: (() => void)[] = [];

  constructor(private readonly opts: EngineOptions) {
    this.ctx = { db: opts.store.db, bus: this.bus, dataDir: opts.dataDir, kick: () => this.kick() };
    seedIfEmpty(opts.store.db);
    this.recover();
  }

  /** 実行サービスの MCP の受け口（http://127.0.0.1:<port>/mcp） */
  setMcpUrl(url: string) {
    this.mcpUrl = url;
    this.kick();
  }

  /** MCP の要求に答える。合言葉が実行中のものでなければ undefined */
  handleMcp(token: string, body: unknown): { found: boolean; response?: unknown } {
    const caller = this.callers.get(token);
    if (!caller) return { found: false };
    if (Array.isArray(body)) {
      const out = body.map((b) => handleRpc(this.ctx, caller, b)).filter(Boolean);
      return { found: true, response: out.length ? out : undefined };
    }
    return { found: true, response: handleRpc(this.ctx, caller, body as Record<string, unknown>) };
  }

  /** 再起動のとき、途中だった実行を「中断」として扱い、作業をやり直せる状態に戻す（本格的な復旧は M3） */
  private recover() {
    const db = this.opts.store.db;
    run(
      db,
      "UPDATE agent_runs SET status = 'aborted', error = '再起動で中断しました', ended_at = ? WHERE status = 'running'",
      now(),
    );
    run(db, "UPDATE tasks SET status = 'queued', updated_at = ? WHERE status = 'running'", now());
  }

  kick() {
    if (this.opts.manual || this.stopped || this.scheduled) return;
    this.scheduled = true;
    setImmediate(() => {
      this.scheduled = false;
      void this.tick();
    });
  }

  /** 次の1件を実行する。試験では manual にして、これを順に呼ぶ */
  async step(): Promise<boolean> {
    const job = this.nextJob();
    if (!job) return false;
    await this.execute(job);
    return true;
  }

  /** 実行中のものがなくなるまで待つ */
  idle(): Promise<void> {
    if (!this.busy && !this.scheduled && !this.nextJob()) return Promise.resolve();
    return new Promise((r) => this.idleWaiters.push(r));
  }

  async stop() {
    this.stopped = true;
    this.current?.abort();
    while (this.busy) await new Promise((r) => setTimeout(r, 50));
  }

  private async tick() {
    if (this.busy || this.stopped) return;
    const job = this.nextJob();
    if (!job) {
      for (const w of this.idleWaiters.splice(0)) w();
      return;
    }
    this.busy = true;
    try {
      await this.execute(job);
    } catch (e) {
      console.error("[engine]", e);
    } finally {
      this.busy = false;
      this.kick();
    }
  }

  private nextJob(): Job | undefined {
    const db = this.opts.store.db;
    const event = one<{ id: string; run_id: string; body: string }>(
      db,
      `SELECT e.id, e.run_id, e.body FROM manager_events e JOIN project_runs r ON r.id = e.run_id
        WHERE e.handled_at IS NULL AND r.phase IN ${activeIn} ORDER BY e.created_at, e.rowid LIMIT 1`,
    );
    if (event) return { kind: "manager", eventId: event.id, runId: event.run_id, body: event.body };
    const task = one<{ id: string; run_id: string }>(
      db,
      `SELECT t.id, t.run_id FROM tasks t JOIN project_runs r ON r.id = t.run_id
        WHERE t.status = 'queued' AND r.phase IN ${activeIn} ORDER BY t.created_at LIMIT 1`,
    );
    if (task) return { kind: "member", taskId: task.id, runId: task.run_id };
    return undefined;
  }

  private async execute(job: Job) {
    if (job.kind === "manager") await this.runManager(job);
    else await this.runMember(job);
  }

  private async runManager(job: Extract<Job, { kind: "manager" }>) {
    const db = this.opts.store.db;
    const r = one<{ department_id: string; manager_session: string | null; project_id: string }>(
      db,
      "SELECT department_id, manager_session, project_id FROM project_runs WHERE id = ?",
      job.runId,
    );
    const dept =
      r && one<{ manager_id: string | null }>(db, "SELECT manager_id FROM departments WHERE id = ?", r.department_id);
    if (!r || !dept?.manager_id) {
      run(db, "UPDATE manager_events SET handled_at = ? WHERE id = ?", now(), job.eventId);
      return;
    }
    let session = r.manager_session;
    const fresh = !session;
    if (!session) {
      session = randomUUID();
      run(db, "UPDATE project_runs SET manager_session = ? WHERE id = ?", session, job.runId);
    }
    const system = managerSystem(db, dept.manager_id, r.department_id);
    const result = await this.invoke({
      employeeId: dept.manager_id,
      runId: job.runId,
      role: "manager",
      eventId: job.eventId,
      prompt: managerPrompt(db, job.runId, job.body),
      system: system.text,
      skillVersion: system.skillVersion,
      builtinTools: MANAGER_BUILTIN_TOOLS,
      toolNames: MANAGER_TOOLS.map((t) => t.name),
      session: fresh ? { newSessionId: session } : { sessionId: session },
    });
    run(db, "UPDATE manager_events SET handled_at = ? WHERE id = ?", now(), job.eventId);
    if (!result.ok) {
      postMessage(this.ctx, {
        departmentId: r.department_id,
        runId: job.runId,
        senderId: dept.manager_id,
        kind: "system",
        body: `部長の実行が止まりました：${result.error}`,
      });
    }
  }

  private async runMember(job: Extract<Job, { kind: "member" }>) {
    const db = this.opts.store.db;
    const t = one<{ assignee_id: string; step_id: string; attempt: number }>(
      db,
      "SELECT assignee_id, step_id, attempt FROM tasks WHERE id = ?",
      job.taskId,
    );
    const r = one<{ department_id: string }>(db, "SELECT department_id FROM project_runs WHERE id = ?", job.runId);
    if (!t || !r) return;
    run(db, "UPDATE tasks SET status = 'running', updated_at = ? WHERE id = ?", now(), job.taskId);
    this.bus.emit({ topic: "org" }, { topic: "runs" });
    // 差し戻しのやり直しは、同じステップの前回の会話を続ける
    const prev = one<{ session_id: string }>(
      db,
      `SELECT a.session_id FROM agent_runs a JOIN tasks x ON x.id = a.task_id
        WHERE x.step_id = ? AND a.employee_id = ? AND a.session_id IS NOT NULL ORDER BY a.started_at DESC LIMIT 1`,
      t.step_id,
      t.assignee_id,
    );
    const system = memberSystem(db, t.assignee_id, r.department_id);
    const result = await this.invoke({
      employeeId: t.assignee_id,
      runId: job.runId,
      role: "member",
      taskId: job.taskId,
      prompt: memberPrompt(db, job.taskId),
      system: system.text,
      skillVersion: system.skillVersion,
      builtinTools: MEMBER_BUILTIN_TOOLS,
      toolNames: MEMBER_TOOLS.map((x) => x.name),
      session: prev ? { sessionId: prev.session_id } : { newSessionId: randomUUID() },
      permissionMode: "acceptEdits",
    });
    // 報告の道具を使わずに終えた場合は、最後の返答を報告として扱う
    const still = one<{ status: string }>(db, "SELECT status FROM tasks WHERE id = ?", job.taskId);
    if (still?.status !== "running") return;
    const me = employeeById(db, t.assignee_id);
    const step = one<{ seq: number; title: string }>(db, "SELECT seq, title FROM plan_steps WHERE id = ?", t.step_id);
    if (result.ok) {
      callTool(
        this.ctx,
        {
          agentRunId: result.agentRunId,
          employeeId: t.assignee_id,
          runId: job.runId,
          role: "member",
          taskId: job.taskId,
        },
        "submit_report",
        {
          summary: result.text || "（報告の本文がありません）",
        },
      );
    } else {
      run(
        db,
        "UPDATE tasks SET status = 'failed', report = ?, updated_at = ? WHERE id = ?",
        result.error,
        now(),
        job.taskId,
      );
      addManagerEvent(
        this.ctx,
        job.runId,
        "task_failed",
        `@${me?.handle} のステップ${step?.seq}「${step?.title}」の作業が失敗しました：${result.error}\n状況を判断し、request_work で依頼し直すか、message_ceo でCEOに相談してください。`,
      );
      this.bus.emit({ topic: "org" });
    }
  }

  /** AIを1回動かし、実行記録を残す */
  private async invoke(a: {
    employeeId: string;
    runId: string;
    role: "manager" | "member";
    eventId?: string;
    taskId?: string;
    prompt: string;
    system: string;
    skillVersion?: number;
    builtinTools: string[];
    toolNames: string[];
    session: { sessionId?: string; newSessionId?: string };
    permissionMode?: AgentRunRequest["permissionMode"];
  }): Promise<{ ok: boolean; text: string; error: string; agentRunId: string }> {
    const db = this.opts.store.db;
    const me = employeeById(db, a.employeeId);
    if (!me) throw new Error("社員が見つかりません");
    const n =
      (one<{ n: number }>(
        db,
        "SELECT count(*) AS n FROM agent_runs WHERE run_id = ? AND employee_id = ?",
        a.runId,
        a.employeeId,
      )?.n ?? 0) + 1;
    const turnKey = `${me.handle}-${String(n).padStart(2, "0")}`;
    const agentRunId = newId("ar");
    run(
      db,
      `INSERT INTO agent_runs (id, run_id, task_id, event_id, employee_id, session_id, model, effort, role_skill_version, status, started_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?)`,
      agentRunId,
      a.runId,
      a.taskId ?? null,
      a.eventId ?? null,
      a.employeeId,
      a.session.sessionId ?? a.session.newSessionId ?? null,
      me.model,
      me.effort,
      a.skillVersion ?? null,
      now(),
    );
    this.bus.emit({ topic: "org" }, { topic: "runs" });

    const caller: Caller = { agentRunId, employeeId: a.employeeId, runId: a.runId, role: a.role, taskId: a.taskId };
    const token = randomBytes(24).toString("base64url");
    this.callers.set(token, caller);
    const runDir = join(this.opts.dataDir, "run");
    mkdirSync(runDir, { recursive: true, mode: 0o700 });
    const mcpFile = join(runDir, `${agentRunId}.mcp.json`);
    writeFileSync(
      mcpFile,
      JSON.stringify({
        mcpServers: {
          aidc: {
            type: "http",
            url: this.mcpUrl ?? "http://127.0.0.1:0/mcp",
            headers: { Authorization: `Bearer ${token}` },
          },
        },
      }),
      { mode: 0o600 },
    );
    const ac = new AbortController();
    this.current = ac;
    let text = "";
    let error = "";
    let ok = false;
    let cost: number | undefined;
    try {
      for await (const e of this.opts.agent.run({
        prompt: a.prompt,
        cwd: workspaceDir(this.ctx, a.runId),
        model: me.model ?? undefined,
        effort: (me.effort ?? undefined) as Effort | undefined,
        tools: a.builtinTools,
        allowedTools: a.toolNames.map((x) => `mcp__aidc__${x}`),
        appendSystemPrompt: a.system,
        mcpConfig: mcpFile,
        permissionMode: a.permissionMode,
        ...a.session,
        replayKey: this.opts.replayScenario ? `${this.opts.replayScenario}/${turnKey}` : undefined,
        recordPath: this.opts.recordDir ? join(this.opts.recordDir, `${turnKey}.jsonl`) : undefined,
        toolHandler: async (name, input) => callTool(this.ctx, caller, name, input),
        signal: ac.signal,
      })) {
        if (e.kind === "started" && e.sessionId) {
          run(db, "UPDATE agent_runs SET session_id = ? WHERE id = ?", e.sessionId, agentRunId);
        }
        if (e.kind === "text" && !e.parentToolUseId) text = e.text;
        if (e.kind === "finished") {
          ok = e.ok;
          error = e.error ?? "";
          cost = e.costUsd;
          if (e.result) text = e.result;
        }
      }
    } catch (e) {
      ok = false;
      error = e instanceof Error ? e.message : String(e);
    } finally {
      this.callers.delete(token);
      this.current = undefined;
      rmSync(mcpFile, { force: true });
    }
    run(
      db,
      "UPDATE agent_runs SET status = ?, result = ?, error = ?, cost_usd = ?, ended_at = ? WHERE id = ?",
      ok ? "completed" : ac.signal.aborted ? "aborted" : "failed",
      text,
      error,
      cost ?? null,
      now(),
      agentRunId,
    );
    addHistory(this.ctx, {
      kind: "agent_run",
      summary: `${me.name}（@${me.handle}）の実行：${ok ? "完了" : `失敗（${error}）`}`,
      actorId: a.employeeId,
      runId: a.runId,
      taskId: a.taskId,
      data: { agentRunId, cost },
    });
    this.bus.emit({ topic: "org" }, { topic: "runs" });
    return { ok, text, error, agentRunId };
  }
}

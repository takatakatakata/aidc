import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildArgs } from "@aidc/agent";
import { openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
import { hookCommand } from "../src/engine.ts";
import { createProject, decide, Engine, queries, requestProject, settingsOf, updateSettings } from "../src/index.ts";
import {
  answerOpConfirm,
  hookDecision,
  opConfirms,
  opOf,
  opRules,
  PAUSE_MESSAGE,
  permissionModeOf,
  permissionPrompt,
  policyRules,
  revokeOpRule,
  SUBAGENT_AIDC_MESSAGE,
  SUBAGENT_CWD_MESSAGE,
  setProjectPermissionMode,
  withdrawForRun,
} from "../src/op-confirm.ts";
import type { Caller } from "../src/tools.ts";
import { all, one } from "../src/util.ts";
import { TurnConnector } from "./turns.ts";

// 権限プロンプトと権限モード（Q123）：範囲の外の操作をCEOに確認し、答えで通す・断る。30分で区切り、答えで再開する。

async function setup() {
  const agent = new TurnConnector({
    "misaki-01": {
      actions: [
        {
          tool: "submit_plan",
          input: {
            summary: "書きます。",
            steps: [{ title: "執筆", detail: "書く", assignee: "@ren", deliverable: "a.md", check_method: "読む" }],
          },
        },
      ],
    },
    "misaki-02": { actions: [{ tool: "request_work", input: { step: 1, instruction: "a.md に書く" } }] },
  });
  const store = openStore(":memory:");
  const engine = new Engine({
    seed: "sample",
    store,
    agent,
    dataDir: mkdtempSync(join(tmpdir(), "aidc-op-")),
    replayScenario: "t",
    manual: true,
  });
  const db = store.db;
  const ctx = Object.assign(engine.ctx, { opWaitMs: 200 });
  const dept = queries.org(db).departments[0];
  if (!dept) throw new Error("部署がありません");
  const pid = createProject(ctx, { title: "紹介文", body: "書く", goal: "400字", completionApproval: false });
  requestProject(ctx, pid, dept.id, 1);
  await engine.step();
  const plan = queries.requests(db).find((r) => r.kind === "plan_review");
  if (!plan) throw new Error("計画の確認依頼がありません");
  decide(ctx, plan.id, { decision: "approve", version: plan.version });
  await engine.step();
  const task = one<{ id: string; run_id: string; assignee_id: string }>(
    db,
    "SELECT id, run_id, assignee_id FROM tasks ORDER BY created_at DESC LIMIT 1",
  );
  if (!task) throw new Error("作業がありません");
  const cwd = mkdtempSync(join(tmpdir(), "aidc-op-cwd-"));
  const caller = (extra: Partial<Caller> = {}): Caller =>
    ({
      employeeId: task.assignee_id,
      role: "member",
      runId: task.run_id,
      taskId: task.id,
      agentRunId: "ar-1",
      cwd,
      confirm: true,
      ...extra,
    }) as Caller;
  return { engine, db, ctx, pid, task, cwd, caller };
}

const parse = (s: string) => JSON.parse(s) as { behavior: string; message?: string; updatedInput?: unknown };
const until = async (f: () => boolean) => {
  for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 5));
};

describe("操作の印", () => {
  it("同じ道具と対象なら同じ印。サンドボックスの外の指定と相対パスを見分ける", () => {
    const a = opOf("Bash", { command: "brew install go", description: "Go を入れる" });
    expect(opOf("Bash", { command: "brew install go" }).key).toBe(a.key);
    const out = opOf("Bash", { command: "brew install go", dangerouslyDisableSandbox: true });
    expect(out.key).not.toBe(a.key);
    expect(out).toMatchObject({ unsandboxed: true, label: "サンドボックスの外でコマンドを実行する" });
    expect(a.reason).toBe("Go を入れる");
    expect(opOf("Write", { file_path: "x/a.txt" }, "/w").path).toBe("/w/x/a.txt");
    expect(opOf("Write", { file_path: "x/a.txt" }, "/w").key).toBe(opOf("Write", { file_path: "/w/x/a.txt" }).key);
    expect(opOf("WebFetch", { url: "https://example.com/a" }).key).toBe(
      opOf("WebFetch", { url: "https://example.com/b" }).key,
    );
  });
});

describe("確認の道具", () => {
  it("CEOが許すと通り、「今後も」はプロジェクトの決まりになって次から確認なしで通る", async () => {
    const { db, ctx, pid, caller } = await setup();
    const input = { command: "brew install go", description: "Go を入れる" };
    const p = permissionPrompt(ctx, caller(), { tool_name: "Bash", input });
    await until(() => opConfirms(db).length > 0);
    const [c] = opConfirms(db);
    expect(c).toMatchObject({ status: "open", label: "コマンドを実行する", detail: "brew install go", projectId: pid });
    expect(c?.waitUntil).toEqual(expect.any(String));
    if (!c) throw new Error();
    answerOpConfirm(ctx, c.id, { version: c.version, allow: true, scope: "project" });
    expect(parse(await p)).toEqual({ behavior: "allow", updatedInput: input });
    expect(opRules(db, pid)).toEqual([expect.objectContaining({ scope: "project", employeeId: null, uses: 0 })]);
    // 次は確認なしで通る（別の社員でも）。フックも分類器より先に許す
    const again = await permissionPrompt(ctx, caller({ employeeId: "x" }), { tool_name: "Bash", input });
    expect(parse(again).behavior).toBe("allow");
    expect(await hookDecision(ctx, caller(), { tool_name: "Bash", tool_input: input })).toMatchObject({
      hookSpecificOutput: { permissionDecision: "allow" },
    });
    expect(opConfirms(db)).toHaveLength(1);
    expect(opRules(db, pid)[0]?.uses).toBe(2);
    // 取り消すと、また確認に回る
    revokeOpRule(ctx, opRules(db, pid)[0]?.id ?? "");
    expect(await hookDecision(ctx, caller(), { tool_name: "Bash", tool_input: input })).toEqual({});
    // サンドボックスの外の指定は、フックの中でCEOに確認し、答えを分類器より先に返す（M18 段階Bの終わりの確認）
    const outside = hookDecision(ctx, caller(), {
      tool_name: "Bash",
      tool_input: { ...input, dangerouslyDisableSandbox: true },
    });
    await until(() => opConfirms(db).some((x) => x.unsandboxed && x.status === "open"));
    const u = opConfirms(db).find((x) => x.unsandboxed && x.status === "open");
    if (!u) throw new Error();
    answerOpConfirm(ctx, u.id, { version: u.version, allow: false, scope: "once", comment: "サンドボックスの中で" });
    expect(await outside).toMatchObject({
      hookSpecificOutput: {
        permissionDecision: "deny",
        permissionDecisionReason: expect.stringContaining("サンドボックスの中で"),
      },
    });
    const again2 = hookDecision(ctx, caller(), {
      tool_name: "Bash",
      tool_input: { ...input, dangerouslyDisableSandbox: true },
    });
    await until(() => opConfirms(db).some((x) => x.unsandboxed && x.status === "open"));
    const u2 = opConfirms(db).find((x) => x.unsandboxed && x.status === "open");
    if (!u2) throw new Error();
    answerOpConfirm(ctx, u2.id, { version: u2.version, allow: true, scope: "once" });
    expect(await again2).toMatchObject({ hookSpecificOutput: { permissionDecision: "allow" } });
  });

  it("却下すると理由が社員に届き、古い版への答えは受け付けない", async () => {
    const { db, ctx, caller } = await setup();
    const p = permissionPrompt(ctx, caller(), { tool_name: "Write", input: { file_path: "/etc/hosts", content: "" } });
    await until(() => opConfirms(db).length > 0);
    const c = opConfirms(db)[0];
    if (!c) throw new Error();
    answerOpConfirm(ctx, c.id, { version: c.version, allow: false, comment: "作業フォルダに置いて" });
    const r = parse(await p);
    expect(r.behavior).toBe("deny");
    expect(r.message).toMatch(/却下.*作業フォルダに置いて/);
    expect(() => answerOpConfirm(ctx, c.id, { version: c.version, allow: true })).toThrow(/ほかの画面|最新/);
    expect(opConfirms(db)[0]?.status).toBe("denied");
  });

  it("返事がないまま時間を過ぎると作業を区切り、CEOが答えると続きから再開する", async () => {
    const { db, ctx, task, caller } = await setup();
    db.prepare("UPDATE tasks SET status = 'running' WHERE id = ?").run(task.id);
    const input = { command: "brew install go" };
    const r = parse(await permissionPrompt(ctx, caller(), { tool_name: "Bash", input }));
    expect(r).toEqual({ behavior: "deny", message: PAUSE_MESSAGE });
    const t = () =>
      one<{ status: string; hold: string; resume_note: string }>(
        db,
        "SELECT status, hold, resume_note FROM tasks WHERE id = ?",
        task.id,
      );
    expect(t()).toMatchObject({ status: "queued", hold: expect.stringMatching(/^権限プロンプト：.*CEOの返事待ち/) });
    const c = opConfirms(db)[0];
    expect(c?.status).toBe("paused");
    if (!c) throw new Error();
    answerOpConfirm(ctx, c.id, { version: c.version, allow: true, scope: "once" });
    expect(t()).toMatchObject({ status: "queued", hold: "", resume_note: expect.stringMatching(/許可しました/) });
    // 再開して同じ操作をすると、この1回の決まりで通り、使い切る
    expect(parse(await permissionPrompt(ctx, caller(), { tool_name: "Bash", input })).behavior).toBe("allow");
    expect(all(db, "SELECT id FROM op_rules WHERE revoked_at IS NULL")).toHaveLength(0);
    const kinds = all<{ kind: string }>(db, "SELECT kind FROM history WHERE kind LIKE 'op:%' ORDER BY id").map(
      (h) => h.kind,
    );
    expect(kinds).toEqual(["op:asked", "op:paused", "op:allowed", "op:rule"]);
  });

  it("書いてよい場所の外は確認に回さずに断る。実行が終わると待っていた確認を取り下げる", async () => {
    const { db, ctx, cwd, caller } = await setup();
    const c = caller({ writeArea: [join(cwd, "src/ui")] });
    const r = parse(await permissionPrompt(ctx, c, { tool_name: "Write", input: { file_path: "src/store/a.ts" } }));
    expect(r.message).toMatch(/書いてよい場所の外/);
    expect(
      await hookDecision(ctx, c, { tool_name: "Edit", tool_input: { file_path: join(cwd, "README.md") } }),
    ).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    expect(
      await hookDecision(ctx, c, { tool_name: "Edit", tool_input: { file_path: join(cwd, "src/ui/a.ts") } }),
    ).toEqual({});
    expect(opConfirms(db)).toHaveLength(0);
    const p = permissionPrompt(ctx, c, { tool_name: "Write", input: { file_path: "/tmp/x" } });
    await until(() => opConfirms(db).length > 0);
    withdrawForRun(ctx, "ar-1");
    expect(parse(await p).behavior).toBe("deny");
    expect(opConfirms(db)[0]?.status).toBe("withdrawn");
  });

  it("許可するドメインの追加は確認に回し、外部への送信を止めているときは確認を出さずに断る", async () => {
    const { db, ctx, pid, caller } = await setup();
    const input = { command: "curl -s https://example.com/", allowed_domains: ["example.com"] };
    const op = opOf("Bash", input);
    expect(op).toMatchObject({ label: "許していない通信先に通信するコマンドを実行する", domains: ["example.com"] });
    expect(op.key).not.toBe(opOf("Bash", { command: input.command }).key);
    const p = permissionPrompt(ctx, caller(), { tool_name: "Bash", input });
    await until(() => opConfirms(db).length > 0);
    const c = opConfirms(db)[0];
    expect(c?.domains).toEqual(["example.com"]);
    if (!c) throw new Error();
    answerOpConfirm(ctx, c.id, { version: c.version, allow: true, scope: "project" });
    expect(parse(await p).behavior).toBe("allow");
    // フックでも、許した決まりに当たれば確認なしで通す
    expect(await hookDecision(ctx, caller(), { tool_name: "Bash", tool_input: input })).toMatchObject({
      hookSpecificOutput: { permissionDecision: "allow" },
    });
    expect(parse(await permissionPrompt(ctx, caller(), { tool_name: "Bash", input })).behavior).toBe("allow");
    // サンドボックス「広い」（すべての通信先に通信できる）では、許可するドメインの追加をフックで確認しない
    expect(
      await hookDecision(ctx, caller({ askDomains: false }), {
        tool_name: "Bash",
        tool_input: { command: "curl https://b.example/", allowed_domains: ["b.example"] },
      }),
    ).toEqual({});
    // 外部への送信を止めると、決まりがあっても断る
    updateSettings(ctx, { values: { "access.external": "none" }, version: settingsOf(db).version });
    const r = parse(await permissionPrompt(ctx, caller(), { tool_name: "Bash", input }));
    expect(r.message).toMatch(/外部への送信を止めて/);
    const out = { command: "ls", dangerouslyDisableSandbox: true };
    expect(parse(await permissionPrompt(ctx, caller(), { tool_name: "Bash", input: out })).message).toMatch(
      /外部への送信を止めて/,
    );
    expect(opConfirms(db, { projectId: pid })).toHaveLength(1);
  });

  it("許可するドメインの追加は、この作業の間・今後もではドメインごとに効き、コマンドが違っても通す（v0.112）", async () => {
    const { db, ctx, pid, caller } = await setup();
    const npm = (pkg: string, domains = ["registry.npmjs.org"]) => ({
      command: `npm install ${pkg}`,
      allowed_domains: domains,
    });
    const ask = async (input: Record<string, unknown>, scope: "once" | "task" | "project", who = caller()) => {
      const before = opConfirms(db).length;
      const p = permissionPrompt(ctx, who, { tool_name: "Bash", input });
      await until(() => opConfirms(db).length > before);
      const c = opConfirms(db).find((x) => x.status === "open");
      if (!c) throw new Error();
      answerOpConfirm(ctx, c.id, { version: c.version, allow: true, scope });
      return parse(await p).behavior;
    };
    expect(await ask(npm("is-number"), "project")).toBe("allow");
    expect(opRules(db, pid)).toEqual([
      expect.objectContaining({
        scope: "project",
        tool: "Bash:domain",
        label: "registry.npmjs.org への通信（サンドボックスの中のコマンド）",
      }),
    ]);
    // 別のライブラリでも、別の社員でも、確認なしで通る
    expect(
      parse(await permissionPrompt(ctx, caller({ employeeId: "x" }), { tool_name: "Bash", input: npm("lodash") }))
        .behavior,
    ).toBe("allow");
    expect(await hookDecision(ctx, caller(), { tool_name: "Bash", tool_input: npm("left-pad") })).toMatchObject({
      hookSpecificOutput: { permissionDecision: "allow" },
    });
    expect(opConfirms(db)).toHaveLength(1);
    // 許していないドメインが1つでも混ざれば、確認に回る
    const mixed = hookDecision(ctx, caller(), {
      tool_name: "Bash",
      tool_input: npm("x", ["registry.npmjs.org", "evil.example"]),
    });
    await until(() => opConfirms(db).some((x) => x.status === "open"));
    const open = opConfirms(db).find((x) => x.status === "open");
    if (!open) throw new Error();
    answerOpConfirm(ctx, open.id, { version: open.version, allow: false, scope: "once" });
    expect(await mixed).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    // サンドボックスの外での実行は、同じドメインでもドメインの決まりでは通さない
    const outside = hookDecision(ctx, caller(), {
      tool_name: "Bash",
      tool_input: { ...npm("y"), dangerouslyDisableSandbox: true },
    });
    await until(() => opConfirms(db).some((x) => x.status === "open"));
    const o = opConfirms(db).find((x) => x.status === "open");
    if (!o) throw new Error();
    expect(o.unsandboxed).toBe(true);
    answerOpConfirm(ctx, o.id, { version: o.version, allow: false, scope: "once" });
    await outside;
    // この1回は、ドメインの決まりにしない
    expect(await ask({ command: "curl https://a.example/", allowed_domains: ["a.example"] }, "once")).toBe("allow");
    expect(opRules(db, pid).some((r) => r.label.startsWith("a.example"))).toBe(false);
    // 取り消すと、また確認に回る
    revokeOpRule(ctx, opRules(db, pid).find((r) => r.tool === "Bash:domain")?.id ?? "");
    const after = hookDecision(ctx, caller(), { tool_name: "Bash", tool_input: npm("z") });
    await until(() => opConfirms(db).some((x) => x.status === "open"));
    const z = opConfirms(db).find((x) => x.status === "open");
    if (!z) throw new Error();
    answerOpConfirm(ctx, z.id, { version: z.version, allow: false, scope: "once" });
    await after;
  });

  it("相談役と確認のない実行は確認に回さない", async () => {
    const { db, ctx, caller } = await setup();
    const r = await permissionPrompt(ctx, caller({ role: "advisor" }), { tool_name: "Bash", input: { command: "ls" } });
    expect(parse(r).behavior).toBe("deny");
    expect(opConfirms(db)).toHaveLength(0);
  });
});

describe("ワークフローのサブエージェント（Q127）", () => {
  const sub = (cwd: string, extra: Record<string, unknown> = {}) => ({
    agent_type: "workflow-subagent",
    agent_id: "a1",
    cwd,
    ...extra,
  });
  const decisionOf = (r: Record<string, unknown>) =>
    (r.hookSpecificOutput as { permissionDecision?: string; permissionDecisionReason?: string } | undefined) ?? {};

  it("AIDC の道具はサブエージェントからは断り、社員本人からは何もしない", async () => {
    const { ctx, cwd, caller } = await setup();
    const call = { tool_name: "mcp__aidc__submit_report", tool_input: { summary: "済み" } };
    expect(decisionOf(await hookDecision(ctx, caller(), { ...call, ...sub(cwd) }))).toMatchObject({
      permissionDecision: "deny",
      permissionDecisionReason: SUBAGENT_AIDC_MESSAGE,
    });
    expect(await hookDecision(ctx, caller(), { ...call, cwd })).toEqual({});
  });

  it("作業フォルダの外（worktree など）に移ったサブエージェントの操作は断る", async () => {
    const { ctx, cwd, caller } = await setup();
    const call = { tool_name: "Read", tool_input: { file_path: "a.md" } };
    expect(
      decisionOf(await hookDecision(ctx, caller(), { ...call, ...sub(join(cwd, ".claude", "worktrees", "wf_1-0")) })),
    ).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: SUBAGENT_CWD_MESSAGE });
    // 作業フォルダの中なら、いつもの判断に任せる
    expect(await hookDecision(ctx, caller(), { ...call, ...sub(cwd) })).toEqual({});
  });

  it("サブエージェントのコマンドを操作の記録に残す", async () => {
    const { db, ctx, cwd, caller } = await setup();
    await hookDecision(ctx, caller(), { tool_name: "Bash", tool_input: { command: "npm test" }, ...sub(cwd) });
    const h = all<{ summary: string; data: string }>(db, "SELECT summary, data FROM history WHERE kind = 'op:command'");
    expect(h).toEqual([
      { summary: "サブエージェントがコマンド：npm test", data: expect.stringContaining('"subagent":"a1"') },
    ]);
  });
});

describe("権限モード", () => {
  it("会社全体の既定は auto モードの分類器。プロジェクトで上書きでき、auto モードの拒否ルールは分類器の決まりになる", async () => {
    const { db, ctx, pid, task } = await setup();
    expect(permissionModeOf(ctx, task.run_id)).toBe("auto");
    expect(queries.project(db, pid)).toMatchObject({ permissionMode: "", permissionModeEffective: "auto" });
    setProjectPermissionMode(ctx, pid, "ask");
    expect(permissionModeOf(ctx, task.run_id)).toBe("ask");
    expect(queries.project(db, pid)).toMatchObject({ permissionMode: "ask", permissionModeEffective: "ask" });
    expect(() => setProjectPermissionMode(ctx, pid, "skip")).toThrow();
    setProjectPermissionMode(ctx, pid, "");
    const version = settingsOf(db).version;
    updateSettings(ctx, { values: { "access.policy": "本番のデータベースに触らない\n\n外部に公開しない" }, version });
    expect(policyRules(db)).toEqual([
      "CEO Policy (AIDC): 本番のデータベースに触らない",
      "CEO Policy (AIDC): 外部に公開しない",
    ]);
    // スマホからは、毎回聞くへ狭めることだけできる
    const v2 = settingsOf(db).version;
    expect(() => updateSettings(ctx, { values: { "access.policy": "" }, version: v2 }, { device: "iPhone" })).toThrow(
      /PC/,
    );
    updateSettings(ctx, { values: { "access.permissionMode": "ask" }, version: v2 }, { device: "iPhone" });
    expect(permissionModeOf(ctx, task.run_id)).toBe("ask");
  });
});

describe("起動の引数", () => {
  it("auto モードの分類器・auto モードの拒否ルール・サンドボックスの外の確認・AIDC へのフックを設定に入れる", () => {
    const args = buildArgs({
      prompt: "x",
      cwd: "/w",
      tools: ["Bash"],
      sandbox: true,
      permissionMode: "auto",
      writeArea: ["/w/src"],
      permissionPromptTool: "mcp__aidc__permission_prompt",
      askUnsandboxed: true,
      autoModeRules: ["CEO Policy (AIDC): 外部に公開しない"],
      hookCommand: hookCommand("/d/run/a.hook", "http://127.0.0.1:1234/hook", 1860),
      hookTimeout: 1920,
    });
    expect(args[args.indexOf("--permission-mode") + 1]).toBe("auto");
    expect(args[args.indexOf("--permission-prompt-tool") + 1]).toBe("mcp__aidc__permission_prompt");
    const settings = JSON.parse(args[args.indexOf("--settings") + 1] ?? "{}");
    expect(settings.sandbox.allowUnsandboxedCommands).toBe(true);
    expect(settings.autoMode.hard_deny).toEqual(["$defaults", "CEO Policy (AIDC): 外部に公開しない"]);
    // AIDC へのフック1つで、サンドボックスの外の実行もCEOに確認する。AIDC が答えなければ、サンドボックスの外の実行は断る
    const hooks = settings.hooks.PreToolUse as { matcher: string; hooks: { command: string; timeout?: number }[] }[];
    expect(hooks).toHaveLength(1);
    expect(hooks[0]?.matcher).toMatch(/^Bash\|/);
    expect(hooks[0]?.hooks[0]?.timeout).toBe(1920);
    expect(hooks[0]?.hooks[0]?.command).toContain(
      "/usr/bin/curl -s -m 1860 -H '@/d/run/a.hook' -H 'content-type: application/json' --data-binary @- 'http://127.0.0.1:1234/hook'; exit 0",
    );
    expect(hooks[0]?.hooks[0]?.command).toMatch(/dangerouslyDisableSandbox.*"permissionDecision":"deny"/);
    // AIDC へのフックがなければ、grep のフックで確認に回す
    const noHook = buildArgs({
      prompt: "x",
      cwd: "/w",
      tools: ["Bash"],
      sandbox: true,
      permissionPromptTool: "mcp__aidc__permission_prompt",
      askUnsandboxed: true,
    });
    const s1 = JSON.parse(noHook[noHook.indexOf("--settings") + 1] ?? "{}");
    expect(s1.hooks.PreToolUse[0].hooks[0].command).toMatch(/dangerouslyDisableSandbox.*"permissionDecision":"ask"/);
    // 確認の道具がなければ、サンドボックスの外へは出さない（いままでどおり）
    const plain = buildArgs({ prompt: "x", cwd: "/w", tools: ["Bash"], sandbox: true });
    const s2 = JSON.parse(plain[plain.indexOf("--settings") + 1] ?? "{}");
    expect(s2.sandbox.allowUnsandboxedCommands).toBe(false);
    expect(s2.hooks).toBeUndefined();
    expect(plain).toContain("--permission-prompts");
  });
});

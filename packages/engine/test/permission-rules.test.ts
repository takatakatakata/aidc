import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
import { learnMcpTools, notices, recordMcp, setCompanyTools } from "../src/claude-tools.ts";
import { searchHistory } from "../src/history.ts";
import {
  createProject,
  decide,
  Engine,
  permissionRules,
  queries,
  requestProject,
  savePermissionRules,
  setProjectFence,
  setProjectTrials,
  settingsOf,
  updateSettings,
} from "../src/index.ts";
import { answerOpConfirm, hookDecision, opConfirms, opRules, permissionPrompt } from "../src/op-confirm.ts";
import {
  commandUses,
  loosens,
  matchesAny,
  matchesPlain,
  outsideBins,
  type RuleTarget,
  rulesForRun,
  withoutTried,
} from "../src/permission-rules.ts";
import { managerPrompt, managerSystem, memberPrompt, memberSystem } from "../src/prompts.ts";
import { type Caller, callToolAsync, toolsOf } from "../src/tools.ts";
import { one, run } from "../src/util.ts";
import { TurnConnector } from "./turns.ts";

// 許可ルール（Q135）・サンドボックスの外で動かすコマンド（Q136）・標準で試す（Q137）

const PC = { desktop: true };
const company: RuleTarget = { scope: "company", id: "" };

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
    dataDir: mkdtempSync(join(tmpdir(), "aidc-rules-")),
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
  const save = (t: RuleTarget, rules: unknown, o = PC) =>
    savePermissionRules(ctx, t, { rules, version: permissionRules(db, t).version }, o);
  const project: RuleTarget = { scope: "project", id: pid };
  const employee: RuleTarget = { scope: "employee", id: task.assignee_id };
  const rules = (manual = false, extra: Partial<Parameters<typeof rulesForRun>[1]> = {}) =>
    rulesForRun(db, {
      employeeId: task.assignee_id,
      runId: task.run_id,
      manual,
      fence: "wide",
      external: "all",
      ...extra,
    });
  const caller = (manual = false): Caller =>
    ({
      employeeId: task.assignee_id,
      role: "member",
      runId: task.run_id,
      taskId: task.id,
      agentRunId: "ar-1",
      cwd: "/w",
      confirm: true,
      rules: rules(manual),
    }) as Caller;
  return { engine, agent, db, ctx, pid, task, save, project, employee, rules, caller };
}

const until = async (f: () => boolean) => {
  for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 5));
};
const parse = (s: string) => JSON.parse(s) as { behavior: string; message?: string };
const bash = (command: string) => ({ tool_name: "Bash", input: { command } });
const hook = (command: string, more = {}) => ({ tool_name: "Bash", tool_input: { command, ...more } });

describe("コマンドの見分け", () => {
  it("Claude Code と同じ書き方で見分け、つないだコマンドは1つずつ見る", () => {
    expect(matchesAny(["git push *"], "git push origin main")).toBe(true);
    expect(matchesAny(["git push *"], "git push")).toBe(true);
    expect(matchesAny(["git push *"], "git pushy")).toBe(false);
    expect(matchesAny(["git push:*"], "git push origin")).toBe(true);
    expect(matchesAny(["git push * main"], "git push origin main")).toBe(true);
    expect(matchesAny(["git push * main"], "git push origin dev")).toBe(false);
    expect(matchesAny(["git push *"], "cd a && git push origin main")).toBe(true);
    expect(matchesAny(["a.b *"], "axb c")).toBe(false);
  });
  it("通す側では、つないだコマンドや置き換えを含むものを当てない", () => {
    expect(matchesPlain(["git push *"], "git push origin main")).toBe(true);
    for (const c of ["git push && rm -rf x", "git push; ls", "git push $(cat a)", "git push `id`", "git push > a"])
      expect(matchesPlain(["git push *"], c)).toBe(false);
  });
});

describe("許可ルールの保存", () => {
  it("3つの所のルールを合わせて渡し、画面には合わせて効くほかの所のルールも示す", async () => {
    const { save, project, employee, rules, db } = await setup();
    save(company, [{ pattern: "gh repo delete *", action: "deny", outside: false }]);
    save(employee, [{ pattern: "git push *", action: "ask", outside: false }]);
    save(project, [{ pattern: "git push *", action: "allow", outside: true }]);
    expect(rules()).toEqual({
      allow: ["git push *"],
      ask: ["git push *"],
      deny: ["gh repo delete *"],
      outside: ["git push *"],
      promptOnly: [],
      unfenced: false,
      mcp: { allow: [], ask: [], deny: [] },
    });
    expect(permissionRules(db, project).others.map((o) => [o.scope, o.rules.length])).toEqual([
      ["company", 1],
      ["employee", 1],
    ]);
  });

  it("外部送信の制限があるときと、サンドボックスなしのときは、外で動かすコマンドを使わない", async () => {
    const { save, rules } = await setup();
    save(company, [{ pattern: "xcrun simctl *", action: "mode", outside: true }]);
    expect(rules().outside).toEqual(["xcrun simctl *"]);
    expect(rules(false, { external: "read" }).outside).toEqual([]);
    expect(rules(false, { fence: "none" }).outside).toEqual([]);
  });

  it("Manual では、外で動かすだけのコマンドをCEOの確認に回す（許可にしたものは回さない）", async () => {
    const { save, rules } = await setup();
    save(company, [
      { pattern: "xcrun simctl *", action: "mode", outside: true },
      { pattern: "axe *", action: "allow", outside: true },
      { pattern: "eas *", action: "ask", outside: true },
    ]);
    expect(rules(true).promptOnly).toEqual(["xcrun simctl *"]);
    expect(rules(false).promptOnly).toEqual([]);
  });

  it("形の誤りと、先に変えられた一覧への保存を断る", async () => {
    const { save, employee, ctx } = await setup();
    const rule = (over: object) => [{ pattern: "a *", action: "ask", outside: false, ...over }];
    expect(() => save(company, rule({ pattern: " " }))).toThrow("コマンドを入力");
    expect(() => save(company, rule({ pattern: "a\nb" }))).toThrow("1行");
    expect(() => save(company, rule({ action: "x" }))).toThrow("から選んで");
    expect(() => save(company, [...rule({}), ...rule({})])).toThrow("2つあります");
    expect(() => save(company, rule({ pattern: "*", outside: true }))).toThrow("コマンドの名前から");
    expect(() => save(company, rule({ action: "deny", outside: true }))).toThrow("禁止した");
    expect(() => save(employee, rule({ outside: true }))).toThrow("会社全体かプロジェクト");
    expect(() => savePermissionRules(ctx, company, { rules: rule({}), version: "old" }, PC)).toThrow();
    expect(() => save({ scope: "project", id: "なし" }, [])).toThrow("見つかりません");
  });

  it("PC のほかからは、制限を強める変更だけを受け付ける", async () => {
    const { save, db } = await setup();
    const phone = { desktop: false };
    save(company, [
      { pattern: "git push *", action: "ask", outside: true },
      { pattern: "ls *", action: "allow", outside: false },
    ]);
    expect(() => save(company, [{ pattern: "git push *", action: "allow", outside: true }], phone)).toThrow("PCで");
    // 「確認」を外すのは緩める変更、「許可」を外すのは強める変更
    expect(() => save(company, [{ pattern: "ls *", action: "allow", outside: false }], phone)).toThrow("PCで");
    save(company, [{ pattern: "git push *", action: "deny", outside: false }], phone);
    expect(permissionRules(db, company).rules).toEqual([{ pattern: "git push *", action: "deny", outside: false }]);
    expect(loosens([], [{ pattern: "a", action: "mode", outside: true }])).toBe(true);
  });
});

describe("「確認」のルールと「今後も許可」", () => {
  it("ルールの「確認」は毎回聞き、「今後も」では答えられない", async () => {
    const { save, ctx, db, caller } = await setup();
    // 先に「今後も許可」にしてあっても、あとから「確認」にすれば毎回聞く
    const first = permissionPrompt(ctx, caller(), bash("git push origin a"));
    await until(() => opConfirms(db).length === 1);
    const c1 = opConfirms(db)[0];
    if (!c1) throw new Error();
    expect(c1).toMatchObject({ byRule: false, unsandboxed: false });
    answerOpConfirm(ctx, c1.id, { version: c1.version, allow: true, scope: "project" });
    await first;
    save(company, [{ pattern: "git push *", action: "ask", outside: true }]);
    // フックは許可を返さない（返しても Claude Code は確認に回す）
    expect(await hookDecision(ctx, caller(), hook("git push origin a"))).toEqual({});
    const p = permissionPrompt(ctx, caller(), bash("git push origin a"));
    await until(() => opConfirms(db).some((x) => x.status === "open"));
    const c = opConfirms(db).find((x) => x.status === "open");
    if (!c) throw new Error();
    expect(c).toMatchObject({ byRule: true, unsandboxed: true, label: "サンドボックスの外でコマンドを実行する" });
    expect(() => answerOpConfirm(ctx, c.id, { version: c.version, allow: true, scope: "project" })).toThrow("毎回確認");
    answerOpConfirm(ctx, c.id, { version: c.version, allow: true, scope: "once" });
    expect(parse(await p).behavior).toBe("allow");
    // 次も聞く
    const again = permissionPrompt(ctx, caller(), bash("git push origin a"));
    await until(() => opConfirms(db).some((x) => x.status === "open"));
    expect(opConfirms(db).filter((x) => x.status === "open")).toHaveLength(1);
    await again;
  });

  it("待つ時間を過ぎてから許した「この1回」は、続きの同じ操作で通る", async () => {
    const { save, ctx, db, caller } = await setup();
    save(company, [{ pattern: "git push *", action: "ask", outside: false }]);
    expect(parse(await permissionPrompt(ctx, caller(), bash("git push"))).behavior).toBe("deny");
    const c = opConfirms(db)[0];
    if (!c) throw new Error();
    expect(c.status).toBe("paused");
    answerOpConfirm(ctx, c.id, { version: c.version, allow: true });
    expect(parse(await permissionPrompt(ctx, caller(), bash("git push"))).behavior).toBe("allow");
    expect(opConfirms(db)).toHaveLength(1);
  });

  it("フックが許可しても届いた確認は、「確認」のルールに当たったものとして聞く", async () => {
    const { save, ctx, db, caller } = await setup();
    const p0 = permissionPrompt(ctx, caller(), bash("FOO=1 tool x"));
    await until(() => opConfirms(db).length === 1);
    const c0 = opConfirms(db)[0];
    if (!c0) throw new Error();
    answerOpConfirm(ctx, c0.id, { version: c0.version, allow: true, scope: "project" });
    await p0;
    save(company, [{ pattern: "tool *", action: "ask", outside: false }]);
    const me = caller();
    expect(await hookDecision(ctx, me, hook("FOO=1 tool x"))).toMatchObject({
      hookSpecificOutput: { permissionDecision: "allow" },
    });
    void permissionPrompt(ctx, me, bash("FOO=1 tool x"));
    await until(() => opConfirms(db).some((x) => x.status === "open"));
    expect(opConfirms(db)[0]).toMatchObject({ status: "open", byRule: true });
  });

  it("サンドボックスの外の指定と「確認」のルールが重なっても、同じ操作を2回聞かない", async () => {
    const { save, ctx, db, caller } = await setup();
    save(company, [{ pattern: "brew *", action: "ask", outside: false }]);
    const me = caller();
    const input = { command: "brew install go", dangerouslyDisableSandbox: true };
    const h = hookDecision(ctx, me, { tool_name: "Bash", tool_input: input });
    await until(() => opConfirms(db).length === 1);
    const c = opConfirms(db)[0];
    if (!c) throw new Error();
    answerOpConfirm(ctx, c.id, { version: c.version, allow: true });
    expect(await h).toMatchObject({ hookSpecificOutput: { permissionDecision: "allow" } });
    expect(parse(await permissionPrompt(ctx, me, { tool_name: "Bash", input })).behavior).toBe("allow");
    expect(opConfirms(db)).toHaveLength(1);
  });

  it("「禁止」のコマンドは、CEOに聞かずに断る", async () => {
    const { save, ctx, db, caller } = await setup();
    save(company, [{ pattern: "gh repo delete *", action: "deny", outside: false }]);
    expect(
      await hookDecision(ctx, caller(), hook("gh repo delete a/b", { dangerouslyDisableSandbox: true })),
    ).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    expect(opConfirms(db)).toHaveLength(0);
  });

  it("Manual で確認に回したコマンドは「今後も」で省け、「許可」のルールに当たれば聞かない", async () => {
    const { save, ctx, db, caller } = await setup();
    save(company, [
      { pattern: "git push *", action: "mode", outside: true },
      { pattern: "git push origin dev", action: "allow", outside: false },
    ]);
    expect(parse(await permissionPrompt(ctx, caller(true), bash("git push origin dev"))).behavior).toBe("allow");
    expect(opConfirms(db)).toHaveLength(0);
    const p = permissionPrompt(ctx, caller(true), bash("git push origin x"));
    await until(() => opConfirms(db).length === 1);
    const c = opConfirms(db)[0];
    if (!c) throw new Error();
    expect(c).toMatchObject({ byRule: false, unsandboxed: true });
    answerOpConfirm(ctx, c.id, { version: c.version, allow: true, scope: "project" });
    await p;
    expect(await hookDecision(ctx, caller(true), hook("git push origin x"))).toEqual({});
    expect(parse(await permissionPrompt(ctx, caller(true), bash("git push origin x"))).behavior).toBe("allow");
    expect(opConfirms(db)).toHaveLength(1);
  });
});

describe("MCP の操作の許可ルール（M27 段階C）", () => {
  const mail = (tool: string, input: Record<string, unknown> = { to: "a" }) => ({
    tool_name: `mcp__claude_ai_Mail__${tool}`,
    input,
  });
  async function mcpSetup() {
    const t = await setup();
    recordMcp(t.ctx, [{ name: "claude.ai Mail", url: "https://mail.example.com" }, { name: "other" }]);
    setCompanyTools(t.ctx, { allowed: ["mcp:claude.ai Mail"], version: settingsOf(t.db).version });
    learnMcpTools(
      t.db,
      [{ name: "claude.ai Mail", status: "connected" }],
      ["mcp__claude_ai_Mail__send", "mcp__claude_ai_Mail__read"],
      [],
    );
    const saveMcp = (target: RuleTarget, mcp: unknown, o = PC) => {
      const now = permissionRules(t.db, target);
      savePermissionRules(t.ctx, target, { rules: now.rules, mcp, version: now.version }, o);
    };
    return { ...t, saveMcp };
  }
  const rule = (tool: string, action: string, server = "claude.ai Mail") => ({ server, tool, action });

  it("3つの所のルールを合わせて、Claude Code の書き方で渡す", async () => {
    const { db, saveMcp, save, project, employee, rules } = await mcpSetup();
    saveMcp(company, [rule("", "ask")]);
    saveMcp(employee, [rule("read", "allow")]);
    saveMcp(project, [rule("send", "deny")]);
    expect(rules().mcp).toEqual({
      allow: ["mcp__claude_ai_Mail__read"],
      ask: ["mcp__claude_ai_Mail"],
      deny: ["mcp__claude_ai_Mail__send"],
    });
    const view = permissionRules(db, project);
    expect(view.mcp).toEqual([rule("send", "deny")]);
    expect(view.others.map((o) => [o.scope, o.mcp])).toEqual([
      ["company", [rule("", "ask")]],
      ["employee", [rule("read", "allow")]],
    ]);
    // 会社全体で使わせている MCP だけを、覚えた操作の名前と一緒に並べる
    expect(view.servers).toEqual([{ name: "claude.ai Mail", connector: true, tools: ["read", "send"] }]);
    // コマンドだけを保存しても、MCP のルールは残る
    save(project, [{ pattern: "git push *", action: "ask", outside: false }]);
    expect(permissionRules(db, project).mcp).toEqual([rule("send", "deny")]);
    const h = searchHistory(db, { limit: 20 }).items.map((x) => x.summary);
    expect(h.join("\n")).toContain("MCP「claude.ai Mail」の send（禁止）");
  });

  it("全体の「許可」と、AIDC の道具のルールは受け付けない。スマホからは強める変更だけ", async () => {
    const { saveMcp } = await mcpSetup();
    expect(() => saveMcp(company, [rule("", "allow")])).toThrow("操作ごと");
    expect(() => saveMcp(company, [rule("x", "deny", "aidc")])).toThrow("AIDC");
    expect(() => saveMcp(company, [rule("a b", "deny")])).toThrow("操作を選んで");
    expect(() => saveMcp(company, [rule("send", "ask"), rule("send", "deny")])).toThrow("2つ");
    const phone = { desktop: false };
    saveMcp(company, [rule("send", "deny")], phone);
    expect(() => saveMcp(company, [rule("send", "ask")], phone)).toThrow("PC");
    expect(() => saveMcp(company, [], phone)).toThrow("PC");
    expect(() => saveMcp(company, [rule("send", "deny"), rule("read", "allow")], phone)).toThrow("PC");
  });

  it("「今後も許可」は操作ごとに効き、「この1回」は同じ内容だけに効く", async () => {
    const { ctx, db, caller, pid } = await mcpSetup();
    const p = permissionPrompt(ctx, caller(true), mail("send", { to: "a", body: "こんにちは" }));
    await until(() => opConfirms(db).length === 1);
    const c = opConfirms(db)[0];
    if (!c) throw new Error();
    expect(c).toMatchObject({
      label: "MCP「claude.ai Mail」の send を使う",
      detail: "to: a\nbody: こんにちは",
      byRule: false,
      unsandboxed: false,
    });
    answerOpConfirm(ctx, c.id, { version: c.version, allow: true, scope: "project" });
    expect(parse(await p).behavior).toBe("allow");
    expect(opRules(db, pid)[0]).toMatchObject({ label: "MCP「claude.ai Mail」の send", scope: "project" });
    // 渡す内容が違っても通る（フックでも確認でも）。ほかの操作は通らない
    const h = (tool: string) => hookDecision(ctx, caller(true), { ...mail(tool), tool_input: { to: "b" } });
    expect(await h("send")).toMatchObject({ hookSpecificOutput: { permissionDecision: "allow" } });
    expect(parse(await permissionPrompt(ctx, caller(true), mail("send", { to: "c" }))).behavior).toBe("allow");
    expect(await h("read")).toEqual({});
    expect(opConfirms(db)).toHaveLength(1);

    // 待つ時間を過ぎてから許した「この1回」は、続きの同じ内容だけで通る
    expect(parse(await permissionPrompt(ctx, caller(true), mail("read", { id: "1" }))).behavior).toBe("deny");
    const late = opConfirms(db).find((x) => x.status === "paused");
    if (!late) throw new Error();
    answerOpConfirm(ctx, late.id, { version: late.version, allow: true, scope: "once" });
    expect(parse(await permissionPrompt(ctx, caller(true), mail("read", { id: "2" }))).behavior).toBe("deny");
    expect(parse(await permissionPrompt(ctx, caller(true), mail("read", { id: "1" }))).behavior).toBe("allow");
  });

  it("「確認」のルールがあれば「今後も許可」より優先し、毎回聞く", async () => {
    const { ctx, db, caller, saveMcp } = await mcpSetup();
    const first = permissionPrompt(ctx, caller(true), mail("send"));
    await until(() => opConfirms(db).length === 1);
    const c = opConfirms(db)[0];
    if (!c) throw new Error();
    answerOpConfirm(ctx, c.id, { version: c.version, allow: true, scope: "project" });
    await first;
    saveMcp(company, [rule("", "ask")]);
    void permissionPrompt(ctx, caller(), mail("send"));
    await until(() => opConfirms(db).some((x) => x.status === "open"));
    const open = opConfirms(db).find((x) => x.status === "open");
    if (!open) throw new Error();
    expect(open.byRule).toBe(true);
    expect(() => answerOpConfirm(ctx, open.id, { version: open.version, allow: true, scope: "task" })).toThrow(
      "毎回確認",
    );
  });

  it("始まったあとで遅れてつながった許していない MCP は、使おうとした時点で断り、1回だけ知らせる", async () => {
    const { ctx, db, caller } = await mcpSetup();
    const me = { ...caller(), mcpExpected: ["claude.ai Mail", "plugin:demo:"] };
    const ask = (tool_name: string, extra = {}) => hookDecision(ctx, me, { tool_name, tool_input: {}, ...extra });
    const denied = { hookSpecificOutput: { permissionDecision: "deny" } };
    expect(await ask("mcp__claude_ai_Late__send")).toMatchObject(denied);
    expect(await ask("mcp__claude_ai_Late__send", { agent_type: "workflow-subagent" })).toMatchObject(denied);
    expect(JSON.parse(await permissionPrompt(ctx, me, { tool_name: "mcp__claude_ai_Late__send", input: {} }))).toEqual(
      expect.objectContaining({ behavior: "deny" }),
    );
    expect(opConfirms(db)).toEqual([]);
    expect(notices(db).filter((n) => n.kind === "mcp-new")).toHaveLength(1);
    // 許したものと、許したプラグインの中のものは、今までどおり権限モードに従う
    expect(await ask("mcp__claude_ai_Mail__read")).toEqual({});
    expect(await ask("mcp__plugin_demo_board__read")).toEqual({});
    // すべて許可なら、どれでも通す
    expect(await hookDecision(ctx, caller(), { tool_name: "mcp__claude_ai_Late__send", tool_input: {} })).toEqual({});
  });

  it("起動に渡し、使った操作を名前だけ記録する", async () => {
    const { db, engine, agent, saveMcp, project } = await mcpSetup();
    saveMcp(project, [rule("send", "ask"), rule("read", "allow")]);
    const real = agent.run.bind(agent);
    agent.run = async function* (req) {
      yield { kind: "tool", name: "mcp__claude_ai_Mail__search", input: { q: "SECRET" }, id: "x" } as never;
      yield* real(req);
    };
    await engine.step();
    const r = agent.requests.at(-1);
    expect(r?.permissionRules?.ask).toContain("mcp__claude_ai_Mail__send");
    expect(r?.permissionRules?.allow).toContain("mcp__claude_ai_Mail__read");
    const ops = searchHistory(db, { category: "operation", limit: 20 }).items;
    expect(ops.map((x) => x.summary)).toContain("MCP「claude.ai Mail」の search を使用");
    // 起動の知らせになかった操作も、使ったら覚える
    expect(permissionRules(db, project).servers.find((x) => x.name === "claude.ai Mail")?.tools).toContain("search");
    expect(JSON.stringify(db.prepare("SELECT * FROM history").all())).not.toContain("SECRET");
  });
});

describe("起動と標準で試す", () => {
  it("起動に、許可ルールと外で動かすコマンドを渡す", async () => {
    const { save, engine, agent, project } = await setup();
    save(company, [{ pattern: "xcrun simctl *", action: "mode", outside: true }]);
    save(project, [{ pattern: "git push *", action: "ask", outside: true }]);
    await engine.step();
    const r = agent.requests.at(-1);
    expect(r?.permissionRules?.ask).toContain("Bash(git push *)");
    expect(r?.outsideCommands).toEqual(["xcrun simctl *", "git push *"]);
  });

  it("「Cloudflare に公開」は組み立て済みのものを送る形と、前の版に戻す2つだけを外で動かし、選んだときだけ社員に公開のしかたを伝える", async () => {
    const { db, save, engine, agent, project, task, pid, ctx } = await setup();
    run(db, "UPDATE employees SET capabilities = ? WHERE id = ?", JSON.stringify(["command"]), task.assignee_id);
    setProjectFence(ctx, pid, "wide");
    const use = commandUses().find((u) => u.key === "cloudflare");
    const publish = use?.commands.filter((c) => !c.startsWith("npx cf workers deployments "));
    expect(publish?.every((c) => c.startsWith("npx cf ") && c.endsWith(" --prebuilt *"))).toBe(true);
    expect(use?.warning).toContain("ほかのアプリも上書き");
    expect(memberPrompt(db, task.id)).not.toContain("Cloudflare への公開は");
    save(
      project,
      use?.commands.map((pattern) => ({ pattern, action: "ask", outside: true })),
    );
    const text = memberPrompt(db, task.id);
    expect(text).toContain("Cloudflare への公開は、依頼に書かれているときだけ");
    expect(text).toContain("--temporary-account");
    expect(text).toContain("前の版に戻すのも、依頼に書かれているときだけ");
    await engine.step();
    const r = agent.requests.at(-1);
    expect(r?.outsideCommands).toEqual(use?.commands);
    expect(r?.permissionRules?.ask).toEqual(expect.arrayContaining(use?.commands.map((c) => `Bash(${c})`) ?? []));
    // 組み立てから行う形と、続きのない形
    expect(matchesPlain(use?.commands ?? [], "npx cf deploy")).toBe(false);
    expect(matchesPlain(use?.commands ?? [], "npx cf deploy --temporary-account")).toBe(false);
    expect(matchesPlain(use?.commands ?? [], "npx cf deploy --prebuilt")).toBe(true);
    // 前の版に戻す：記録を見ることと、版を選び直すことだけ。消すコマンドは中のまま
    const back = `npx cf workers deployments create --worker a --strategy percentage --versions '[{"version_id":"1","percentage":100}]'`;
    expect(matchesPlain(use?.commands ?? [], "npx cf workers deployments list --worker a")).toBe(true);
    expect(matchesPlain(use?.commands ?? [], back)).toBe(true);
    for (const c of [
      "workers delete a",
      "workers deployments delete 1",
      "workers versions delete 1",
      "previews delete a",
    ])
      expect(matchesPlain(use?.commands ?? [], `npx cf ${c}`)).toBe(false);
  });

  it("標準で試す道具は、権限を変えずに AIDC の道具と説明を渡さない。戻すと元に戻る", async () => {
    const { ctx, db, pid, task, save } = await setup();
    run(
      db,
      "UPDATE employees SET capabilities = ? WHERE id = ?",
      JSON.stringify(["command", "browser"]),
      task.assignee_id,
    );
    updateSettings(ctx, {
      values: { "access.capabilities": "web,command,browser" },
      version: settingsOf(db).version,
    });
    setProjectFence(ctx, pid, "wide");
    expect(memberPrompt(db, task.id)).not.toContain("【標準で試す】");
    save(
      company,
      commandUses()[0]?.commands.map((pattern) => ({ pattern, action: "ask", outside: true })),
    );
    setProjectTrials(ctx, pid, ["preview", "browser"]);
    expect(queries.project(db, pid)?.standardTrials).toEqual(["browser", "preview"]);
    const text = memberPrompt(db, task.id);
    expect(text).toContain("【標準で試す】");
    expect(text).toContain("Playwright");
    expect(text).toContain("file:// は開けない");
    expect(text).toContain("`git push *`");
    // GitHub：AIDC の道具はなく、用途をルールに足したときに、標準のコマンドのやり方を伝える（v0.168）
    expect(text).toContain("force push と main への直接の push は、依頼に書かれているときだけ");
    expect(text.split("【使える権限】")[1]?.split("\n")[1] ?? "").not.toContain("ブラウザ");
    expect(managerPrompt(db, task.run_id, "")).toContain("【標準で試す】");
    expect(() => setProjectTrials(ctx, pid, ["x"])).toThrow("試す道具");
    // iOS シミュレーター：用途をルールに足したときだけ、標準のコマンドのやり方を伝える（v0.168）。前の版の権限「ios」は読み飛ばす
    expect(text).not.toContain("axe init --print");
    run(db, "UPDATE employees SET capabilities = ? WHERE id = ?", '["command","browser","ios"]', task.assignee_id);
    const sim = commandUses().find((u) => u.key === "sim")?.commands ?? [];
    save(
      company,
      sim.map((pattern) => ({ pattern, action: "ask", outside: true })),
    );
    const ios = memberPrompt(db, task.id);
    expect(ios).toContain("axe init --print");
    expect(ios).toContain("初めからある端末は CEO のもの");
    expect(ios).toContain("expo-go-releases");
    expect(ios).not.toContain("iOS での確認（除いた権限）");
    // Expo に公開：AIDC のボタンはなく、用途を足したときに eas のやり方を伝える（v0.168）。前の版の「標準で試す」の expo は読み飛ばす
    expect(ios).not.toContain("eas update --skip-bundler");
    run(db, "UPDATE projects SET standard_trials = 'expo' WHERE id = ?", pid);
    expect(queries.project(db, pid)?.standardTrials).toEqual([]);
    save(company, [
      ...sim.map((pattern) => ({ pattern, action: "ask" as const, outside: true })),
      { pattern: "eas *", action: "ask", outside: true },
    ]);
    expect(memberPrompt(db, task.id)).toContain("eas update --skip-bundler");
    expect(memberPrompt(db, task.id)).toContain("依頼に書かれているときだけ、Expo のアプリを");
    // サンドボックスなしのプロジェクトでも、ルールにあれば伝える
    setProjectFence(ctx, pid, "none");
    expect(memberPrompt(db, task.id)).toContain("axe init --print");
    setProjectFence(ctx, pid, "wide");
    // Unity とゲームの画面：AIDC のスキルは渡らないので、画面の写し方まで渡す
    setProjectTrials(ctx, pid, ["unity"]);
    const game = memberPrompt(db, task.id);
    expect(game).toContain("EnterPlaymode");
    expect(game).toContain("--write-movie");
    // 文字数を数える・サーバーを止める：AIDC の道具はなく、標準のやり方を伝える（v0.168）
    const who = one<{ id: string; d: string; m: string }>(
      db,
      "SELECT t.assignee_id AS id, r.department_id AS d, p.manager_id AS m FROM tasks t JOIN project_runs r ON r.id = t.run_id JOIN departments p ON p.id = r.department_id WHERE t.id = ?",
      task.id,
    );
    const small = memberPrompt(db, task.id);
    expect(small).toContain("TaskStop に、裏で動かしたときに返った ID");
    for (const [f, id] of [
      [memberSystem, who?.id],
      [managerSystem, who?.m],
    ] as const) {
      const text = f(db, id ?? "", who?.d ?? "").text;
      expect(text).toContain("LC_ALL=en_US.UTF-8 wc -m");
      expect(text).toContain("tr -d '\\n'");
    }
    // プレビュー：ブラウザで開くアプリは launch.json に書き、iPhone のアプリを添える口だけを残す
    setProjectTrials(ctx, pid, ["preview"]);
    expect(memberPrompt(db, task.id)).toContain('"runtimeExecutable":"npm"');
    const boss = managerSystem(db, who?.m ?? "", who?.d ?? "", ["preview"]).text;
    expect(boss).toContain("開くフォルダ（絶対パス）と launch.json の name");
    expect(boss).toContain("を起動して、ブラウザの欄で開いて");
    expect(boss).not.toContain("server に始めるコマンドを添えます");
    expect(managerSystem(db, who?.m ?? "", who?.d ?? "").text).toContain("server に始めるコマンドを添えます");
    const chief = { agentRunId: "", employeeId: who?.m ?? "", runId: task.run_id, role: "manager" } as Caller;
    const launch = (c: Caller) => toolsOf(c).find((x) => x.name === "set_launch")?.description;
    expect(launch(chief)).toContain("プレビュー");
    expect(launch({ ...chief, tried: ["preview"] })).toContain(".claude/launch.json");
    expect(
      await callToolAsync(ctx, { ...chief, tried: ["preview"] }, "set_launch", {
        items: [{ title: "a", folder: ".", device: "pc" }],
      }),
    ).toMatchObject({ isError: true, text: expect.stringContaining(".claude/launch.json") });
    // 実機：組み立てと端末のコマンドを社員が使い、iPhone のアプリは添えない
    setProjectTrials(ctx, pid, ["device"]);
    expect(memberPrompt(db, task.id)).toContain("xcrun devicectl device install app");
    const phone = managerSystem(db, who?.m ?? "", who?.d ?? "", ["device"]).text;
    expect(phone).toContain("メンバーが xcodebuild と xcrun devicectl で行います");
    expect(phone).not.toContain("その場所を set_launch の kind ios で添えます");
    expect(launch({ ...chief, tried: ["device"] })).toContain("プレビュー");
    expect(launch({ ...chief, tried: ["preview", "device"] })).toBeUndefined();
    expect(
      await callToolAsync(ctx, { ...chief, tried: ["device"] }, "set_launch", {
        items: [{ title: "a", folder: "a.xcodeproj", kind: "ios" }],
      }),
    ).toMatchObject({ isError: true, text: expect.stringContaining("devicectl") });
    // この Mac にあるものだけを用途に出す
    const keys = (b?: Parameters<typeof commandUses>[0]) => commandUses(b).map((u) => u.key);
    expect(keys()).not.toContain("unity");
    expect(keys({ godot: "/A/Godot" })).toContain("godot");
    // 待ち受けの見張りから外すのは、場所まで書いたコマンドの本体だけ
    expect(outsideBins(["/bin/ls *", "git push *", "/bin/* *", "/none/Unity *"])).toEqual(["/bin/ls"]);
    expect(commandUses({ unity: "/A/Unity" }).find((u) => u.key === "unity")?.commands).toEqual(["/A/Unity *"]);
    setProjectTrials(ctx, pid, []);
    expect(memberPrompt(db, task.id)).not.toContain("【標準で試す】");
    expect(withoutTried(["browser"], ["browser", "command"])).toEqual(["command"]);
  });
});

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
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
import { answerOpConfirm, hookDecision, opConfirms, permissionPrompt } from "../src/op-confirm.ts";
import {
  commandUses,
  loosens,
  matchesAny,
  matchesPlain,
  type RuleTarget,
  rulesForRun,
  withoutTried,
} from "../src/permission-rules.ts";
import { managerPrompt, memberPrompt } from "../src/prompts.ts";
import type { Caller } from "../src/tools.ts";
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

  it("標準で試す道具は、権限を変えずに AIDC の道具と説明を渡さない。戻すと元に戻る", async () => {
    const { ctx, db, pid, task, save } = await setup();
    run(
      db,
      "UPDATE employees SET capabilities = ? WHERE id = ?",
      JSON.stringify(["command", "browser"]),
      task.assignee_id,
    );
    updateSettings(ctx, {
      values: { "access.capabilities": "web,command,browser,ios,github" },
      version: settingsOf(db).version,
    });
    setProjectFence(ctx, pid, "wide");
    expect(memberPrompt(db, task.id)).not.toContain("【標準で試す】");
    save(
      company,
      commandUses()[0]?.commands.map((pattern) => ({ pattern, action: "ask", outside: true })),
    );
    setProjectTrials(ctx, pid, ["browser", "github"]);
    expect(queries.project(db, pid)?.standardTrials).toEqual(["github", "browser"]);
    const text = memberPrompt(db, task.id);
    expect(text).toContain("【標準で試す】");
    expect(text).toContain("Playwright");
    expect(text).toContain("`git push *`");
    expect(text.split("【使える権限】")[1]?.split("\n")[1] ?? "").not.toContain("ブラウザ");
    expect(managerPrompt(db, task.run_id, "")).toContain("【標準で試す】");
    expect(() => setProjectTrials(ctx, pid, ["x"])).toThrow("試す道具");
    setProjectTrials(ctx, pid, []);
    expect(memberPrompt(db, task.id)).not.toContain("【標準で試す】");
    expect(withoutTried(["github"], ["github:a/b:read", "command"] as never)).toEqual(["command"]);
  });
});

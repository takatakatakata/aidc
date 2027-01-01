import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OpConfirm } from "@aidc/shared";
import { openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
import { harmless, irreversible, splitCommand, wideOf } from "../src/command-parts.ts";
import {
  createProject,
  decide,
  Engine,
  permissionRules,
  queries,
  requestProject,
  savePermissionRules,
  settingsOf,
  updateSettings,
} from "../src/index.ts";
import { answerOpConfirm, hookDecision, opConfirms, opRules, permissionPrompt } from "../src/op-confirm.ts";
import { type RuleTarget, rulesForRun } from "../src/permission-rules.ts";
import type { RuleAnswer } from "../src/rule-offer.ts";
import type { Caller } from "../src/tools.ts";
import { one, run } from "../src/util.ts";
import { TurnConnector } from "./turns.ts";

// 権限プロンプトに答えながら、許可ルールに足す・「確認」を「許可」に変える（Q135 (4)(7)、M28 段階B）

describe("コマンドの分け方", () => {
  it("つないだコマンドを1つずつに分け、読み違えうる書き方は分けない", () => {
    expect(splitCommand("npm run build && npm test")).toEqual(["npm run build", "npm test"]);
    expect(splitCommand('git push origin a 2>&1 | tail -5; echo "終了 $?"')).toEqual([
      "git push origin a",
      "tail -5",
      'echo "終了 $?"',
    ]);
    // 引用符の中の記号では分けない
    expect(splitCommand("git commit -m 'a && b; c'")).toEqual(["git commit -m 'a && b; c'"]);
    expect(splitCommand('python3 -c "print(1)" >/dev/null')).toEqual(['python3 -c "print(1)"']);
    for (const c of [
      "git push $(cat x)",
      "git push `cat x`",
      "echo $HOME",
      'echo "$HOME"',
      "git push > a.txt",
      "sleep 1 & git push",
      "(git push)",
      "git push\nrm -rf a",
      "git push 'a",
      "git push a\\ b",
      "git push &&",
      "&& git push",
      "git push # a",
      "",
    ])
      expect(splitCommand(c), c).toBeUndefined();
  });

  it("「ここまで同じコマンド」の候補は、道具と操作の組まで。何でも実行できるものと消すものでは出さない", () => {
    expect(wideOf("git push origin main").wide).toBe("git push *");
    expect(wideOf("npm run build").wide).toBe("npm run *");
    expect(wideOf("./gradlew assembleDebug --info").wide).toBe("./gradlew assembleDebug *");
    expect(wideOf("gh pr create --title x").wide).toBe("gh pr create *");
    for (const c of [
      'bash -c "git push"',
      "/bin/sh x.sh",
      'python3 -c "print(1)"',
      "node -e 1",
      "npx cf deploy",
      "sudo ls",
      "npm exec x",
      "docker run x",
      "git config alias.x y",
      "gh api repos",
      "find . -delete",
    ])
      expect(wideOf(c), c).toEqual({ wide: null, why: "runs" });
    for (const c of ["rm -rf dist", "git clean -fd", "gh repo delete a/b", "npm uninstall x"])
      expect(wideOf(c), c).toEqual({ wide: null, why: "deletes" });
    for (const c of ["cat a.txt", "ls -la", "git -C x push", "FOO=1 npm run a", "make", "gh pr"])
      expect(wideOf(c), c).toEqual({ wide: null, why: "" });
  });

  it("取り消せない操作を見分ける。説明の文の中の言葉では判断しない", () => {
    for (const c of [
      "git push origin a",
      "npx cf deploy --prebuilt",
      "npm publish",
      "npm run deploy:prod",
      "gh pr create --title a",
      "rm a",
      "curl -X POST https://example.com",
    ])
      expect(irreversible(c), c).toBe(true);
    for (const c of [
      "npm run build",
      "gh pr view 1",
      'git commit -m "delete a"',
      "brew install go",
      "curl https://a.example",
    ])
      expect(irreversible(c), c).toBe(false);
  });

  it("ルールが要らないのは、文字を出す・結果を切り取る・作業フォルダの中の移動だけ", () => {
    for (const c of ["echo a", "tail -5", "head -n 20", "cd src", "cd /w/src"]) expect(harmless(c, "/w"), c).toBe(true);
    for (const c of ["tail /etc/passwd", "cd ..", "cd /etc", "cd src/../..", "cat a", "cd ~"])
      expect(harmless(c, "/w"), c).toBe(false);
  });
});

const PC = { desktop: true };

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
    dataDir: mkdtempSync(join(tmpdir(), "aidc-offer-")),
    replayScenario: "t",
    manual: true,
  });
  const db = store.db;
  const ctx = Object.assign(engine.ctx, { opWaitMs: 3000 });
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
  const project: RuleTarget = { scope: "project", id: pid };
  const employee: RuleTarget = { scope: "employee", id: task.assignee_id };
  const save = (t: RuleTarget, rules: unknown) =>
    savePermissionRules(ctx, t, { rules, version: permissionRules(db, t).version }, PC);
  const list = (t: RuleTarget) => permissionRules(db, t).rules;
  const caller = (fence: "wide" | "none" = "wide"): Caller =>
    ({
      employeeId: task.assignee_id,
      role: "member",
      runId: task.run_id,
      taskId: task.id,
      agentRunId: "ar-1",
      cwd: "/w",
      confirm: true,
      rules: rulesForRun(db, {
        employeeId: task.assignee_id,
        runId: task.run_id,
        manual: false,
        fence,
        external: "all",
      }),
    }) as Caller;
  const input = (command: string, out = true) => ({ command, ...(out && { dangerouslyDisableSandbox: true }) });
  /** フックに問い合わせ、確認が届いたら c を、届かずに決まったら undefined を返す */
  const ask = async (me: Caller, command: string, out = true) => {
    const had = new Set(opConfirms(db).map((x) => x.id));
    const done = hookDecision(ctx, me, { tool_name: "Bash", tool_input: input(command, out) });
    let settled = false;
    void done.then(() => {
      settled = true;
    });
    const fresh = () => opConfirms(db).find((x) => !had.has(x.id));
    for (let i = 0; i < 100 && !settled && !fresh(); i++) await new Promise((r) => setTimeout(r, 2));
    return { c: fresh() as OpConfirm, done };
  };
  const prompt = (me: Caller, command: string, out = true) =>
    permissionPrompt(ctx, me, { tool_name: "Bash", input: input(command, out) });
  return { db, ctx, pid, task, project, employee, save, list, caller, ask, prompt };
}

const allowed = { hookSpecificOutput: { permissionDecision: "allow" } };

describe("許可ルールに追加", () => {
  it("許可と一緒にプロジェクトのルールが入り、動いている社員にもすぐ効く。次の起動にも渡る", async () => {
    const t = await setup();
    const me = t.caller();
    const { c, done } = await t.ask(me, "git push origin a");
    expect(c.offer).toEqual({
      parts: [{ command: "git push origin a", wide: "git push *", why: "", irreversible: true }],
      outside: true,
      asks: [],
      canAllow: false,
    });
    const rule: RuleAnswer = {
      kind: "add",
      to: "project",
      rules: [{ command: "git push origin a", pattern: "git push *" }],
    };
    // 外で動くコマンドは、社員ごとには決められない。答えも残らない
    expect(() =>
      answerOpConfirm(t.ctx, c.id, { version: c.version, allow: true, rule: { ...rule, to: "employee" } }),
    ).toThrow("社員ごとには");
    expect(opConfirms(t.db)[0]?.status).toBe("open");
    const after = answerOpConfirm(t.ctx, c.id, { version: c.version, allow: true, rule });
    expect(after).toMatchObject({ status: "allowed", ruleText: "git push * を許可ルールに追加", offer: null });
    expect(await done).toMatchObject(allowed);
    expect(t.list(t.project)).toEqual([{ pattern: "git push *", action: "allow", outside: true }]);
    // 「今後も許可」の一覧には入れない（許可ルールの一覧で外す）
    expect(opRules(t.db, t.pid)).toEqual([]);
    for (const who of [me, t.caller()]) {
      const r = await t.ask(who, "git push origin b 2>&1 | tail -5");
      expect(r.c).toBeUndefined();
      expect(await r.done).toMatchObject(allowed);
    }
    expect(t.caller().rules).toMatchObject({ allow: ["git push *"], outside: ["git push *"] });
    // 別のコマンドをつなぐと、確認が届く
    const other = await t.ask(t.caller(), "git push origin b && curl https://example.com");
    expect(other.c.offer?.parts.map((p) => p.command)).toEqual(["curl https://example.com"]);
    answerOpConfirm(t.ctx, other.c.id, { version: other.c.version, allow: false });
    await other.done;
    // ルールを外せば、また確認が届く
    t.save(t.project, []);
    const again = await t.ask(t.caller(), "git push origin b");
    expect(again.c.status).toBe("open");
    answerOpConfirm(t.ctx, again.c.id, { version: again.c.version, allow: false });
    await again.done;
  });

  it("直した形は、届いたコマンドに当たるものだけを受け付ける", async () => {
    const t = await setup();
    const { c, done } = await t.ask(t.caller(), "git push origin a");
    const add = (pattern: string) =>
      answerOpConfirm(t.ctx, c.id, {
        version: c.version,
        allow: true,
        rule: { kind: "add", to: "project", rules: [{ command: "git push origin a", pattern }] },
      });
    expect(() => add("")).toThrow("入力してください");
    expect(() => add("git pull *")).toThrow("今回のコマンドに当たる形");
    expect(() => add("* origin a")).toThrow("名前から");
    expect(() => add("g* origin a")).toThrow("名前から");
    add("git push origin *");
    await done;
    expect(t.list(t.project)[0]?.pattern).toBe("git push origin *");
    const sh = await t.ask(t.caller(), 'bash -c "make"');
    expect(() =>
      answerOpConfirm(t.ctx, sh.c.id, {
        version: sh.c.version,
        allow: true,
        rule: { kind: "add", to: "project", rules: [{ command: 'bash -c "make"', pattern: "bash *" }] },
      }),
    ).toThrow("このコマンドだけ");
    answerOpConfirm(t.ctx, sh.c.id, { version: sh.c.version, allow: false });
    await sh.done;
  });

  it("サンドボックスなしでは社員だけにも足せ、つないだコマンドは選んだ部分だけを足す", async () => {
    const t = await setup();
    run(t.db, "UPDATE projects SET fence = 'none' WHERE id = ?", t.pid);
    const me = t.caller("none");
    const p = t.prompt(me, "npm run build && npm test && echo ok", false);
    const c = opConfirms(t.db)[0];
    if (!c) throw new Error();
    expect(c.offer).toMatchObject({ outside: false, parts: [{ wide: "npm run *" }, { command: "npm test" }] });
    answerOpConfirm(t.ctx, c.id, {
      version: c.version,
      allow: true,
      rule: { kind: "add", to: "employee", rules: [{ command: "npm run build", pattern: "npm run *" }] },
    });
    expect(JSON.parse(await p).behavior).toBe("allow");
    expect(t.list(t.employee)).toEqual([{ pattern: "npm run *", action: "allow", outside: false }]);
    expect(t.list(t.project)).toEqual([]);
    // 起動のあとに足したルールは、Claude Code に渡っていないのでフックで通す
    expect((await t.ask(me, "npm run lint", false)).c).toBeUndefined();
    expect(await hookDecision(t.ctx, me, { tool_name: "Bash", tool_input: { command: "npm run lint" } })).toMatchObject(
      allowed,
    );
    // サンドボックスなしなら、外の指定が付いていても同じルールで通る
    expect(await (await t.ask(t.caller("none"), "npm run lint")).done).toMatchObject(allowed);
  });

  it("ルールにできない確認では選べない（変数を含む・通信先だけを足す・伏せた・外部送信の制限）", async () => {
    const t = await setup();
    const one1 = async (me: Caller, toolInput: Record<string, unknown>) => {
      const p = permissionPrompt(t.ctx, me, { tool_name: "Bash", input: toolInput });
      const c = opConfirms(t.db).find((x) => x.status === "open");
      if (!c) throw new Error();
      const offer = c.offer;
      answerOpConfirm(t.ctx, c.id, { version: c.version, allow: false });
      await p;
      return offer;
    };
    const out = { dangerouslyDisableSandbox: true };
    expect(await one1(t.caller(), { command: "git push $X", ...out })).toBeNull();
    expect(await one1(t.caller(), { command: "npm ci", allowed_domains: ["a.example"] })).toBeNull();
    expect(await one1(t.caller(), { command: "npm ci", ...out })).not.toBeNull();
    const external = (v: string) =>
      updateSettings(t.ctx, { values: { "access.external": v }, version: settingsOf(t.db).version });
    external("read");
    expect(await one1(t.caller(), { command: "npm ci", ...out })).toBeNull();
    external("all");
    const p = t.prompt(t.caller(), "git push origin a");
    run(t.db, "UPDATE op_confirms SET detail = 'git push ***' WHERE status = 'open'");
    const c = opConfirms(t.db).find((x) => x.status === "open");
    expect(c?.offer).toBeNull();
    expect(() =>
      answerOpConfirm(t.ctx, c?.id ?? "", {
        version: c?.version ?? 0,
        allow: true,
        rule: { kind: "add", to: "project", rules: [{ command: "git push ***", pattern: "git push *" }] },
      }),
    ).toThrow();
    answerOpConfirm(t.ctx, c?.id ?? "", { version: c?.version ?? 0, allow: false });
    await p;
  });

  it("作業を区切ったあとの答えでも、ルールが入り、続きの同じ操作が通る", async () => {
    const t = await setup();
    t.ctx.opWaitMs = 20;
    await t.prompt(t.caller(), "brew install go");
    const c = opConfirms(t.db)[0];
    if (!c) throw new Error();
    expect(c).toMatchObject({ status: "paused", offer: { parts: [{ wide: "brew install *", irreversible: false }] } });
    answerOpConfirm(t.ctx, c.id, {
      version: c.version,
      allow: true,
      rule: { kind: "add", to: "project", rules: [{ command: "brew install go", pattern: "brew install *" }] },
    });
    for (const x of ["brew install go", "brew install jq"])
      expect(await (await t.ask(t.caller(), x)).done).toMatchObject(allowed);
  });
});

describe("「確認」のルールを「許可」に変える", () => {
  it("プロジェクトと社員のルールを変え、次から確認しない", async () => {
    const t = await setup();
    t.save(t.project, [
      { pattern: "npx cf deploy --prebuilt *", action: "ask", outside: true },
      { pattern: "gh *", action: "ask", outside: false },
    ]);
    const me = t.caller();
    const command = "npx cf deploy --prebuilt --message x";
    const p = t.prompt(me, command, false);
    const c = opConfirms(t.db)[0];
    if (!c) throw new Error();
    expect(c).toMatchObject({
      byRule: true,
      offer: { asks: [{ scope: "project", pattern: "npx cf deploy --prebuilt *" }], canAllow: true, parts: [] },
    });
    const after = answerOpConfirm(t.ctx, c.id, { version: c.version, allow: true, rule: { kind: "allow" } });
    expect(after.ruleText).toBe("npx cf deploy --prebuilt * を「許可」に変更");
    expect(JSON.parse(await p).behavior).toBe("allow");
    expect(t.list(t.project)).toEqual([
      { pattern: "npx cf deploy --prebuilt *", action: "allow", outside: true },
      { pattern: "gh *", action: "ask", outside: false },
    ]);
    // 動いている Claude Code は古い「確認」のまま確認に回すので、AIDC が通す
    expect(JSON.parse(await t.prompt(me, command, false)).behavior).toBe("allow");
    expect(JSON.parse(await t.prompt(t.caller(), command, false)).behavior).toBe("allow");
    expect(opConfirms(t.db)).toHaveLength(1);
  });

  it("会社全体のルールと、外で動かす指定を足せない社員のルールは、ここでは変えない", async () => {
    const t = await setup();
    const check = async (out: boolean) => {
      const p = t.prompt(t.caller(), "brew install go", out);
      const c = opConfirms(t.db).find((x) => x.status === "open");
      if (!c) throw new Error();
      expect(c.byRule).toBe(true);
      expect(() =>
        answerOpConfirm(t.ctx, c.id, { version: c.version, allow: true, rule: { kind: "allow" } }),
      ).toThrow();
      answerOpConfirm(t.ctx, c.id, { version: c.version, allow: true });
      await p;
      return c.offer;
    };
    t.save({ scope: "company", id: "" }, [{ pattern: "brew *", action: "ask", outside: false }]);
    expect(await check(false)).toMatchObject({ canAllow: false, asks: [{ scope: "company" }] });
    t.save({ scope: "company", id: "" }, []);
    t.save(t.employee, [{ pattern: "brew *", action: "ask", outside: false }]);
    expect(await check(true)).toMatchObject({ canAllow: false, asks: [{ scope: "employee" }] });
  });
});

import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { agentSetupState } from "@aidc/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type AgentEvent,
  buildArgs,
  buildEnv,
  ClaudeCodeConnector,
  DEFAULT_TOOLS,
  describeStatus,
  HOOK_TOOLS,
  isClaudeProcess,
  NOT_LOGGED_IN_MESSAGE,
  parseAuthStatus,
} from "../src/index.ts";

const fake = fileURLToPath(new URL("./fake-claude.mjs", import.meta.url));
const collect = async (it: AsyncIterable<AgentEvent>) => {
  const out: AgentEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
};
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("buildArgs", () => {
  it("許可ルールと、サンドボックスの外で動かすコマンドを Claude Code の設定で渡す（Q135・Q136）", () => {
    const settings = (r: object) => {
      const args = buildArgs({ prompt: "x", cwd: "/w", ...r });
      return JSON.parse(args[args.indexOf("--settings") + 1] ?? "{}");
    };
    const rules = { allow: [], ask: ["Bash(git push *)"], deny: ["Bash(gh repo delete *)"] };
    const on = settings({ sandbox: true, permissionRules: rules, outsideCommands: ["git push *"] });
    expect(on.sandbox.excludedCommands).toEqual(["git push *"]);
    expect(on.permissions).toEqual({
      ask: ["Bash(git push *)"],
      // 外で動く git が、社員の書いたフックや設定を外で動かさないようにする
      deny: ["Bash(gh repo delete *)", "Edit(//w/**/.git/hooks/**)", "Edit(//w/**/.git/config)"],
    });
    const off = settings({ permissionRules: rules, outsideCommands: ["git push *"] });
    expect(off.sandbox).toBeUndefined();
    expect(off.permissions.deny).toEqual(["Bash(gh repo delete *)"]);
    expect(settings({ sandbox: true, permissionRules: { allow: [], ask: [], deny: [] } }).permissions).toBeUndefined();
  });

  it("指示文を引数に入れず、利用者の設定を混ぜず、既定では Bash を渡さない", () => {
    const args = buildArgs({ prompt: "秘密の指示", cwd: "/tmp" });
    expect(args).not.toContain("秘密の指示");
    expect(args).not.toContain("--bare");
    expect(args).toEqual(expect.arrayContaining(["-p", "--output-format", "stream-json", "--verbose"]));
    expect(args.slice(args.indexOf("--setting-sources"), args.indexOf("--setting-sources") + 2)).toEqual([
      "--setting-sources",
      "",
    ]);
    expect(args).toContain("--disable-slash-commands");
    expect(args).toContain("--strict-mcp-config");
    expect(args[args.indexOf("--tools") + 1]).toBe(DEFAULT_TOOLS.join(","));
    expect(DEFAULT_TOOLS).not.toContain("Bash");
    // 許可の確認を答える相手がいなければ、確認が要る操作は自動で拒否する
    expect(args[args.indexOf("--permission-prompts") + 1]).toBe("none");
  });

  it("再開と新しいセッションのIDを使い分ける", () => {
    const resume = buildArgs({ prompt: "x", cwd: "/tmp", sessionId: "s1", newSessionId: "s2" });
    expect(resume[resume.indexOf("--resume") + 1]).toBe("s1");
    expect(resume).not.toContain("--session-id");
    const fresh = buildArgs({ prompt: "x", cwd: "/tmp", newSessionId: "s2" });
    expect(fresh[fresh.indexOf("--session-id") + 1]).toBe("s2");
  });

  it("許可の確認を AIDC の道具に任せ、Bash を渡すときは sandbox を有効にする", () => {
    const args = buildArgs({
      prompt: "x",
      cwd: "/tmp",
      tools: ["Bash", "Read"],
      permissionPromptTool: "mcp__aidc__approve",
      sandbox: true,
      model: "haiku",
      effort: "low",
    });
    expect(args[args.indexOf("--permission-prompt-tool") + 1]).toBe("mcp__aidc__approve");
    expect(args).not.toContain("--permission-prompts");
    expect(JSON.parse(args[args.indexOf("--settings") + 1] ?? "{}")).toMatchObject({ sandbox: { enabled: true } });
    expect(args[args.indexOf("--model") + 1]).toBe("haiku");
    expect(args[args.indexOf("--effort") + 1]).toBe("low");
  });

  it("書き込み先を渡すと、acceptEdits をやめて場所の中だけを許し、Bash には場所の外を書かせない（M13 段階C）", () => {
    const args = buildArgs({
      prompt: "x",
      cwd: "/w",
      tools: ["Bash", "Write"],
      allowedTools: ["mcp__aidc__submit_report"],
      permissionMode: "acceptEdits",
      sandbox: true,
      writeArea: ["/w/src/ui/", "/w/index.html"],
      denyWrite: ["/w/src/store", "/w/README.md"],
    });
    expect(args).not.toContain("--permission-mode");
    expect(args[args.indexOf("--allowedTools") + 1]).toBe(
      "mcp__aidc__submit_report,Bash,Edit(//w/src/ui),Edit(//w/src/ui/**),Edit(//w/index.html),Edit(//w/index.html/**)",
    );
    expect(JSON.parse(args[args.indexOf("--settings") + 1] ?? "{}")).toMatchObject({
      sandbox: { enabled: true, filesystem: { denyWrite: ["/w/src/store", "/w/README.md"] } },
    });
    expect(args).not.toContain("--disallowedTools");
    // 場所がなければ、これまでどおり acceptEdits
    const plain = buildArgs({ prompt: "x", cwd: "/w", permissionMode: "acceptEdits" });
    expect(plain[plain.indexOf("--permission-mode") + 1]).toBe("acceptEdits");
  });
});

describe("UltraCode（Q127）", () => {
  const settingsOf = (args: string[]) => JSON.parse(args[args.indexOf("--settings") + 1] ?? "{}");
  const base = {
    prompt: "x",
    cwd: "/w",
    tools: ["Read", "Write", "Edit", "Glob", "Grep"],
    allowedTools: ["mcp__aidc__submit_report"],
  };

  it("workflow を渡すと、Workflow の道具を確認なしで使わせ、UltraCode を有効にし、同時に動く数を抑える", () => {
    const request = {
      ...base,
      effort: "high" as const,
      workflow: { sizeGuideline: "small" as const, maxConcurrentAgents: 4 },
    };
    const args = buildArgs(request);
    expect(args[args.indexOf("--tools") + 1]).toBe("Read,Write,Edit,Glob,Grep,Workflow");
    expect(args[args.indexOf("--allowedTools") + 1]).toBe("mcp__aidc__submit_report,Workflow");
    // Agent は渡さない（メンバーへの依頼は AIDC が起動する）
    expect(args[args.indexOf("--tools") + 1]).not.toMatch(/Agent/);
    expect(settingsOf(args)).toEqual({
      autoMemoryEnabled: false,
      ultracode: true,
      enableWorkflows: true,
      workflowSizeGuideline: "small",
    });
    // effort は社員の値のまま（--effort ultracode は使わない）
    expect(args[args.indexOf("--effort") + 1]).toBe("high");
    expect(buildEnv(request)).toEqual({ CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS: "4" });
    // 他の環境変数と合わせて渡す
    expect(buildEnv({ ...request, env: { GIT_AUTHOR_NAME: "美咲" } })).toEqual({
      GIT_AUTHOR_NAME: "美咲",
      CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS: "4",
    });
    // MCP を渡すときは、つながるのを待ってから始めさせる。渡さなければ何も足さない
    expect(buildEnv({ ...base, claudeTools: { pluginDirs: [], skills: false, mcp: { denied: [] } } })).toEqual({
      MCP_CONNECTION_NONBLOCKING: "0",
    });
    expect(buildEnv({ ...base, claudeTools: { pluginDirs: [], skills: true } })).toBeUndefined();
  });

  it("規模の目安と同時に動く数をそのまま渡し、Workflow を二重に足さない", () => {
    const args = buildArgs({
      ...base,
      tools: ["Read", "Workflow"],
      allowedTools: ["Workflow"],
      workflow: { sizeGuideline: "large", maxConcurrentAgents: 16 },
    });
    expect(args[args.indexOf("--tools") + 1]).toBe("Read,Workflow");
    expect(args[args.indexOf("--allowedTools") + 1]).toBe("Workflow");
    expect(settingsOf(args).workflowSizeGuideline).toBe("large");
    expect(
      buildEnv({ ...base, workflow: { sizeGuideline: "large", maxConcurrentAgents: 16 } })
        ?.CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS,
    ).toBe("16");
  });

  it("workflow を渡すと、AIDC へのフックを AIDC の道具にも掛ける（サブエージェントからの呼び出しを断るため）", () => {
    const hooked = { ...base, hookCommand: "curl x" };
    const matcher = (args: string[]) =>
      (settingsOf(args).hooks as { PreToolUse: { matcher: string }[] }).PreToolUse[0]?.matcher;
    expect(matcher(buildArgs({ ...hooked, workflow: { sizeGuideline: "small", maxConcurrentAgents: 4 } }))).toBe(
      `${HOOK_TOOLS}|mcp__aidc__.*`,
    );
    expect(matcher(buildArgs(hooked))).toBe(HOOK_TOOLS);
  });

  it("workflow を渡さなければ、Workflow も UltraCode の設定も環境変数も足さない", () => {
    const args = buildArgs(base);
    expect(args[args.indexOf("--tools") + 1]).toBe("Read,Write,Edit,Glob,Grep");
    expect(args[args.indexOf("--allowedTools") + 1]).toBe("mcp__aidc__submit_report");
    expect(settingsOf(args)).toEqual({ autoMemoryEnabled: false });
    expect(buildEnv(base)).toBeUndefined();
    expect(buildEnv({ ...base, env: { A: "1" } })).toEqual({ A: "1" });
  });
});

describe("ログインの状態", () => {
  it("表示に要る項目だけを取り出し、メールアドレスは残さない", () => {
    const info = parseAuthStatus('{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max","email":"a@b.c"}');
    expect(info).toEqual({ loggedIn: true, authMethod: "claude.ai", plan: "max" });
    expect(parseAuthStatus("壊れた出力")).toBeUndefined();
  });

  it("ログインしていなければ使えない状態にし、ログインを案内する", () => {
    const s = describeStatus("2.1.337", { loggedIn: false }, false);
    expect(s).toMatchObject({ available: false, loggedIn: false, detail: NOT_LOGGED_IN_MESSAGE });
  });

  it("サブスクリプションのログインとプランを表示する", () => {
    expect(describeStatus("2.1.337", { loggedIn: true, authMethod: "claude.ai", plan: "max" }, false).detail).toBe(
      "Claude Code のログイン（max）で実行します",
    );
  });

  it("APIキーの環境変数があれば従量課金になることを示す", () => {
    expect(describeStatus("2.1.337", { loggedIn: true }, true).detail).toMatch(/従量課金/);
  });

  it("初回の案内で、導入・ログイン・APIキー・確かめられない・使えるを見分ける", () => {
    expect(agentSetupState({ mode: "claude-code", available: false, detail: "見つかりません" })).toBe("missing");
    expect(agentSetupState(describeStatus("2.1.337", { loggedIn: false }, false))).toBe("notLoggedIn");
    // APIキーはログインしていても優先される
    expect(agentSetupState(describeStatus("2.1.337", { loggedIn: true, authMethod: "claude.ai" }, true))).toBe(
      "apiKey",
    );
    expect(agentSetupState(describeStatus("2.1.337", undefined, false))).toBe("unknown");
    expect(agentSetupState(describeStatus("2.1.337", { loggedIn: true, authMethod: "claude.ai" }, false))).toBe(
      "ready",
    );
    expect(agentSetupState({ mode: "replay", available: true, detail: "" })).toBe("replay");
  });
});

describe("ClaudeCodeConnector（偽の claude で確かめる）", () => {
  let log: string;
  beforeEach(() => {
    log = join(mkdtempSync(join(tmpdir(), "aidc-fake-")), "log.jsonl");
    process.env.FAKE_LOG = log;
  });
  afterEach(() => {
    delete process.env.FAKE_LOG;
    delete process.env.FAKE_AUTH;
  });
  const records = () =>
    readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { args?: string[]; prompt?: string; grandchild?: number; maxAgents?: string });

  it("指示文を標準入力で渡し、結果を受け取る", async () => {
    const events = await collect(new ClaudeCodeConnector(fake).run({ prompt: "こんにちは", cwd: tmpdir() }));
    expect(records()[0]?.prompt).toBe("こんにちは");
    // 再起動のときに残ったものを止められるよう、プロセスの番号を知らせる
    expect(events[0]).toMatchObject({ kind: "process", pid: expect.any(Number) });
    expect(events.at(-1)).toMatchObject({ kind: "finished", ok: true, reason: "completed", result: "完了" });
  });

  it("UltraCode のときは、同時に動く数を環境変数で claude に渡す（Q127）", async () => {
    await collect(
      new ClaudeCodeConnector(fake).run({
        prompt: "x",
        cwd: tmpdir(),
        workflow: { sizeGuideline: "medium", maxConcurrentAgents: 8 },
      }),
    );
    expect(records()[0]?.maxAgents).toBe("8");
    expect(records()[0]?.args).toContain("Read,Write,Edit,Glob,Grep,Workflow");
  });

  it("中断すると、claude が起動したコマンドも残さず止める", async () => {
    const ac = new AbortController();
    const events: AgentEvent[] = [];
    for await (const e of new ClaudeCodeConnector(fake).run({ prompt: "待って", cwd: tmpdir(), signal: ac.signal })) {
      events.push(e);
      if (e.kind === "tool") ac.abort();
    }
    expect(events.at(-1)).toMatchObject({ kind: "finished", ok: false, reason: "aborted" });
    const grandchild = records().find((r) => r.grandchild)?.grandchild ?? 0;
    expect(grandchild).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 300));
    expect(alive(grandchild)).toBe(false);
  });

  it("状態にバージョンとログインを含める", async () => {
    process.env.FAKE_AUTH = '{"loggedIn":false,"authMethod":"none"}';
    expect(await new ClaudeCodeConnector(fake).status()).toMatchObject({
      available: false,
      loggedIn: false,
      version: "9.9.9 (Claude Code)",
    });
  });
});

describe("再起動のときに残った claude を止める（T3）", () => {
  const launch = (name: string) => {
    const dir = mkdtempSync(join(tmpdir(), "aidc-leftover-"));
    const path = join(dir, name);
    writeFileSync(path, "#!/bin/sh\nwhile true; do sleep 1; done\n");
    chmodSync(path, 0o755);
    const child = spawn(path, [], { detached: true, stdio: "ignore" });
    child.unref();
    return child.pid ?? 0;
  };

  it("claude のプロセスだけを、グループごと止める", async () => {
    const pid = launch("claude");
    const other = launch("not-claude");
    await new Promise((r) => setTimeout(r, 100));
    try {
      expect(isClaudeProcess(pid)).toBe(true);
      // 番号が別のプロセスに使い回されている場合は止めない
      expect(isClaudeProcess(other)).toBe(false);
      expect(new ClaudeCodeConnector(fake).stopLeftover(other)).toBe(false);
      expect(alive(other)).toBe(true);
      expect(new ClaudeCodeConnector(fake).stopLeftover(pid)).toBe(true);
      await new Promise((r) => setTimeout(r, 200));
      expect(alive(pid)).toBe(false);
    } finally {
      for (const p of [pid, other]) {
        try {
          process.kill(-p, "SIGKILL");
        } catch {}
      }
    }
  });

  it("ライブラリの置き場とローカルサーバーを sandbox の通信先に渡し、読ませない場所を道具とコマンドに伝える（M15）", () => {
    const args = buildArgs({
      prompt: "x",
      cwd: "/d/workspaces/r1",
      tools: ["Bash"],
      sandbox: true,
      network: { allowedDomains: ["registry.npmjs.org"], allowLocalBinding: true },
      denyRead: ["/d"],
      allowRead: ["/d/workspaces/r1"],
      denyReadFiles: ["/d/run", "/d/aidc.sqlite"],
    });
    expect(JSON.parse(args[args.indexOf("--settings") + 1] ?? "{}")).toEqual({
      autoMemoryEnabled: false,
      sandbox: {
        enabled: true,
        autoAllowBashIfSandboxed: true,
        allowUnsandboxedCommands: false,
        failIfUnavailable: true,
        filesystem: { denyRead: ["/d"], allowRead: ["/d/workspaces/r1"] },
        network: { allowedDomains: ["registry.npmjs.org"], allowLocalBinding: true },
      },
    });
    expect(args[args.indexOf("--disallowedTools") + 1]).toBe(
      "Read(//d/run),Read(//d/run/**),Read(//d/aidc.sqlite),Read(//d/aidc.sqlite/**)",
    );
    // 通信先を渡さなければ、これまでどおり外へは出られない（network を書かない）
    const plain = buildArgs({ prompt: "x", cwd: "/w", tools: ["Bash"], sandbox: true });
    expect(JSON.parse(plain[plain.indexOf("--settings") + 1] ?? "{}").sandbox.network).toBeUndefined();
  });
});

import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type AgentEvent,
  buildArgs,
  ClaudeCodeConnector,
  DEFAULT_TOOLS,
  describeStatus,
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

  it("許可の確認を AIDC の道具に任せ、Bash を渡すときは砂場を有効にする", () => {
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
      .map((l) => JSON.parse(l) as { args?: string[]; prompt?: string; grandchild?: number });

  it("指示文を標準入力で渡し、結果を受け取る", async () => {
    const events = await collect(new ClaudeCodeConnector(fake).run({ prompt: "こんにちは", cwd: tmpdir() }));
    expect(records()[0]?.prompt).toBe("こんにちは");
    expect(events.at(-1)).toMatchObject({ kind: "finished", ok: true, reason: "completed", result: "完了" });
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

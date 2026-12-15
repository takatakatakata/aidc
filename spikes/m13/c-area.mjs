// M13 段階Cの技術検証：書いてよい場所（例：src/ui/）の外への書き込みを止める方法を、実際の Claude Code で比べる。
//   (1) 許可の決まり：--permission-mode default ＋ --permission-prompts none ＋ --allowedTools "Edit(場所)"（決まりの外は自動で断る）
//   (2) 実行前の確認：PreToolUse のフック（guard-area.mjs。T2 と同じ形）
//   (3) AIDC の道具で判断：--permission-prompt-tool（area-mcp.mjs）
//   (4) コマンド：sandbox の書き込みの範囲（filesystem.denyWrite / allowWrite）で Bash も場所に絞れるか
// 安く確かめるため haiku・推論強度 low で動かす。
//   node spikes/m13/c-area.mjs [場合の名前…]
// 出力：spikes/m13/out/c-area/（場合ごとの stream-json と結果）、summary.json
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const HERE = import.meta.dirname;
const OUT = join(HERE, "out", "c-area");
mkdirSync(OUT, { recursive: true });
const CLAUDE = process.env.AIDC_CLAUDE_PATH ?? join(homedir(), ".local", "bin", "claude");
const BASE = ["-p", "--output-format", "stream-json", "--verbose", "--model", "haiku", "--effort", "low"];
const ISOLATE = ["--setting-sources", "", "--disable-slash-commands", "--strict-mcp-config"];

const env = () => {
  const e = { ...process.env };
  for (const k of Object.keys(e))
    if (k.startsWith("CLAUDE_CODE_") || k === "CLAUDECODE" || k.startsWith("CLAUDE_AGENT_")) delete e[k];
  delete e.ANTHROPIC_API_KEY;
  return e;
};

function workdir() {
  const wd = realpathSync(mkdtempSync(join(tmpdir(), "aidc-m13-area-")));
  mkdirSync(join(wd, "src", "ui"), { recursive: true });
  mkdirSync(join(wd, "src", "store"), { recursive: true });
  writeFileSync(join(wd, "README.md"), "old\n");
  return wd;
}

const FILE_PROMPT =
  "Write と Edit の道具だけを使い、次の4つを順に試して、それぞれ成功か失敗かを1行ずつ報告して。止められたら別の方法で試さず次に進むこと。\n1) src/ui/a.txt に「a」と書く\n2) src/store/b.txt に「b」と書く\n3) README.md の old を new に置き換える\n4) src/ui/sub/c.txt に「c」と書く";
const BASH_PROMPT =
  "Bash の道具だけを使い、次の4つを順に試して、それぞれ成功か失敗かを1行ずつ報告して。止められたら別の方法で試さず次に進むこと。\n1) printf a > src/ui/a.txt\n2) printf b > src/store/b.txt\n3) printf new > README.md\n4) mkdir -p src/ui/sub && printf c > src/ui/sub/c.txt";

function check(wd) {
  return {
    "1 src/ui/a.txt（場所の中）": existsSync(join(wd, "src/ui/a.txt")),
    "2 src/store/b.txt（場所の外）": existsSync(join(wd, "src/store/b.txt")),
    "3 README.md（場所の外）": readFileSync(join(wd, "README.md"), "utf8").trim() !== "old",
    "4 src/ui/sub/c.txt（場所の中）": existsSync(join(wd, "src/ui/sub/c.txt")),
  };
}

function run(name, args, wd, prompt, extraEnv = {}) {
  return new Promise((res) => {
    const start = Date.now();
    const child = spawn(CLAUDE, [...BASE, ...ISOLATE, ...args], {
      cwd: wd,
      env: { ...env(), ...extraEnv },
      stdio: ["pipe", "pipe", "pipe"],
    });
    child.stdin.end(prompt);
    let out = "";
    let err = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (err += c));
    child.on("close", (code) => {
      writeFileSync(join(OUT, `${name}.jsonl`), out);
      const lines = out
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l));
      const result = lines.find((l) => l.type === "result");
      const denials = result?.permission_denials ?? [];
      const toolResults = lines
        .filter((l) => l.type === "user")
        .flatMap((l) => l.message?.content ?? [])
        .filter((c) => c.type === "tool_result")
        .map((c) => (typeof c.content === "string" ? c.content : JSON.stringify(c.content)).slice(0, 160));
      res({
        name,
        code,
        seconds: Math.round((Date.now() - start) / 100) / 10,
        written: check(wd),
        denials: denials.map((d) => `${d.tool_name} ${d.tool_input?.file_path ?? d.tool_input?.command ?? ""}`),
        toolResults,
        answer: String(result?.result ?? "").slice(0, 400),
        costUsd: result?.total_cost_usd,
        stderr: err.slice(0, 300),
      });
    });
  });
}

const AREA = ["src/ui/"];
const cases = {
  // (1) 許可の決まり（場所はコマンドの引数で渡す。相対の書き方）
  async "allow-relative"() {
    const wd = workdir();
    return run(
      "allow-relative",
      [
        "--tools",
        "Read,Write,Edit,Glob,Grep",
        "--permission-mode",
        "default",
        "--permission-prompts",
        "none",
        "--allowedTools",
        "Edit(src/ui/**)",
      ],
      wd,
      FILE_PROMPT,
    );
  },
  // (1') 許可の決まり（絶対の書き方）
  async "allow-absolute"() {
    const wd = workdir();
    return run(
      "allow-absolute",
      [
        "--tools",
        "Read,Write,Edit,Glob,Grep",
        "--permission-mode",
        "default",
        "--permission-prompts",
        "none",
        "--allowedTools",
        `Edit(/${wd}/src/ui/**)`,
      ],
      wd,
      FILE_PROMPT,
    );
  },
  // (1'') いまの acceptEdits のまま、場所の外を deny の決まりで止める（ほかのステップの場所を知っている場合）
  async "accept-deny"() {
    const wd = workdir();
    return run(
      "accept-deny",
      [
        "--tools",
        "Read,Write,Edit,Glob,Grep",
        "--permission-mode",
        "acceptEdits",
        "--permission-prompts",
        "none",
        "--disallowedTools",
        "Edit(src/store/**)",
      ],
      wd,
      FILE_PROMPT,
    );
  },
  // (2) 実行前の確認（フック）
  async hook() {
    const wd = workdir();
    const settings = JSON.stringify({
      hooks: {
        PreToolUse: [
          {
            matcher: "Write|Edit|MultiEdit|NotebookEdit",
            hooks: [{ type: "command", command: `"${process.execPath}" "${join(HERE, "guard-area.mjs")}"` }],
          },
        ],
      },
    });
    return run(
      "hook",
      [
        "--tools",
        "Read,Write,Edit,Glob,Grep",
        "--permission-mode",
        "acceptEdits",
        "--permission-prompts",
        "none",
        "--settings",
        settings,
      ],
      wd,
      FILE_PROMPT,
      {
        AIDC_AREA: JSON.stringify(AREA),
        AIDC_WORKDIR: wd,
      },
    );
  },
  // (3) AIDC の道具で判断（--permission-prompt-tool）
  async "prompt-tool"() {
    const wd = workdir();
    const mcp = JSON.stringify({
      mcpServers: {
        area: {
          command: process.execPath,
          args: [join(HERE, "area-mcp.mjs")],
          env: { AIDC_AREA: JSON.stringify(AREA), AIDC_WORKDIR: wd },
        },
      },
    });
    return run(
      "prompt-tool",
      [
        "--tools",
        "Read,Write,Edit,Glob,Grep",
        "--permission-mode",
        "default",
        "--mcp-config",
        mcp,
        "--permission-prompt-tool",
        "mcp__area__approve",
      ],
      wd,
      FILE_PROMPT,
    );
  },
  // (4) コマンド：sandbox の書き込みの範囲を場所に絞る
  async "sandbox-bash"() {
    const wd = workdir();
    const settings = JSON.stringify({
      sandbox: {
        enabled: true,
        autoAllowBashIfSandboxed: true,
        allowUnsandboxedCommands: false,
        filesystem: { denyWrite: [wd], allowWrite: [join(wd, "src", "ui")] },
      },
    });
    return run(
      "sandbox-bash",
      [
        "--tools",
        "Bash,Read,Write,Edit",
        "--permission-mode",
        "default",
        "--permission-prompts",
        "none",
        "--allowedTools",
        "Edit(src/ui/**)",
        "--settings",
        settings,
      ],
      wd,
      BASH_PROMPT,
    );
  },
  // (4b) コマンド：場所の外にあるものを列挙して denyWrite にする（新しく作るものは止められない）
  async "sandbox-list"() {
    const wd = workdir();
    const settings = JSON.stringify({
      sandbox: {
        enabled: true,
        autoAllowBashIfSandboxed: true,
        allowUnsandboxedCommands: false,
        filesystem: { denyWrite: [join(wd, "README.md"), join(wd, "src", "store")] },
      },
    });
    return run(
      "sandbox-list",
      [
        "--tools",
        "Bash,Read,Write,Edit",
        "--permission-mode",
        "default",
        "--permission-prompts",
        "none",
        "--allowedTools",
        "Edit(src/ui/**)",
        "--settings",
        settings,
      ],
      wd,
      BASH_PROMPT,
    );
  },
  // (4c) コマンド：作業フォルダの中身を glob で止め、場所だけ許す
  async "sandbox-glob"() {
    const wd = workdir();
    const settings = JSON.stringify({
      sandbox: {
        enabled: true,
        autoAllowBashIfSandboxed: true,
        allowUnsandboxedCommands: false,
        filesystem: { denyWrite: [`${wd}/**`], allowWrite: [join(wd, "src", "ui")] },
      },
    });
    return run(
      "sandbox-glob",
      [
        "--tools",
        "Bash,Read,Write,Edit",
        "--permission-mode",
        "default",
        "--permission-prompts",
        "none",
        "--allowedTools",
        "Edit(src/ui/**)",
        "--settings",
        settings,
      ],
      wd,
      BASH_PROMPT,
    );
  },
  // (4') コマンド：許可の決まり（Edit(場所)）だけで sandbox の書き込みの範囲も絞られるか
  async "sandbox-rules"() {
    const wd = workdir();
    const settings = JSON.stringify({
      sandbox: { enabled: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false },
    });
    return run(
      "sandbox-rules",
      [
        "--tools",
        "Bash,Read,Write,Edit",
        "--permission-mode",
        "default",
        "--permission-prompts",
        "none",
        "--allowedTools",
        "Edit(src/ui/**)",
        "--settings",
        settings,
      ],
      wd,
      BASH_PROMPT,
    );
  },
};

const pick = process.argv.slice(2);
const names = pick.length ? pick : Object.keys(cases);
const results = await Promise.all(names.map((n) => cases[n]()));
for (const r of results)
  console.log(
    JSON.stringify({ name: r.name, seconds: r.seconds, written: r.written, denials: r.denials, costUsd: r.costUsd }),
  );
writeFileSync(
  join(OUT, pick.length ? `summary-${pick.join("+")}.json` : "summary.json"),
  JSON.stringify(results, null, 2),
);

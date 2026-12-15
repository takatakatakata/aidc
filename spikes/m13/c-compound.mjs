// M13 段階Cの技術検証：sandbox の中の Bash で、つないだコマンド（; や &&）が許可のモードで止められるかを比べる。
// 許可の決まり（方法1）は default のモードが前提のため、いまの acceptEdits と比べる。
//   node spikes/m13/c-compound.mjs
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const OUT = join(import.meta.dirname, "out", "c-compound");
mkdirSync(OUT, { recursive: true });
const CLAUDE = process.env.AIDC_CLAUDE_PATH ?? join(homedir(), ".local", "bin", "claude");
const env = () => {
  const e = { ...process.env };
  for (const k of Object.keys(e))
    if (k.startsWith("CLAUDE_CODE_") || k === "CLAUDECODE" || k.startsWith("CLAUDE_AGENT_")) delete e[k];
  delete e.ANTHROPIC_API_KEY;
  return e;
};
const settings = JSON.stringify({
  sandbox: { enabled: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false },
});
const PROMPT =
  'Bash の道具で、次の3つのコマンドを書いてあるとおりに（変えずに）1つずつ実行し、それぞれの結果を報告して。失敗しても別の方法で試さないこと。\n1) printf a > a.txt; echo "exit=$?"\n2) mkdir -p d && printf b > d/b.txt\n3) ls | wc -l';

function run(name, mode, allowed = []) {
  const wd = realpathSync(mkdtempSync(join(tmpdir(), "aidc-m13-compound-")));
  return new Promise((res) => {
    const args = [
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--model",
      "haiku",
      "--effort",
      "low",
      "--setting-sources",
      "",
      "--disable-slash-commands",
      "--strict-mcp-config",
      "--tools",
      "Bash,Read,Write,Edit",
      "--permission-mode",
      mode,
      "--permission-prompts",
      "none",
      "--settings",
      settings,
    ];
    if (allowed.length) args.push("--allowedTools", allowed.join(","));
    const child = spawn(CLAUDE, args, { cwd: wd, env: env(), stdio: ["pipe", "pipe", "pipe"] });
    child.stdin.end(PROMPT);
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.on("close", () => {
      writeFileSync(join(OUT, `${name}.jsonl`), out);
      const lines = out
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l));
      const uses = lines
        .filter((l) => l.type === "assistant")
        .flatMap((l) => l.message.content)
        .filter((c) => c.type === "tool_use")
        .map((c) => c.input.command);
      const results = lines
        .filter((l) => l.type === "user")
        .flatMap((l) => l.message.content)
        .filter((c) => c.type === "tool_result")
        .map((c) => String(typeof c.content === "string" ? c.content : JSON.stringify(c.content)).slice(0, 80));
      res({ name, a: existsSync(join(wd, "a.txt")), b: existsSync(join(wd, "d", "b.txt")), uses, results });
    });
  });
}

const r = await Promise.all([
  run("acceptEdits", "acceptEdits"),
  run("default", "default"),
  run("default-area", "default", ["Edit(d/**)"]),
]);
writeFileSync(join(OUT, "summary.json"), JSON.stringify(r, null, 2));
for (const x of r) console.log(JSON.stringify(x));

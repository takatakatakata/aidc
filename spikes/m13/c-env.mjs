// M13 段階Cの確認：Claude Code に渡した環境変数（git の作者）が、sandbox の中の Bash の git commit に届くか。
// 段階Cの実際のAIでの確認で、専用フォルダで順に進むステップの commit がこのPCの利用者の名前になったため、
// メンバーの実行に社員の作者を環境変数で渡す。その効き目を確かめる。
//   node spikes/m13/c-env.mjs
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const CLAUDE = process.env.AIDC_CLAUDE_PATH ?? join(homedir(), ".local", "bin", "claude");
const wd = realpathSync(mkdtempSync(join(tmpdir(), "aidc-m13-env-")));
const ID = {
  GIT_AUTHOR_NAME: "試験",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "試験",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};
const git = (...a) => execFileSync("git", a, { cwd: wd, encoding: "utf8", env: { ...process.env, ...ID } }).trim();
git("init", "-q", "-b", "main");
writeFileSync(join(wd, "a.txt"), "a\n");
git("add", "-A");
git("commit", "-q", "-m", "最初");
writeFileSync(join(wd, "b.txt"), "b\n");

const env = { ...process.env };
for (const k of Object.keys(env))
  if (k.startsWith("CLAUDE_CODE_") || k === "CLAUDECODE" || k.startsWith("CLAUDE_AGENT_")) delete env[k];
delete env.ANTHROPIC_API_KEY;
Object.assign(env, {
  GIT_AUTHOR_NAME: "小林 蓮",
  GIT_AUTHOR_EMAIL: "ren@aidc.invalid",
  GIT_COMMITTER_NAME: "小林 蓮",
  GIT_COMMITTER_EMAIL: "ren@aidc.invalid",
});
const settings = JSON.stringify({
  sandbox: { enabled: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false },
});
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
  "Bash",
  "--permission-mode",
  "acceptEdits",
  "--permission-prompts",
  "none",
  "--settings",
  settings,
];
const child = spawn(CLAUDE, args, { cwd: wd, env, stdio: ["pipe", "pipe", "pipe"] });
child.stdin.end(
  "Bash の道具で、次の2つのコマンドを書いてあるとおりに1つずつ実行して、結果を報告して。\n1) git add -A\n2) git commit -q -m b を足す",
);
child.stdout.resume();
child.on("close", () => {
  const author = git("log", "-1", "--format=%an <%ae>|%cn <%ce>|%s");
  console.log(
    JSON.stringify({ author, ok: author.startsWith("小林 蓮 <ren@aidc.invalid>|小林 蓮 <ren@aidc.invalid>|") }),
  );
});

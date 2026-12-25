// 技術検証 UltraCode t2：AIDC の試験用の応答（packages/agent/fixtures/ultracode-workflow.jsonl）にする短い記録を取る。
// メンバーが Workflow を起動し、2つの agent が書いてよい場所（area/）に書き、完了の知らせの後に2回目の result が出る流れ。
// 各行が届いた時刻も arrival.txt に残す（1回目の result がいつ出るかを見る）。実際の AI を使う（haiku・effort low）。
// 使い方：node spikes/ultracode/t2-fixture.mjs
// 試験用の応答にする：node spikes/m1/to-fixture.mjs $PWD/spikes/ultracode/out/t2/fixture/stream.jsonl ultracode-workflow
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "out", "t2", "fixture");
const WORK = join(OUT, "work");
rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(WORK, "area"), { recursive: true });
spawnSync("git", ["init", "-q", "."], { cwd: WORK });
spawnSync("git", ["commit", "-q", "--allow-empty", "-m", "init"], { cwd: WORK });

const settings = {
  ultracode: true,
  autoMemoryEnabled: false,
  hooks: {
    PreToolUse: [
      {
        matcher: "Write|Edit|Workflow",
        hooks: [{ type: "command", command: `node ${HERE}/t2-hook.mjs ${WORK}/area ${OUT}/hook.log` }],
      },
    ],
  },
};
const prompt = `あなたは AIDC のメンバーです。Workflow の道具を使って、次の台本のワークフローを、そのまま1回だけ実行してください。workflow-authoring スキルは読まなくてかまいません。完了の知らせを受けてから、書いたファイルを Read で確かめ、結果を1行でまとめてください。

\`\`\`js
export const meta = {
  name: "notes",
  description: "2人の agent が area にメモを書く",
  phases: [{ title: "書く", detail: "2つの agent を同時に動かす" }],
}
phase("書く")
return await parallel([
  () => agent("作業フォルダの area/a.md を Write で作り、中身を「# A」の1行にしてください。終わったら「済」とだけ返してください。", { label: "writer-a" }),
  () => agent("作業フォルダの area/b.md を Write で作り、中身を「# B」の1行にしてください。終わったら「済」とだけ返してください。", { label: "writer-b" }),
])
\`\`\``;

const start = Date.now();
const child = spawn(
  "claude",
  [
    "-p",
    "--model",
    "haiku",
    "--effort",
    "low",
    "--output-format",
    "stream-json",
    "--verbose",
    "--setting-sources",
    "",
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--tools",
    "Read,Write,Edit,Glob,Grep,Workflow",
    "--allowedTools",
    "Workflow",
    "--permission-mode",
    "acceptEdits",
    "--settings",
    JSON.stringify(settings),
  ],
  { cwd: WORK, stdio: ["pipe", "pipe", "pipe"], detached: true },
);
child.stdin.end(prompt);
child.stderr.on("data", (d) => appendFileSync(join(OUT, "stderr.txt"), d));
createInterface({ input: child.stdout }).on("line", (l) => {
  appendFileSync(join(OUT, "stream.jsonl"), `${l}\n`);
  try {
    const m = JSON.parse(l);
    if (m.subtype !== "thinking_tokens")
      appendFileSync(join(OUT, "arrival.txt"), `${Date.now() - start}ms ${m.type} ${m.subtype ?? ""}\n`);
  } catch {}
});
child.on("close", (code) => console.log(`exit=${code} ${Date.now() - start}ms`));
setTimeout(() => {
  if (child.exitCode === null) process.kill(-child.pid, "SIGKILL");
}, 120_000).unref();

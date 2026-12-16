// M15 段階C：裏で動かすコマンド（社員のサーバー）に timeout を付けると、10分を超えて動き続けるかを確かめる（実際のAI、Haiku で1回、約11分）
//   node spikes/m15/t17-bglimit.mjs
// 付けないと、Claude Code 2.1.337 はちょうど600秒で止めた（段階Cの終わりの確認の記録）
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const out = join(import.meta.dirname, "out", "t17");
const ws = join(out, "ws");
mkdirSync(ws, { recursive: true });
const beat = join(ws, "beat.txt");
rmSync(beat, { force: true });
const p = spawn(
  "claude",
  [
    ...["-p", "--model", "haiku", "--setting-sources", "", "--strict-mcp-config"],
    ...["--settings", JSON.stringify({ sandbox: { enabled: true, autoAllowBashIfSandboxed: true } })],
    ...["--tools", "Bash", "--allowedTools", "Bash"],
    ...["--output-format", "stream-json", "--verbose", "--no-session-persistence"],
  ],
  { cwd: ws, stdio: ["pipe", "pipe", "inherit"] },
);
p.stdin.end(`次の順に、Bash を合わせて3回だけ呼んでください。ほかのことはしません。
1. 裏で動かす（run_in_background: true、timeout: 7200000）：for i in $(seq 1 140); do date +%s >> beat.txt; sleep 5; done
2. 表で動かす（timeout: 600000）：sleep 400
3. 表で動かす（timeout: 600000）：sleep 260
終わったら「終わり」とだけ答えてください。`);
let text = "";
p.stdout.on("data", (d) => {
  text += d;
});
p.on("close", (code) => {
  writeFileSync(join(out, "stream.jsonl"), text);
  const at = readFileSync(beat, "utf8").trim().split("\n").map(Number);
  const events = text
    .split("\n")
    .filter((l) => /"task_(updated|notification)"/.test(l) && /background time limit|killed/.test(l));
  console.log(`終了 ${code}。裏のコマンドは ${at.at(-1) - at[0]} 秒動いた。止められた知らせ ${events.length}件`);
  for (const e of events) console.log(e.slice(0, 400));
});

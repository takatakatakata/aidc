// 技術検証 UltraCode t2（3）：ワークフローの実行中に、claude -p のプロセスのグループへ SIGINT を送ったとき、
// サブエージェントも止まり、子プロセス（MCP サーバー・フック）が残らないかを確かめる。
// AIDC と同じく detached（新しいプロセスのグループ）で起動し、-pid に送る。実際の AI を使う（haiku・effort low）。
// 使い方：node spikes/ultracode/t2-sigint.mjs
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "out", "t2", "sigint");
const WORK = join(OUT, "work");
rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(WORK, "area"), { recursive: true });
spawnSync("git", ["init", "-q", "."], { cwd: WORK });
spawnSync("git", ["commit", "-q", "--allow-empty", "-m", "init"], { cwd: WORK });

const report = join(OUT, "report.txt");
const note = (s) => {
  const line = `[${new Date().toISOString()}] ${s}`;
  console.log(line);
  appendFileSync(report, `${line}\n`);
};
writeFileSync(
  join(OUT, "mcp.json"),
  JSON.stringify({
    mcpServers: {
      aidc: { type: "stdio", command: "node", args: [join(HERE, "t2-perm-mcp.mjs"), join(OUT, "perm.log")] },
    },
  }),
);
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
// 順に8つの agent を動かし、途中で止める。止めたあとに area のファイルが増えなければ、サブエージェントも止まっている
const prompt = `あなたは AIDC のメンバーです。Workflow の道具を使って、次の台本のワークフローを、そのまま1回だけ実行してください。workflow-authoring スキルは読まなくてかまいません。完了の知らせを受けてから結果を短くまとめてください。

\`\`\`js
export const meta = {
  name: "t2-sigint",
  description: "順に8つの agent が area にファイルを書く",
  phases: [{ title: "順に書く" }],
}
phase("順に書く")
const out = []
for (let i = 1; i <= 8; i++) {
  out.push(await agent(\`作業フォルダの area/step-\${i}.txt を Write で作り、中身を \${i} にしてください。終わったら「済」とだけ返してください。\`, { label: \`step-\${i}\` }))
}
return out
\`\`\``;

const ps = () =>
  spawnSync("ps", ["-A", "-o", "pid=,ppid=,pgid=,stat=,command="], { encoding: "utf8" })
    .stdout.split("\n")
    .filter(Boolean);
// 起動したグループ、または検証の出力の場所を引数に含むプロセス
const related = (pgid) =>
  ps().filter((l) => {
    const [, , g] = l.trim().split(/\s+/);
    return Number(g) === pgid || (l.includes(OUT) && !l.includes("ps -A"));
  });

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
    "--mcp-config",
    join(OUT, "mcp.json"),
    "--permission-prompt-tool",
    "mcp__aidc__approve",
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
const pgid = child.pid;
note(`起動 pid=${pgid}`);
child.stderr.on("data", (d) => appendFileSync(join(OUT, "stderr.txt"), d));
let sent = false;
createInterface({ input: child.stdout }).on("line", (l) => {
  appendFileSync(join(OUT, "stream.jsonl"), `${l}\n`);
  let m;
  try {
    m = JSON.parse(l);
  } catch {
    return;
  }
  if (m.type === "system" && m.subtype?.startsWith("task_"))
    note(`${m.subtype} ${m.description ?? m.status ?? ""} tool_uses=${m.usage?.tool_uses ?? "-"}`);
  if (m.type === "result") note(`result subtype=${m.subtype} is_error=${m.is_error}`);
  // 2つ目の agent が動き出したころに止める
  if (!sent && m.subtype === "task_progress" && (m.usage?.tool_uses ?? 0) >= 2) {
    sent = true;
    note(`止める前のプロセス:\n${related(pgid).join("\n")}`);
    note(`止める前の area: ${readdirSync(join(WORK, "area")).join(",")}`);
    process.kill(-pgid, "SIGINT");
    note(`SIGINT を -${pgid} に送った`);
  }
});
child.on("close", (code, signal) => {
  note(`終了 code=${code} signal=${signal} 起動から ${Date.now() - start}ms`);
  note(`終了直後のプロセス:\n${related(pgid).join("\n") || "（なし）"}`);
  note(`終了直後の area: ${readdirSync(join(WORK, "area")).join(",")}`);
  setTimeout(() => {
    note(`10秒後のプロセス:\n${related(pgid).join("\n") || "（なし）"}`);
    note(`10秒後の area: ${readdirSync(join(WORK, "area")).join(",")}`);
    note(`worktree: ${spawnSync("git", ["worktree", "list"], { cwd: WORK, encoding: "utf8" }).stdout.trim()}`);
  }, 10_000);
});
// 念のための上限（止まらなかったときに利用枠を使い続けない）
setTimeout(() => {
  if (child.exitCode === null && child.signalCode === null) {
    note("120秒で終わらないため SIGKILL を送る");
    process.kill(-pgid, "SIGKILL");
  }
}, 120_000).unref();

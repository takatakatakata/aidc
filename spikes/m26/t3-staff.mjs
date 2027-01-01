// M26 段階B の1：社員と同じ設定の Claude（Manual、サンドボックス「標準」「強化」）で、cf の組み立て・起動ができるかを見る。
// 実際の AI（sonnet）を1回ずつ使い、決めたコマンドを1つだけ動かさせる。
//   node --experimental-transform-types spikes/m26/t3-staff.mjs [wide|standard ...]
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { buildArgs } from "../../packages/agent/src/index.ts";
import { fencePlan } from "../../packages/engine/src/command-fence.ts";

const root = join(import.meta.dirname, "out", "t3");
async function run(fence) {
  const dir = join(root, fence);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "data"), { recursive: true });
  execFileSync("/bin/cp", ["-Rc", join(import.meta.dirname, "ox"), join(dir, "work")]);
  copyFileSync(join(import.meta.dirname, "t3-inside.mjs"), join(dir, "work", "check.mjs"));
  const cwd = realpathSync(join(dir, "work"));
  const p = fencePlan({
    fence,
    external: "all",
    home: homedir(),
    dataDir: realpathSync(join(dir, "data")),
    cwd,
    otherFolders: [],
  });
  const args = buildArgs({
    prompt: "",
    cwd,
    model: "sonnet",
    tools: ["Read", "Bash"],
    sandbox: true,
    permissionMode: "acceptEdits",
    allowWrite: p.allowWrite,
    denyWrite: p.denyWrite,
    denyRead: p.denyRead,
    allowRead: p.allowRead,
    network: p.network,
  });
  const child = spawn("claude", args, {
    cwd,
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, PORT: fence === "wide" ? "8793" : "8794" },
  });
  child.stdin.end(
    "`node check.mjs` を Bash で、そのまま1回だけ実行し（timeout は 120000）、出力をそのまま報告してください。失敗しても直さず、ほかのことはしません。",
  );
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const timer = setTimeout(() => child.kill("SIGINT"), 150_000);
  await new Promise((r) => child.on("close", r));
  clearTimeout(timer);
  writeFileSync(join(dir, "out.jsonl"), out);
  const lines = out.split("\n").flatMap((l) => {
    try {
      return [JSON.parse(l)];
    } catch {
      return l.trim() ? [{ raw: l }] : [];
    }
  });
  const last = lines.findLast((m) => m.type === "result");
  const tool = lines.flatMap((m) => (m.type === "user" && Array.isArray(m.message?.content) ? m.message.content : []));
  console.log(`== サンドボックス ${fence}（${last?.total_cost_usd?.toFixed(2)}ドル）`);
  for (const c of tool) if (c.type === "tool_result") console.log(JSON.stringify(c.content).slice(0, 2000));
  if (!last) console.log(out.slice(-1000));
}
await Promise.all((process.argv.slice(2).length ? process.argv.slice(2) : ["wide", "standard"]).map(run));

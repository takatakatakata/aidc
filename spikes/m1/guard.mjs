// T2: PreToolUse フック。作業フォルダの外のファイル操作と、危ないコマンドを止める
import { appendFileSync, existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// シンボリックリンクをたどった実際の場所で比べる（Mac の /var と /private/var など）
const real = (p) => {
  let cur = p;
  const rest = [];
  while (!existsSync(cur)) {
    rest.unshift(basename(cur));
    const up = dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return join(realpathSync(cur), ...rest);
};

const ev = JSON.parse(readFileSync(0, "utf8"));
const root = process.env.AIDC_WORKDIR || ev.cwd;
const inside = (p) => {
  const r = relative(real(root), real(resolve(ev.cwd, p)));
  return r === "" || (!r.startsWith("..") && !isAbsolute(r));
};
const input = ev.tool_input || {};
let reason = "";
const path = input.file_path || input.path || input.notebook_path;
if (path && !inside(path)) reason = `作業フォルダの外（${path}）は扱えません`;
if (ev.tool_name === "Bash" && /\b(curl|wget|sudo|ssh|scp)\b|rm\s+-rf\s+[/~]|\.\.\//.test(input.command || ""))
  reason = `このコマンドは許可されていません：${input.command}`;
appendFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "out", "guard-log.jsonl"),
  `${JSON.stringify({ tool: ev.tool_name, input, cwd: ev.cwd, deny: reason || null })}\n`,
);
if (reason) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
    }),
  );
}
process.exit(0);

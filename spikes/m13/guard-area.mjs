// 技術検証（M13 段階C）：PreToolUse のフック。書いてよい場所（AIDC_AREA、作業フォルダからの相対の JSON 配列）の外への書き込みを止める
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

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
const area = JSON.parse(process.env.AIDC_AREA || "[]");
const input = ev.tool_input || {};
const path = input.file_path || input.notebook_path;
let reason = "";
if (path && ["Write", "Edit", "MultiEdit", "NotebookEdit"].includes(ev.tool_name)) {
  const rel = relative(real(root), real(resolve(ev.cwd, path)));
  const ok =
    !rel.startsWith("..") &&
    !isAbsolute(rel) &&
    (area.length === 0 ||
      area.some((a) => rel === a.replace(/\/$/, "") || rel.startsWith(a.endsWith("/") ? a : `${a}/`)));
  if (!ok) reason = `書いてよい場所（${area.join("、")}）の外（${path}）には書けません`;
}
if (reason)
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
    }),
  );

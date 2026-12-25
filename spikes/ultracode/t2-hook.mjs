// 技術検証 UltraCode t2：writeArea 相当の PreToolUse フック。
// 受け取った入力を記録し、Write・Edit の場所が <area>/ の外なら deny する（AIDC の書いてよい場所の決まりの代わり）。
// 使い方：node t2-hook.mjs <area の絶対パス> <記録の場所>
import { appendFileSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

const [area, logPath] = process.argv.slice(2);
const input = JSON.parse(readFileSync(0, "utf8"));
appendFileSync(logPath, `${JSON.stringify(input)}\n`);
const p = input.tool_input?.file_path;
if ((input.tool_name === "Write" || input.tool_name === "Edit") && p) {
  const r = relative(realpathSync(area), resolve(input.cwd ?? process.cwd(), p));
  if (r.startsWith("..") || isAbsolute(r)) {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: `spike: 書いてよい場所（area/）の外です：${p}`,
        },
      }),
    );
  }
}

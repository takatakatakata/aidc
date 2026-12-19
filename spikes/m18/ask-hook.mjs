// M18 技術検証：柵を外す指定（dangerouslyDisableSandbox）は、許可のモードによらず必ず確認に回す試作のフック。
import { readFileSync } from "node:fs";

const e = JSON.parse(readFileSync(0, "utf8"));
if (e.tool_input?.dangerouslyDisableSandbox) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "ask",
        permissionDecisionReason: "柵の外での実行は CEO の確認が要ります",
      },
    }),
  );
}

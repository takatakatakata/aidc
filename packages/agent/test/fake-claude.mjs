#!/usr/bin/env node
// 試験用の偽の claude。引数と標準入力を記録し、stream-json の形で答える。
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";

const args = process.argv.slice(2);
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
if (args[0] === "--version") {
  console.log("9.9.9 (Claude Code)");
  process.exit(0);
}
if (args[0] === "auth") {
  console.log(
    process.env.FAKE_AUTH ??
      '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max","email":"x@example.com"}',
  );
  process.exit(0);
}
let prompt = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => {
  prompt += d;
});
process.stdin.on("end", () => {
  const log = (o) => process.env.FAKE_LOG && appendFileSync(process.env.FAKE_LOG, `${JSON.stringify(o)}\n`);
  log({ args, prompt, maxAgents: process.env.CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS });
  out({ type: "system", subtype: "init", session_id: "fake-1", model: "claude-haiku-5-5", tools: ["Read"] });
  if (prompt.includes("待って")) {
    // 時間のかかるコマンドを子として起動し、中断を待つ（本物の Bash の道具と同じく、子は SIGINT を受け取らない）
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
    log({ grandchild: child.pid });
    out({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: {} }] } });
    process.on("SIGINT", () => {
      out({
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        terminal_reason: "aborted_streaming",
        session_id: "fake-1",
      });
      process.exit(0);
    });
    setInterval(() => {}, 1000);
    return;
  }
  out({ type: "assistant", message: { content: [{ type: "text", text: `受け取りました：${prompt}` }] } });
  out({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "完了",
    session_id: "fake-1",
    total_cost_usd: 0.001,
  });
});

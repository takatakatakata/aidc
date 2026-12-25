// 技術検証 UltraCode t2：--permission-prompt-tool に使う最小の MCP サーバー（stdio の JSON-RPC を手書き）。
// 受け取った確認の入力をそのまま記録し、必ず deny を返す（AIDC の確認の道具の代わり）。
// 使い方：node t2-perm-mcp.mjs <記録の場所>
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const logPath = process.argv[2];
const log = (o) =>
  appendFileSync(logPath, `${JSON.stringify({ at: new Date().toISOString(), pid: process.pid, ...o })}\n`);
const send = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const TOOLS = [
  {
    name: "approve",
    description: "許可の確認（AIDC が答える）",
    inputSchema: {
      type: "object",
      properties: { tool_name: { type: "string" }, input: { type: "object" }, tool_use_id: { type: "string" } },
      required: ["tool_name", "input"],
    },
  },
];

log({ event: "start", ppid: process.ppid });
process.on("exit", () => log({ event: "exit" }));
for (const s of ["SIGINT", "SIGTERM"])
  process.on(s, () => {
    log({ event: s });
    process.exit(0);
  });

createInterface({ input: process.stdin }).on("line", (line) => {
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    return;
  }
  if (m.id === undefined) return;
  if (m.method === "initialize")
    return send({
      jsonrpc: "2.0",
      id: m.id,
      result: {
        protocolVersion: m.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "aidc", version: "0.0.1" },
      },
    });
  if (m.method === "tools/list") return send({ jsonrpc: "2.0", id: m.id, result: { tools: TOOLS } });
  if (m.method === "tools/call") {
    // 道具の引数のほか、要求の _meta なども含めて丸ごと残す（agent の区別が付くかを見る）
    log({ event: "call", params: m.params });
    const text = JSON.stringify({ behavior: "deny", message: "spike: CEO が許可しませんでした" });
    return send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text }] } });
  }
  send({ jsonrpc: "2.0", id: m.id, result: {} });
});

// M18 技術検証：--permission-prompt-tool で呼ばれる試作の道具（stdio の MCP サーバー）。
// 受け取った中身をそのまま記録し、決まり（POLICY の JSON）に沿って許可・却下を返す。待たせる指定で、返事の遅れも試す。
//   決まりの形：[{ "match": "文字列", "behavior": "allow"|"deny", "message"?, "delayMs"?, "extra"?: {...} }]
//   受け取った中身の JSON に match が含まれる最初の決まりを使う。当たらなければ却下する。
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const log = process.env.PERM_LOG;
const policy = JSON.parse(readFileSync(process.env.POLICY, "utf8"));
const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);

createInterface({ input: process.stdin }).on("line", async (line) => {
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    return;
  }
  if (m.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: m.id,
      result: {
        protocolVersion: m.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "perm", version: "0.0.1" },
      },
    });
  } else if (m.method === "tools/list") {
    send({
      jsonrpc: "2.0",
      id: m.id,
      result: {
        tools: [
          {
            name: "approve",
            description: "Permission prompt handler (spike)",
            inputSchema: { type: "object", properties: {}, additionalProperties: true },
          },
        ],
      },
    });
  } else if (m.method === "tools/call") {
    const args = m.params?.arguments ?? {};
    const text = JSON.stringify(args);
    const rule = policy.find((r) => text.includes(r.match));
    const at = Date.now();
    if (rule?.delayMs) await new Promise((r) => setTimeout(r, rule.delayMs));
    const answer = rule
      ? { behavior: rule.behavior, ...(rule.message && { message: rule.message }), ...rule.extra }
      : { behavior: "deny", message: "決まりに当たらないため却下" };
    if (answer.behavior === "allow" && !answer.updatedInput) answer.updatedInput = args.input ?? {};
    appendFileSync(log, `${JSON.stringify({ at, waitedMs: Date.now() - at, params: m.params, answer })}\n`);
    send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: JSON.stringify(answer) }] } });
  } else if (m.id !== undefined) {
    send({ jsonrpc: "2.0", id: m.id, result: {} });
  }
});

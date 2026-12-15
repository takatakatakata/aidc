// 技術検証（M13 段階C）：--permission-prompt-tool の受け手。書いてよい場所（AIDC_AREA）の中の書き込みだけ許す
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";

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
const root = process.env.AIDC_WORKDIR;
const area = JSON.parse(process.env.AIDC_AREA || "[]");
const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize")
    return send({
      jsonrpc: "2.0",
      id: m.id,
      result: {
        protocolVersion: m.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "area", version: "0" },
      },
    });
  if (m.method === "tools/list")
    return send({
      jsonrpc: "2.0",
      id: m.id,
      result: {
        tools: [
          {
            name: "approve",
            description: "許可の確認",
            inputSchema: {
              type: "object",
              properties: { tool_name: { type: "string" }, input: { type: "object" }, tool_use_id: { type: "string" } },
            },
          },
        ],
      },
    });
  if (m.method === "tools/call") {
    const { tool_name, input } = m.params.arguments;
    const p = input?.file_path;
    const rel = p ? relative(real(root), real(resolve(root, p))) : "..";
    const ok =
      ["Write", "Edit"].includes(tool_name) &&
      !rel.startsWith("..") &&
      !isAbsolute(rel) &&
      area.some((a) => rel === a.replace(/\/$/, "") || rel.startsWith(a.endsWith("/") ? a : `${a}/`));
    const ans = ok
      ? { behavior: "allow", updatedInput: input }
      : { behavior: "deny", message: `書いてよい場所（${area.join("、")}）の外には書けません` };
    return send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: JSON.stringify(ans) }] } });
  }
  if (m.id !== undefined) send({ jsonrpc: "2.0", id: m.id, result: {} });
});

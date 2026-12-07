// M2 事前確認：実行サービスの中の MCP（HTTP）に Claude Code からつなぎ、道具を呼べるか
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TOKEN = "spike-token";
const calls = [];
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (d) => {
    body += d;
  });
  req.on("end", () => {
    const auth = req.headers.authorization;
    calls.push({
      method: req.method,
      url: req.url,
      auth: auth === `Bearer ${TOKEN}`,
      accept: req.headers.accept,
      body: body.slice(0, 200),
    });
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    if (auth !== `Bearer ${TOKEN}`) {
      res.writeHead(401).end();
      return;
    }
    const m = JSON.parse(body);
    if (m.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    let result = {};
    if (m.method === "initialize")
      result = {
        protocolVersion: m.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "aidc", version: "0" },
      };
    if (m.method === "tools/list")
      result = {
        tools: [
          {
            name: "report",
            description: "部長に完了を報告する",
            inputSchema: { type: "object", properties: { summary: { type: "string" } }, required: ["summary"] },
          },
        ],
      };
    if (m.method === "tools/call")
      result = { content: [{ type: "text", text: "報告を受け付けました（受付番号 42）" }] };
    res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const dir = mkdtempSync(join(tmpdir(), "aidc-m2-http-"));
const cfg = join(dir, "mcp.json");
writeFileSync(
  cfg,
  JSON.stringify({
    mcpServers: {
      aidc: { type: "http", url: `http://127.0.0.1:${port}/mcp`, headers: { Authorization: `Bearer ${TOKEN}` } },
    },
  }),
  { mode: 0o600 },
);
const env = { ...process.env };
for (const k of Object.keys(env)) if (k.startsWith("CLAUDE_CODE_") || k === "CLAUDECODE") delete env[k];
const args = [
  "-p",
  "--output-format",
  "stream-json",
  "--verbose",
  "--model",
  "haiku",
  "--effort",
  "low",
  "--setting-sources",
  "",
  "--disable-slash-commands",
  "--strict-mcp-config",
  "--mcp-config",
  cfg,
  "--tools",
  "",
  "--allowedTools",
  "mcp__aidc__report",
  "--permission-prompts",
  "none",
];
const child = spawn(join(process.env.HOME, ".local/bin/claude"), args, {
  cwd: dir,
  env,
  stdio: ["pipe", "pipe", "pipe"],
});
child.stdin.end("report の道具で「調査が終わりました」と報告し、返ってきた受付番号だけを答えて");
let out = "";
let err = "";
child.stdout.on("data", (d) => {
  out += d;
});
child.stderr.on("data", (d) => {
  err += d;
});
child.on("close", (code) => {
  const lines = out
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  const init = lines.find((m) => m.subtype === "init");
  const result = lines.find((m) => m.type === "result");
  console.log(
    JSON.stringify(
      {
        code,
        mcp: init?.mcp_servers,
        tools: init?.tools,
        result: result?.result,
        cost: result?.total_cost_usd,
        err: err.slice(0, 300),
      },
      null,
      1,
    ),
  );
  console.log(calls.map((c) => `${c.method} auth=${c.auth} ${c.body.slice(0, 80)}`).join("\n"));
  server.close();
});

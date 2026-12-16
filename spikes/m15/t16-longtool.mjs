// M15 段階C：AIDC の道具の返事が長くかかっても、Claude Code が待つかを確かめる（実際のAI、Haiku で1回）
//   node spikes/m15/t16-longtool.mjs [秒数]   … 既定は 185 秒（iOS での確認の上限 180 秒より少し長く）
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const seconds = Number(process.argv[2] ?? 185);
const out = join(import.meta.dirname, "out", "t16");
mkdirSync(join(out, "ws"), { recursive: true });
const t0 = Date.now();
const at = () => `${((Date.now() - t0) / 1000).toFixed(0)}s`;
const server = createServer(async (q, res) => {
  if (q.method !== "POST") return res.writeHead(405).end();
  let body = "";
  for await (const c of q) body += c;
  const m = JSON.parse(body);
  const reply = (result) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
  };
  if (m.id === undefined) return res.writeHead(202).end();
  if (m.method === "initialize")
    return reply({
      protocolVersion: m.params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: "wait", version: "1" },
    });
  if (m.method === "tools/list")
    return reply({
      tools: [{ name: "wait", description: "待ってから合言葉を返す", inputSchema: { type: "object", properties: {} } }],
    });
  if (m.method === "tools/call") {
    console.log(`[${at()}] 道具が呼ばれた`);
    q.socket.on("close", () => console.log(`[${at()}] つながりが閉じた`));
    await new Promise((r) => setTimeout(r, seconds * 1000));
    console.log(`[${at()}] 返した`);
    return reply({ content: [{ type: "text", text: "合言葉は みかん" }] });
  }
  return reply({});
}).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const config = join(out, "mcp.json");
writeFileSync(
  config,
  // timeout（ミリ秒）を書かないと60秒で打ち切られた（Claude Code 2.1.337）。--no-timeout で確かめられる
  JSON.stringify({
    mcpServers: {
      wait: {
        type: "http",
        url: `http://127.0.0.1:${server.address().port}/`,
        ...(process.argv.includes("--no-timeout") ? {} : { timeout: 300_000 }),
      },
    },
  }),
);
const p = spawn(
  "claude",
  [
    ...["-p", "--model", "haiku", "--setting-sources", "", "--strict-mcp-config", "--mcp-config", config],
    ...["--allowedTools", "mcp__wait__wait", "--output-format", "json", "--no-session-persistence"],
  ],
  { cwd: join(out, "ws"), stdio: ["pipe", "pipe", "inherit"] },
);
p.stdin.end(
  "mcp__wait__wait を1回だけ呼び、返ってきた合言葉だけを答えてください。失敗したら失敗の文をそのまま答えてください。",
);
let text = "";
p.stdout.on("data", (d) => {
  text += d;
});
p.on("close", (code) => {
  const r = JSON.parse(text);
  const last = Array.isArray(r) ? r.at(-1) : r;
  console.log(`[${at()}] 終了 ${code}：${last.result}（$${last.total_cost_usd}）`);
  server.closeAllConnections();
  server.close();
});

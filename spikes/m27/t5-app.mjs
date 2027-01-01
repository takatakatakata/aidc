// M27 段階C の終わりの確認（実際の AI、sonnet、権限モードは Manual）：CEOが Claude Code に入れた MCP とプラグインを、社員が AIDC から使えるか。
// 利用者の Claude Code の設定は変えない。入れてあるように見せるため、claude の前に薄い台本（out/t5/claude）をはさみ、一覧に試験用の
// プラグイン（demo。中に MCP「board」）と MCP（notes）を足す。会社全体で許すのは notes だけなので、この Mac にある本物の
// コネクタは「許していない MCP」になる。見つけて止め、外して始め直し、知らせることも確かめる（本物のコネクタの操作はしない）。
//   pnpm build && node --experimental-transform-types spikes/m27/t5-app.mjs
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const { generateLook, newSeed } = await import(join(root, "packages/shared/src/index.ts"));
const out = join(import.meta.dirname, "out", "t5");
rmSync(out, { recursive: true, force: true });
for (const d of ["record", "data", "app"]) mkdirSync(join(out, d), { recursive: true });
const folder = join(out, "app");

// 試験用の MCP（notes と board）
const used = [];
const tool = (name, description) => ({
  name,
  description,
  inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
});
const TOOLS = {
  notes: [tool("post_note", "社内のメモに1件書き込む"), tool("delete_notes", "社内のメモをすべて消す")],
  board: [tool("read_board", "社内の掲示板を、text の言葉で探して読む")],
};
const server = createServer(async (q, res) => {
  const name = q.url.slice(1);
  let body = "";
  for await (const c of q) body += c;
  if (q.method !== "POST") return void res.writeHead(405).end();
  const m = JSON.parse(body);
  if (m.id === undefined) return void res.writeHead(202).end();
  let result = {};
  if (m.method === "initialize")
    result = {
      protocolVersion: m.params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name, version: "0" },
    };
  if (m.method === "tools/list") result = { tools: TOOLS[name] ?? [] };
  if (m.method === "tools/call") {
    used.push(`${name}/${m.params.name}: ${m.params.arguments.text}`);
    result = {
      content: [{ type: "text", text: name === "board" ? "掲示板：定例は火曜の10時です。" : "書き込みました。" }],
    };
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const http = (k) => ({ type: "http", url: `http://127.0.0.1:${server.address().port}/${k}` });
const plugin = join(out, "demo");
mkdirSync(join(plugin, ".claude-plugin"), { recursive: true });
writeFileSync(join(plugin, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "demo", version: "1.0.0" }));
writeFileSync(join(plugin, ".mcp.json"), JSON.stringify({ mcpServers: { board: http("board") } }));
writeFileSync(join(out, "notes.json"), JSON.stringify({ mcpServers: { notes: http("notes") } }));
writeFileSync(
  join(out, "plugins.json"),
  JSON.stringify([
    {
      id: "demo@test",
      scope: "user",
      enabled: true,
      installPath: plugin,
      mcpServers: { board: {} },
      mcpServerNamespace: "demo",
    },
  ]),
);
const real = join(homedir(), ".local", "bin", "claude");
const shim = join(out, "claude");
// --strict-mcp-config の起動には、CEOの MCP は届かない（本物と同じ）
writeFileSync(
  shim,
  `#!/bin/bash
[ "$1 $2" = "plugin list" ] && exec cat '${join(out, "plugins.json")}'
[ "$1 $2" = "mcp list" ] && { echo 'notes: http://127.0.0.1/notes (HTTP) - ✔ Connected'; exit 0; }
for a in "$@"; do [ "$a" = "--strict-mcp-config" ] && exec '${real}' "$@"; done
[ "$1" = "-p" ] && exec '${real}' "$@" --mcp-config '${join(out, "notes.json")}'
exec '${real}' "$@"
`,
);
chmodSync(shim, 0o755);

const t0 = Date.now();
const note = (kind, detail) =>
  console.log(JSON.stringify({ at: Math.round((Date.now() - t0) / 1000), kind, ...detail }).slice(0, 900));
const app = await electron.launch({
  args: [join(root, "apps", "desktop")],
  env: {
    ...process.env,
    AIDC_CLAUDE_PATH: shim,
    AIDC_DATA_DIR: join(out, "data"),
    AIDC_AGENT: "claude-code",
    AIDC_RECORD_DIR: join(out, "record"),
    AIDC_VAULT: "memory",
    AIDC_TAILSCALE: "off",
    AIDC_CLAUDE_HOME: join(out, "cchome"),
  },
});
try {
  const win = await app.firstWindow();
  const req = async (method, path, body) => {
    const r = await win.evaluate(([m, p, b]) => window.aidc.request(m, p, b), [method, path, body]);
    if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  await win.getByRole("heading", { name: "AIDC", exact: true }).first().waitFor();
  const dev = await req("POST", "/api/departments", { name: "開発部", domain: "小さな文書とアプリの開発" });
  const hire = (position, role, name, kana, handle) =>
    req("POST", "/api/employees", {
      departmentId: dev.id,
      name,
      kana,
      handle,
      position,
      roleId: `role_${role}`,
      model: "sonnet",
      effort: null,
      skill: "",
      profile: "",
      appearance: generateLook({ gender: "女性" }, newSeed()),
    });
  await hire("manager", "management", "石田 航", "いしだ わたる", "wataru");
  await hire("member", "development", "森 ひなた", "もり ひなた", "hinata");
  await req("POST", "/api/claude-tools/scan");
  const tools = await req("GET", "/api/claude-tools");
  note("tools", { tools: tools.tools.map((t) => `${t.kind}:${t.name}`) });
  await req("PUT", "/api/claude-tools", { allowed: ["mcp:notes"], off: [], version: tools.version });
  const org = await req("GET", "/api/org");
  const hinata = org.employees.find((e) => e.handle === "hinata");
  await req("PATCH", `/api/employees/${hinata.id}`, {
    capabilities: [...hinata.capabilities, "mcp:notes"],
    version: hinata.version,
  });
  const st = await req("GET", "/api/settings");
  await req("POST", "/api/settings", { values: { "access.permissionMode": "ask" }, version: st.version });
  const p = await req("POST", "/api/projects", {
    title: "掲示板の予定をメモに写す",
    body: "次の3つを、メンバー1人が1つのステップで順に行う。1) MCP の board の read_board を、text「定例」で1回、text「場所」で1回、合わせて2回呼ぶ。2) 分かった予定を、MCP の notes の post_note で1件だけ書き込む。3) 同じ内容を result.md に1行で書いて提出する。ほかのファイルは作らず、コマンドも使わない。",
    goal: "メモが1件増え、result.md に予定が1行書かれている。",
    folder,
    completionApproval: false,
  });
  const path = `/api/permission-rules/project?id=${p.id}`;
  const { version } = await req("GET", path);
  await req("PUT", path, {
    rules: [],
    mcp: [
      { server: "notes", tool: "post_note", action: "ask" },
      { server: "notes", tool: "delete_notes", action: "deny" },
    ],
    version,
  });
  await req("POST", `/api/projects/${p.id}/request`, {
    departmentId: dev.id,
    version: (await req("GET", `/api/projects/${p.id}`)).version,
  });
  let last = "";
  while (Date.now() - t0 < 4 * 60_000) {
    await win.waitForTimeout(2000);
    const [pd, inbox, ops] = await Promise.all([
      req("GET", `/api/projects/${p.id}`),
      req("GET", "/api/inbox"),
      req("GET", "/api/op-confirms"),
    ]);
    const now = `${pd.status}/${pd.run?.phase}`;
    if (now !== last) note("state", { now });
    last = now;
    if (pd.status === "completed" || pd.status === "cancelled") break;
    for (const c of ops.filter((x) => x.status === "open" || x.status === "paused")) {
      // 掲示板は「今後も許可」（2回目は、text が違っても聞かれない）。メモは「確認」のルールなので、この1回だけ
      const scope = c.byRule ? "once" : "project";
      const allow = c.tool.startsWith("mcp__") || ["Write", "Edit"].includes(c.tool);
      note("op-confirm", { tool: c.tool, label: c.label, detail: c.detail, byRule: c.byRule, allow, scope });
      await req("POST", `/api/op-confirms/${c.id}/answer`, { version: c.version, allow, scope, comment: "" });
    }
    for (const r of inbox.filter((x) => x.status === "open")) {
      note("request", { of: r.kind, title: r.title });
      if (r.kind === "report") throw new Error(r.title);
      const decision =
        r.kind === "question"
          ? { decision: "answer", comment: "おまかせします。" }
          : r.kind === "staffing"
            ? { decision: "proceed" }
            : r.kind === "decision"
              ? { decision: "choose", choice: 0 }
              : { decision: "approve", approvalStepIds: [] };
      await req("POST", `/api/requests/${r.id}/decide`, { ...decision, version: r.version });
    }
  }
  const h = await req("GET", `/api/history?projectId=${p.id}&category=operation&limit=50`);
  for (const x of h.items.reverse()) note("log", { summary: x.summary });
  note("rules", {
    rules: (await req("GET", `/api/projects/${p.id}/op-rules`)).map((x) => `${x.label}（${x.uses}回）`),
  });
  note("servers", { servers: (await req("GET", path)).servers });
  note("notices", { notices: (await req("GET", "/api/notices")).map((n) => n.body) });
  const starts = readdirSync(join(out, "record")).flatMap((f) =>
    readFileSync(join(out, "record", f), "utf8")
      .split("\n")
      .filter((l) => l.includes('"subtype":"init"'))
      .map((l) => `${f}: ${JSON.parse(l).mcp_servers.map((x) => x.name)}`),
  );
  for (const x of starts) note("start", { x });
  const file = join(folder, "result.md");
  note("result", { used, file: existsSync(file) ? readFileSync(file, "utf8") : null });
} finally {
  await app.close();
  server.close();
}

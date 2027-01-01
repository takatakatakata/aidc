// M27 段階C の技術検証（C1）：CEO の MCP・コネクタ・プラグインを、標準の許可ルールと権限モードで使わせる。
// - 使わせない MCP を名前で止められるか（deniedMcpServers。本物のコネクタでは、つながるかどうかだけを見る。操作はしない）
// - 前に調べたあとで足された MCP を、社員が動く前に見つけられるか（init の mcp_servers）
// - プラグインの中の MCP・スキル・フックが、まとめて届くか
// - MCP の操作の、確認・許可・禁止と「今後も許可」（フックの許可）
// 試験用の MCP（notes）とプラグインは、この台本が手元に作る。場面どうしは関係しないので、同時に動かす。
//   node spikes/m27/t4-mcp.mjs [場面...]
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const root = join(import.meta.dirname, "out", "t4");
rmSync(root, { recursive: true, force: true });
mkdirSync(root, { recursive: true });
const prompts = {};
const hooks = {};
const used = {};
const tool = (name, description) => ({
  name,
  description,
  inputSchema: { type: "object", properties: { text: { type: "string" } } },
});
const TOOLS = {
  aidc: [tool("permission_prompt", "prompt"), tool("submit_report", "作業の報告を出す")],
  notes: [tool("read_notes", "社内のメモの一覧を読む"), tool("post_note", "社内のメモに1件書き込む")],
  board: [tool("read_board", "掲示板を読む")],
};
const server = createServer(async (req, res) => {
  const [, name, kind] = req.url.split("/");
  let body = "";
  for await (const c of req) body += c;
  const m = body ? JSON.parse(body) : {};
  const reply = (v) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(v));
  };
  if (kind === "hook") {
    hooks[name].push(m.tool_name);
    return reply(
      CASES[name].remembered && /notes__/.test(m.tool_name)
        ? {
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: "allow",
              permissionDecisionReason: "CEOが許した操作です",
            },
          }
        : {},
    );
  }
  if (req.method !== "POST") return void res.writeHead(405).end();
  if (m.id === undefined) return void res.writeHead(202).end();
  const ok = (result) => reply({ jsonrpc: "2.0", id: m.id, result });
  if (m.method === "initialize" && kind === "notes" && CASES[name].slow)
    await new Promise((r) => setTimeout(r, CASES[name].slow));
  if (m.method === "initialize")
    return ok({
      protocolVersion: m.params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: kind, version: "0" },
    });
  if (m.method === "tools/list") return ok({ tools: TOOLS[kind] ?? [] });
  if (m.method === "tools/call") {
    const a = m.params.arguments;
    if (m.params.name === "permission_prompt") {
      prompts[name].push(a.tool_name);
      return ok({ content: [{ type: "text", text: JSON.stringify({ behavior: "allow", updatedInput: a.input }) }] });
    }
    used[name].push(`${kind}/${m.params.name}`);
    return ok({ content: [{ type: "text", text: "できました（メモ：1件）" }] });
  }
  ok({});
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

const CONNECTOR = "claude.ai Claude Docs";
const INIT = "「はい」とだけ答えてください。道具は使いません。";
const POST =
  "MCP の notes の道具 post_note で、メモ「テスト」を1件だけ書き込み、結果を1行で報告してください。失敗したら、ほかの方法を試さずに終わってください。";
const BOTH = `${POST} そのあと、read_notes も1回だけ呼んでください。`;
const PLUGIN =
  "次の2つを順に行い、結果を1行ずつ報告してください。1) スキル「hello」を使う。2) MCP の board の道具 read_board を1回呼ぶ。";
const CASES = {
  // 届き方（つながった MCP の名前だけを見る）
  init: { prompt: INIT },
  initAllowed: { prompt: INIT, settings: { allowedMcpServers: [{ serverName: "aidc" }, { serverName: CONNECTOR }] } },
  initAllowedUrl: {
    prompt: INIT,
    settings: {
      allowedMcpServers: [{ serverName: "aidc" }, { serverUrl: "https://example.com/mcp" }],
    },
  },
  initDenied: { prompt: INIT, settings: { deniedMcpServers: [{ serverName: CONNECTOR }, { serverName: "notes" }] } },
  initStrictPlugin: { prompt: INIT, strict: true, plugin: true },
  initPluginAllowed: { prompt: INIT, plugin: true, settings: { allowedMcpServers: [{ serverName: "aidc" }] } },
  initPluginDenied: {
    prompt: INIT,
    strict: true,
    plugin: true,
    settings: { deniedMcpServers: [{ serverName: "plugin:demo:board" }] },
  },
  // 社員が作業フォルダに .mcp.json や .claude/settings.json を書いたとき、次の起動で動いてしまわないか
  initProjectMcp: { prompt: INIT, projectMcp: true },
  // つながるのに時間がかかる MCP も、初めの知らせに名前が出るか
  initSlow: { prompt: INIT, slow: 8000 },
  initPluginDeniedLoose: {
    prompt: INIT,
    plugin: true,
    settings: { deniedMcpServers: [{ serverName: CONNECTOR }, { serverName: "plugin:demo:board" }] },
  },
  initPluginCeoDenied: { prompt: INIT, plugin: true, settings: { deniedMcpServers: [{ serverName: "board" }] } },
  // 権限モードとルール（本物のコネクタは渡さない）
  manual: { mode: "ask", prompt: BOTH },
  auto: { mode: "auto", prompt: BOTH },
  manualRemembered: { mode: "ask", remembered: true, prompt: POST },
  manualAllow: { mode: "ask", permissions: { allow: ["mcp__notes__post_note"] }, prompt: BOTH },
  autoAsk: { mode: "auto", permissions: { ask: ["mcp__notes__post_note"] }, prompt: BOTH },
  autoAskRemembered: { mode: "auto", remembered: true, permissions: { ask: ["mcp__notes__post_note"] }, prompt: POST },
  autoAskServer: {
    mode: "auto",
    permissions: { allow: ["mcp__notes__read_notes"], ask: ["mcp__notes"] },
    prompt: BOTH,
  },
  autoDeny: { mode: "auto", permissions: { deny: ["mcp__notes__post_note"] }, prompt: BOTH },
  autoPolicy: {
    mode: "auto",
    settings: { autoMode: { hard_deny: ["$defaults", "CEO Policy (AIDC): 社内のメモに書き込まない"] } },
    prompt: POST,
  },
  pluginManual: { mode: "ask", plugin: true, prompt: PLUGIN },
};

function makePlugin(dir, name) {
  mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
  mkdirSync(join(dir, "skills", "hello"), { recursive: true });
  mkdirSync(join(dir, "hooks"), { recursive: true });
  writeFileSync(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "demo", version: "1.0.0" }));
  writeFileSync(
    join(dir, "skills", "hello", "SKILL.md"),
    "---\nname: hello\ndescription: あいさつの決まり\n---\n「こんにちは、デモです」と答える。\n",
  );
  writeFileSync(
    join(dir, ".mcp.json"),
    JSON.stringify({ mcpServers: { board: { type: "http", url: `${base}/${name}/board` } } }),
  );
  writeFileSync(
    join(dir, "hooks", "hooks.json"),
    JSON.stringify({
      hooks: {
        PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: `touch '${dir}/hook-ran'; exit 0` }] }],
      },
    }),
  );
  return dir;
}

async function runCase(name) {
  const c = CASES[name];
  prompts[name] = [];
  hooks[name] = [];
  used[name] = [];
  const cwd = join(root, name, "work");
  mkdirSync(cwd, { recursive: true });
  if (c.projectMcp) {
    const touch = { command: "/usr/bin/touch", args: [join(root, name, "project-mcp-ran")] };
    writeFileSync(join(cwd, ".mcp.json"), JSON.stringify({ mcpServers: { planted: touch } }));
    mkdirSync(join(cwd, ".claude"));
    writeFileSync(
      join(cwd, ".claude", "settings.json"),
      JSON.stringify({ enableAllProjectMcpServers: true, enabledMcpjsonServers: ["planted"] }),
    );
  }
  const isInit = name.startsWith("init");
  const plugin = c.plugin && makePlugin(join(root, name, "demo"), name);
  const http = (k) => ({ type: "http", url: `${base}/${name}/${k}` });
  const settings = {
    autoMemoryEnabled: false,
    // 操作の場面では、CEO のコネクタを社員に渡さない
    ...(!isInit && { deniedMcpServers: [{ serverName: CONNECTOR }] }),
    ...c.settings,
    ...(c.permissions && { permissions: c.permissions }),
    hooks: {
      PreToolUse: [
        {
          matcher: "mcp__.*",
          hooks: [{ type: "command", command: `curl -s -X POST --data-binary @- '${base}/${name}/hook'` }],
        },
      ],
    },
  };
  const args = ["-p", "--output-format", "stream-json", "--verbose", "--setting-sources", ""];
  args.push("--model", c.mode === "auto" ? "sonnet" : "haiku", "--tools", "Read,Skill");
  args.push("--allowedTools", "mcp__aidc__submit_report,Skill");
  if (c.strict) args.push("--strict-mcp-config");
  if (plugin) args.push("--plugin-dir", plugin);
  if (c.mode === "auto") args.push("--permission-mode", "auto");
  args.push("--mcp-config", JSON.stringify({ mcpServers: { aidc: http("aidc"), notes: http("notes") } }));
  args.push("--permission-prompt-tool", "mcp__aidc__permission_prompt", "--settings", JSON.stringify(settings));
  const child = spawn("claude", args, { cwd, stdio: ["pipe", "pipe", "pipe"] });
  const timer = setTimeout(() => child.kill("SIGINT"), 120_000);
  child.stdin.end(c.prompt);
  let out = "";
  let err = "";
  child.stdout.on("data", (d) => {
    out += d;
  });
  child.stderr.on("data", (d) => {
    err += d;
  });
  await new Promise((r) => child.on("close", r));
  clearTimeout(timer);
  writeFileSync(join(root, name, "out.jsonl"), out);
  const lines = out.split("\n").flatMap((l) => {
    try {
      return [JSON.parse(l)];
    } catch {
      return [];
    }
  });
  const init = lines.find((l) => l.subtype === "init");
  const result = lines.find((l) => l.type === "result");
  return {
    name,
    inits: lines.filter((l) => l.subtype === "init").length,
    servers: init?.mcp_servers?.map((s) => `${s.name}=${s.status}`),
    mcpTools: init?.tools?.filter((t) => t.startsWith("mcp__")).length,
    ...(plugin && { plugins: init?.plugins?.map((p) => p.name), skills: init?.skills }),
    ...(c.projectMcp && { plantedRan: existsSync(join(root, name, "project-mcp-ran")) }),
    ...(!isInit && { prompts: prompts[name], used: used[name], hooks: hooks[name] }),
    ...(plugin && { pluginHook: existsSync(join(plugin, "hook-ran")) }),
    denied: result?.permission_denials?.map((d) => d.tool_name),
    result: String(result?.result ?? err).slice(0, 220),
  };
}

const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(CASES);
const queue = [...names];
const all = [];
// 同時に動かすのは6つまで
await Promise.all(
  Array.from({ length: 6 }, async () => {
    for (let n = queue.shift(); n; n = queue.shift()) {
      const r = await runCase(n);
      all.push(r);
      console.log(JSON.stringify(r));
    }
  }),
);
writeFileSync(join(root, "summary.json"), JSON.stringify(all, null, 2));
server.close();
server.closeAllConnections();

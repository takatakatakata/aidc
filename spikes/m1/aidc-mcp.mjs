// T1/T6: AIDC 側の MCP サーバー（検証用の最小実装、stdio の JSON-RPC）
//  - approve: --permission-prompt-tool。許可の確認を AIDC が受け、方針で答える（実際は CEO に聞く）
//  - ask_member: 部長からメンバーへの依頼。AIDC がメンバーの claude -p を別に起動し、結果を返す
import { spawn } from "node:child_process";
import { appendFileSync, createWriteStream, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "out");
const log = (f, o) => appendFileSync(join(OUT, f), `${JSON.stringify({ at: new Date().toISOString(), ...o })}\n`);
const CLAUDE = process.env.AIDC_CLAUDE_PATH || join(process.env.HOME, ".local/bin/claude");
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
  {
    name: "ask_member",
    description: "部署のメンバーに作業を依頼し、完了報告を受け取る。member はメンバーのID（miki または ken）。",
    inputSchema: {
      type: "object",
      properties: {
        member: { type: "string", enum: ["miki", "ken"] },
        task: { type: "string", description: "依頼の内容" },
      },
      required: ["member", "task"],
    },
  },
];

function approve({ tool_name, input }) {
  const root = process.env.AIDC_WORKDIR || process.cwd();
  const p = input?.file_path;
  const inside =
    p &&
    (() => {
      const r = relative(root, resolve(root, p));
      return !r.startsWith("..") && !isAbsolute(r);
    })();
  const allow = (tool_name === "Write" || tool_name === "Edit") && inside;
  const ans = allow
    ? { behavior: "allow", updatedInput: input }
    : { behavior: "deny", message: `CEO が許可しませんでした（${tool_name}）` };
  log("approve-log.jsonl", { tool_name, input, ans });
  return JSON.stringify(ans);
}

function askMember({ member, task }) {
  const cwd = mkdtempSync(join(tmpdir(), `aidc-m1-member-${member}-`));
  const name = `t6-member-${member}-${Date.now()}`;
  const out = createWriteStream(join(OUT, `${name}.jsonl`));
  const persona = {
    miki: "あなたはAIDCの企画部のメンバー「みき」です。依頼に簡潔に答え、最後に完了報告を1行で書きます。",
    ken: "あなたはAIDCの企画部のメンバー「けん」です。依頼に簡潔に答え、最後に完了報告を1行で書きます。",
  }[member];
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("CLAUDE_CODE_") || k === "CLAUDECODE") delete env[k];
  const start = Date.now();
  return new Promise((res) => {
    const child = spawn(
      CLAUDE,
      [
        "-p",
        task,
        "--output-format",
        "stream-json",
        "--verbose",
        "--model",
        "haiku",
        "--effort",
        "low",
        "--tools",
        "Read",
        "--append-system-prompt",
        persona,
        "--strict-mcp-config",
      ],
      { cwd, env, stdio: ["ignore", "pipe", "pipe"] },
    );
    let result = null;
    createInterface({ input: child.stdout }).on("line", (l) => {
      out.write(`${l}\n`);
      try {
        const m = JSON.parse(l);
        if (m.type === "result") result = m;
      } catch {}
    });
    child.on("close", (code) => {
      out.end();
      log("member-log.jsonl", {
        member,
        task,
        code,
        ms: Date.now() - start,
        session_id: result?.session_id,
        cost: result?.total_cost_usd,
        file: name,
      });
      res(result?.result ?? `メンバーの作業が失敗しました（終了コード ${code}）`);
    });
  });
}

createInterface({ input: process.stdin }).on("line", async (line) => {
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    return;
  }
  log("mcp-log.jsonl", { method: m.method, params: m.params });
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
    const { name, arguments: a } = m.params;
    const text = name === "approve" ? approve(a) : name === "ask_member" ? await askMember(a) : `不明な道具：${name}`;
    return send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text }] } });
  }
  send({ jsonrpc: "2.0", id: m.id, result: {} });
});

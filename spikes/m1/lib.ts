// M1 技術検証の共通部品：claude -p を起動し、stream-json を out/ に記録する
import { type ChildProcess, spawn } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const HERE = dirname(fileURLToPath(import.meta.url));
export const OUT = join(HERE, "out");
export const CLAUDE = process.env.AIDC_CLAUDE_PATH ?? join(process.env.HOME ?? "", ".local/bin/claude");
mkdirSync(OUT, { recursive: true });

// 検証用の作業フォルダ（Git の外）
export function workdir(name: string): string {
  return mkdtempSync(join(tmpdir(), `aidc-m1-${name}-`));
}

// このセッション（Claude Code の中）から起動するため、親の Claude Code の環境変数を外す
export function cleanEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k.startsWith("CLAUDE_CODE_") || k === "CLAUDECODE" || k.startsWith("CLAUDE_AGENT_")) delete env[k];
  }
  delete env.ANTHROPIC_API_KEY;
  return env;
}

export type Line = { t: number; msg: Record<string, unknown> };
export type Run = {
  child: ChildProcess;
  lines: Line[];
  stderr: string;
  done: Promise<{ code: number | null; signal: NodeJS.Signals | null; ms: number }>;
  on: (pred: (m: Record<string, unknown>) => boolean) => Promise<Record<string, unknown>>;
  send: (text: string) => void;
};

export function run(
  name: string,
  args: string[],
  opts: { cwd: string; stdin?: "pipe" | "ignore"; prompt?: string } = { cwd: process.cwd() },
): Run {
  const file = join(OUT, `${name}.jsonl`);
  writeFileSync(file, "");
  writeFileSync(join(OUT, `${name}.args.json`), JSON.stringify({ args, cwd: opts.cwd, prompt: opts.prompt }, null, 2));
  const start = Date.now();
  const child = spawn(CLAUDE, args, {
    cwd: opts.cwd,
    env: cleanEnv(),
    stdio: [opts.prompt !== undefined ? "pipe" : (opts.stdin ?? "ignore"), "pipe", "pipe"],
  });
  // 依頼文は標準入力で渡す（--tools などの複数値の指定に依頼文が吸い込まれないように）
  if (opts.prompt !== undefined) child.stdin?.end(opts.prompt);
  const lines: Line[] = [];
  const waiters: { pred: (m: Record<string, unknown>) => boolean; res: (m: Record<string, unknown>) => void }[] = [];
  let buf = "";
  let stderr = "";
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    buf += chunk;
    let i = buf.indexOf("\n");
    while (i >= 0) {
      const raw = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      i = buf.indexOf("\n");
      if (!raw) continue;
      appendFileSync(file, `${raw}\n`);
      try {
        const msg = JSON.parse(raw) as Record<string, unknown>;
        lines.push({ t: Date.now() - start, msg });
        for (const w of [...waiters])
          if (w.pred(msg)) {
            waiters.splice(waiters.indexOf(w), 1);
            w.res(msg);
          }
      } catch {
        /* 行の途中 */
      }
    }
  });
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (c: string) => {
    stderr += c;
  });
  const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null; ms: number }>((res) => {
    child.on("close", (code, signal) => {
      writeFileSync(join(OUT, `${name}.stderr.txt`), stderr);
      res({ code, signal, ms: Date.now() - start });
    });
  });
  return {
    child,
    lines,
    get stderr() {
      return stderr;
    },
    done,
    on: (pred) =>
      new Promise((res) => {
        const hit = lines.find((l) => pred(l.msg));
        if (hit) res(hit.msg);
        else waiters.push({ pred, res });
      }),
    send: (text) => {
      child.stdin?.write(
        `${JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text }] } })}\n`,
      );
    },
  };
}

export const BASE = ["-p", "--output-format", "stream-json", "--verbose"];
export const CHEAP = ["--model", "haiku", "--effort", "low"];

// 種類ごとの件数と、結果の主な項目をまとめる
export function summarize(lines: Line[]) {
  const kinds: Record<string, number> = {};
  for (const { msg } of lines) {
    const k = [msg.type, msg.subtype].filter(Boolean).join(":");
    kinds[k] = (kinds[k] ?? 0) + 1;
  }
  const init = lines.find((l) => l.msg.type === "system" && l.msg.subtype === "init")?.msg;
  const result = lines.find((l) => l.msg.type === "result")?.msg;
  const tools = lines.flatMap(({ msg }) => {
    const c = (msg.message as { content?: unknown[] } | undefined)?.content;
    return Array.isArray(c)
      ? c.filter((b) => (b as { type?: string }).type === "tool_use").map((b) => (b as { name: string }).name)
      : [];
  });
  return {
    kinds,
    init: init && {
      model: init.model,
      permissionMode: init.permissionMode,
      apiKeySource: init.apiKeySource,
      tools: init.tools,
      mcp_servers: init.mcp_servers,
      agents: init.agents,
      cwd: init.cwd,
    },
    result: result && {
      subtype: result.subtype,
      is_error: result.is_error,
      session_id: result.session_id,
      num_turns: result.num_turns,
      duration_ms: result.duration_ms,
      total_cost_usd: result.total_cost_usd,
      usage: result.usage,
      permission_denials: result.permission_denials,
      result: typeof result.result === "string" ? result.result.slice(0, 300) : result.result,
    },
    tools,
    firstTextMs: lines.find(({ msg }) => msg.type === "assistant")?.t,
  };
}

export function report(name: string, data: unknown) {
  writeFileSync(join(OUT, `${name}.summary.json`), JSON.stringify(data, null, 2));
  console.log(`\n=== ${name} ===\n${JSON.stringify(data, null, 2)}`);
}

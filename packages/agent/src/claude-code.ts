import { execFile, spawn } from "node:child_process";
import type { AgentStatus } from "@aidc/shared";
import type { AgentConnector, AgentRunRequest } from "./connector.ts";
import { type AgentEvent, createLineParser, toEvents } from "./events.ts";
import { locateClaude } from "./locate.ts";

/**
 * インストール済みの Claude Code を `claude -p` で起動する接続先（Q010・Q067）。
 * - Claude Code は改変・同梱せず、利用者が導入しログインしたものを使う。
 * - ログイン情報（トークン）は読み取らない。--bare はサブスクリプションのログインを使わないため付けない。
 * 起動の細かな引数と出力の扱いは、技術検証T1（開発計画 M1）で確かめて仕上げる。
 */
export class ClaudeCodeConnector implements AgentConnector {
  readonly mode = "claude-code" as const;
  /** command を省略すると、起動のたびに Claude Code の場所を探す（あとから入れても見つけられる） */
  constructor(private readonly command?: string) {}

  private resolve(): string | undefined {
    return this.command ?? locateClaude();
  }

  status(): Promise<AgentStatus> {
    const command = this.resolve();
    if (!command) {
      return Promise.resolve({
        mode: this.mode,
        available: false,
        detail: "Claude Code が見つかりません。導入してログインしてください",
      });
    }
    return new Promise((resolve) => {
      execFile(command, ["--version"], { timeout: 10_000 }, (err, stdout) => {
        const apiKey = Boolean(process.env.ANTHROPIC_API_KEY);
        if (err) {
          resolve({
            mode: this.mode,
            available: false,
            detail: "Claude Code が見つかりません。導入してログインしてください",
          });
          return;
        }
        resolve({
          mode: this.mode,
          available: true,
          version: stdout.trim(),
          detail: apiKey
            ? "APIキーの環境変数が設定されているため、従量課金で実行されます"
            : "Claude Code のログインで実行します",
        });
      });
    });
  }

  async *run(request: AgentRunRequest): AsyncIterable<AgentEvent> {
    const args = ["-p", request.prompt, "--output-format", "stream-json", "--verbose"];
    if (request.model) args.push("--model", request.model);
    if (request.sessionId) args.push("--resume", request.sessionId);
    const command = this.resolve();
    if (!command) {
      yield { kind: "finished", ok: false, error: "Claude Code が見つかりません。導入してログインしてください" };
      return;
    }
    const child = spawn(command, args, {
      cwd: request.cwd,
      signal: request.signal,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const parser = createLineParser();
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (d: string) => {
      stderr += d;
    });
    const exit = new Promise<number | null>((resolve) => {
      child.on("close", resolve);
      child.on("error", () => resolve(null));
    });
    let finished = false;
    for await (const chunk of child.stdout.setEncoding("utf8")) {
      for (const m of parser.push(chunk as string)) {
        for (const e of toEvents(m)) {
          if (e.kind === "finished") finished = true;
          yield e;
        }
      }
    }
    for (const m of parser.end()) for (const e of toEvents(m)) yield e;
    const code = await exit;
    if (!finished) {
      yield {
        kind: "finished",
        ok: false,
        error: request.signal?.aborted
          ? "中断しました"
          : `Claude Code が終了しました（終了コード ${code ?? "不明"}）${stderr ? `: ${stderr.slice(0, 500)}` : ""}`,
      };
    }
  }
}

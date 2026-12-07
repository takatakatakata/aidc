import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { AgentStatus } from "@aidc/shared";
import type { AgentConnector, AgentRunRequest } from "./connector.ts";
import { type AgentEvent, createLineParser, toEvents } from "./events.ts";

/** 場面の名前。「場面」か「一連の流れ/社員-回」の形（例：m2-flow/misaki-01） */
const KEY = /^[a-z0-9-]+(\/[a-z0-9-]+)?$/;

/**
 * 記録済みの応答を再生する試験用の接続先。
 * 場面ごとに Claude Code の stream-json 出力（1行1メッセージ）を <dir>/<場面>.jsonl に置く。
 * 実際のAIを使わずに、完了・承認待ち・失敗・中断などを同じ条件で再現する（要件定義書「試験用の応答」）。
 *
 * AIが呼んだ AIDC の道具（mcp__aidc__*）は request.toolHandler で実際の処理に通し、
 * ファイルの書き込み（Write）は作業フォルダの中に再現する。これで一連の流れを実際の状態で確かめられる。
 */
export class ReplayConnector implements AgentConnector {
  readonly mode = "replay" as const;
  constructor(private readonly dir: string) {}

  async status(): Promise<AgentStatus> {
    return { mode: this.mode, available: existsSync(this.dir), detail: "試験用の応答を再生します" };
  }

  async *run(request: AgentRunRequest): AsyncIterable<AgentEvent> {
    const key = request.replayKey ?? "default";
    if (!KEY.test(key)) throw new Error(`場面の名前が不正です: ${key}`);
    const file = join(this.dir, `${key}.jsonl`);
    if (!existsSync(file)) throw new Error(`記録済みの応答がありません: ${key}`);
    const parser = createLineParser();
    const messages = [...parser.push(readFileSync(file, "utf8")), ...parser.end()];
    const handled = new Set<string>();
    for (const m of messages) {
      if (request.signal?.aborted) {
        yield { kind: "finished", ok: false, reason: "aborted", error: "中断しました" };
        return;
      }
      for (const e of toEvents(m)) {
        // 道具の結果は、記録したものではなく、いま実際に処理した結果を返す
        if (e.kind === "tool-result" && e.toolUseId && handled.has(e.toolUseId)) continue;
        yield e;
        if (e.kind !== "tool" || e.parentToolUseId) continue;
        const input = (e.input ?? {}) as Record<string, unknown>;
        if (e.name.startsWith("mcp__aidc__") && request.toolHandler) {
          const res = await request.toolHandler(e.name.slice("mcp__aidc__".length), input);
          if (e.id) handled.add(e.id);
          yield { kind: "tool-result", toolUseId: e.id, isError: Boolean(res.isError), text: res.text };
        } else if (e.name === "Write" && typeof input.file_path === "string" && typeof input.content === "string") {
          const res = writeInside(request.cwd, input.file_path, input.content);
          if (e.id) handled.add(e.id);
          yield { kind: "tool-result", toolUseId: e.id, isError: !res.ok, text: res.text };
        }
      }
    }
  }
}

/** 作業フォルダの中にだけ書く。記録時の絶対パスは、ファイル名を作業フォルダに置き直す */
function writeInside(cwd: string, filePath: string, content: string) {
  const rel = isAbsolute(filePath) ? (filePath.split(/[\\/]/).pop() ?? "") : filePath;
  const target = resolve(cwd, rel);
  const r = relative(cwd, target);
  if (!rel || r.startsWith("..") || isAbsolute(r)) return { ok: false, text: "作業フォルダの外には書けません" };
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
  return { ok: true, text: `File created successfully at: ${target}` };
}

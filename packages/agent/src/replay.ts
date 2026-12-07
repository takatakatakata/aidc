import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentStatus } from "@aidc/shared";
import type { AgentConnector, AgentRunRequest } from "./connector.ts";
import { type AgentEvent, createLineParser, toEvents } from "./events.ts";

/**
 * 記録済みの応答を再生する試験用の接続先。
 * 場面ごとに Claude Code の stream-json 出力（1行1メッセージ）を <dir>/<場面>.jsonl に置く。
 * 実際のAIを使わずに、完了・承認待ち・失敗・中断などを同じ条件で再現する（要件定義書「試験用の応答」）。
 */
export class ReplayConnector implements AgentConnector {
  readonly mode = "replay" as const;
  constructor(private readonly dir: string) {}

  async status(): Promise<AgentStatus> {
    return { mode: this.mode, available: existsSync(this.dir), detail: "試験用の応答を再生します" };
  }

  async *run(request: AgentRunRequest): AsyncIterable<AgentEvent> {
    const key = request.replayKey ?? "default";
    if (!/^[a-z0-9-]+$/.test(key)) throw new Error(`場面の名前が不正です: ${key}`);
    const file = join(this.dir, `${key}.jsonl`);
    if (!existsSync(file)) throw new Error(`記録済みの応答がありません: ${key}`);
    const parser = createLineParser();
    const messages = [...parser.push(readFileSync(file, "utf8")), ...parser.end()];
    for (const m of messages) {
      if (request.signal?.aborted) {
        yield { kind: "finished", ok: false, reason: "aborted", error: "中断しました" };
        return;
      }
      for (const e of toEvents(m)) yield e;
    }
  }
}

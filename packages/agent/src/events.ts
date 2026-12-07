// Claude Code の出力（--output-format stream-json の1行1メッセージ）を、AIDCで扱う形に変換する。
// 出力の細かな形は技術検証T1（開発計画 M1）で実物を記録して確かめ、ここを合わせる。

/** Claude Code が1行ごとに出すJSON。未知の項目も失わないよう、そのまま保持する */
export interface StreamMessage {
  type: string;
  subtype?: string;
  [key: string]: unknown;
}

export type AgentEvent =
  | { kind: "started"; sessionId?: string; model?: string }
  | { kind: "text"; text: string }
  | { kind: "tool"; name: string; input: unknown }
  | {
      kind: "finished";
      ok: boolean;
      sessionId?: string;
      /** APIで実行した場合の参考の料金（サブスクリプションの請求額ではない。Q083） */
      costUsd?: number;
      error?: string;
    }
  | { kind: "other"; message: StreamMessage };

interface ContentBlock {
  type: string;
  text?: string;
  name?: string;
  input?: unknown;
}

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

/** 1つのメッセージを0個以上のイベントに変換する */
export function toEvents(m: StreamMessage): AgentEvent[] {
  if (m.type === "system" && m.subtype === "init") {
    return [{ kind: "started", sessionId: str(m.session_id), model: str(m.model) }];
  }
  if (m.type === "assistant") {
    const content = (m.message as { content?: ContentBlock[] } | undefined)?.content ?? [];
    return content.flatMap((b): AgentEvent[] => {
      if (b.type === "text" && b.text) return [{ kind: "text", text: b.text }];
      if (b.type === "tool_use" && b.name) return [{ kind: "tool", name: b.name, input: b.input }];
      return [];
    });
  }
  if (m.type === "result") {
    const ok = m.subtype === "success" && m.is_error !== true;
    return [
      {
        kind: "finished",
        ok,
        sessionId: str(m.session_id),
        costUsd: typeof m.total_cost_usd === "number" ? m.total_cost_usd : undefined,
        error: ok ? undefined : (str(m.result) ?? m.subtype),
      },
    ];
  }
  return [{ kind: "other", message: m }];
}

/**
 * 細切れに届く標準出力を行に区切り、JSONとして読む。
 * 途中で切れた行は次の塊と合わせて読む。JSONでない行は捨てずに other として返す。
 */
export function createLineParser() {
  let buffer = "";
  const parseLine = (line: string): StreamMessage | undefined => {
    const t = line.trim();
    if (!t) return undefined;
    try {
      const v = JSON.parse(t) as unknown;
      if (v && typeof v === "object" && typeof (v as StreamMessage).type === "string") {
        return v as StreamMessage;
      }
      return { type: "unknown", raw: t };
    } catch {
      return { type: "unparsed", raw: t };
    }
  };
  return {
    push(chunk: string): StreamMessage[] {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      return lines.map(parseLine).filter((m): m is StreamMessage => m !== undefined);
    },
    end(): StreamMessage[] {
      const rest = parseLine(buffer);
      buffer = "";
      return rest ? [rest] : [];
    },
  };
}

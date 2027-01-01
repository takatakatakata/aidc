// Claude Code の出力（--output-format stream-json の1行1メッセージ）を、AIDCで扱う形に変換する。
// 形は技術検証T1・T6（開発計画 M1、Claude Code 2.1.337）で記録した実物（fixtures/*.jsonl）に合わせている。

/** Claude Code が1行ごとに出すJSON。未知の項目も失わないよう、そのまま保持する */
export interface StreamMessage {
  type: string;
  subtype?: string;
  [key: string]: unknown;
}

/** 利用枠の1つ（5時間ごとの枠、週の枠など）。Q083 */
export interface LimitWindow {
  /** Claude Code の枠の名前（例：five_hour、seven_day） */
  name: string;
  /** 使用率（0〜1） */
  utilization?: number;
  /** リセット予定（ISO 8601） */
  resetsAt?: string;
  /** allowed（使える）など、Claude Code が返す状態 */
  status?: string;
}

/** 終わり方。画面の案内と、再開してよいかの判断に使う */
export type FinishReason = "completed" | "aborted" | "not-logged-in" | "limit" | "error";

export type AgentEvent =
  | {
      kind: "started";
      sessionId?: string;
      model?: string;
      tools?: string[];
      /** つながった MCP（AIDC の道具・プラグインの中のものも含む） */
      mcpServers?: { name: string; status: string }[];
    }
  /** 起動したプロセス（グループの番号）。AIDCが落ちたときに、再起動後に探して止めるために記録する */
  | { kind: "process"; pid: number }
  /** 文章の途中経過（--include-partial-messages のときだけ届く） */
  | { kind: "delta"; text: string }
  | { kind: "text"; text: string; parentToolUseId?: string }
  | { kind: "tool"; id?: string; name: string; input: unknown; parentToolUseId?: string }
  | { kind: "tool-result"; toolUseId?: string; isError: boolean; text: string }
  | { kind: "limit"; status?: string; windows: LimitWindow[] }
  /**
   * 裏で動く作業（UltraCode のワークフローなど。Q127）の始まり・途中経過・終わり。tokens はサブエージェントの
   * それまでのトークン数の合計（result の料金には入らない。技術検証 UltraCode t1）
   */
  | {
      kind: "background";
      taskId: string;
      state: "started" | "progress" | "done";
      status?: string;
      description?: string;
      tokens?: number;
    }
  | {
      kind: "finished";
      ok: boolean;
      reason?: FinishReason;
      sessionId?: string;
      /** APIで実行した場合の参考の料金（サブスクリプションの請求額ではない。Q083） */
      costUsd?: number;
      /** 許可されずに実行されなかった道具（名前と、ファイルの道具ならそのパス、コマンドならその内容） */
      denied?: { tool: string; target: string }[];
      result?: string;
      error?: string;
    }
  | { kind: "other"; message: StreamMessage };

interface ContentBlock {
  type: string;
  id?: string;
  text?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  is_error?: boolean;
  content?: unknown;
}

const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const num = (v: unknown) => (typeof v === "number" ? v : undefined);
const blocks = (m: StreamMessage) => {
  const c = (m.message as { content?: unknown } | undefined)?.content;
  return Array.isArray(c) ? (c as ContentBlock[]) : [];
};
const toIso = (sec: unknown) => (typeof sec === "number" ? new Date(sec * 1000).toISOString() : undefined);
const resultText = (c: unknown): string =>
  typeof c === "string"
    ? c
    : Array.isArray(c)
      ? c.map((b) => (typeof (b as ContentBlock).text === "string" ? (b as ContentBlock).text : "")).join("")
      : "";

const NOT_LOGGED_IN = /not logged in|please run \/login/i;
/** 利用枠の上限に達したときの文言（例：「Claude AI usage limit reached|1765000000」「You've hit your limit · resets 3pm」
 *  「You've hit your 5-hour limit · resets 5am (Asia/Tokyo)」。枠の名前が入る形は M20 段階C で見つかった） */
export const LIMIT_REACHED = /usage limit|hit your (?:[\w-]+ )?limit|limit reached|rate limit/i;
export const NOT_LOGGED_IN_MESSAGE =
  "Claude Code にログインしていません。ターミナルで claude を起動し、/login でログインしてください";

/** 裏で動く作業の知らせ（system の subtype）と、イベントの state の対応 */
const BACKGROUND_STATE: Record<string, "started" | "progress" | "done" | undefined> = {
  task_started: "started",
  task_progress: "progress",
  task_notification: "done",
};

/** 1つのメッセージを0個以上のイベントに変換する */
export function toEvents(m: StreamMessage): AgentEvent[] {
  if (m.type === "system" && m.subtype === "init") {
    return [
      {
        kind: "started",
        sessionId: str(m.session_id),
        model: str(m.model),
        tools: Array.isArray(m.tools) ? (m.tools as string[]) : undefined,
        ...(Array.isArray(m.mcp_servers) && {
          mcpServers: (m.mcp_servers as { name?: unknown; status?: unknown }[]).flatMap((s) =>
            typeof s?.name === "string" ? [{ name: s.name, status: str(s.status) ?? "" }] : [],
          ),
        }),
      },
    ];
  }
  // 裏で動く作業：task_started → task_progress（何回か）→ task_notification（完了の知らせ）。task_updated は
  // task_notification と同じ内容なので読まない（技術検証 UltraCode t1）
  const state = m.type === "system" ? BACKGROUND_STATE[m.subtype ?? ""] : undefined;
  const taskId = str(m.task_id);
  // 始まりの知らせは task_type でワークフロー（local_workflow）だけにする。裏で動かしたコマンド（ローカルサーバーなど）の
  // タスクまで数えると、終わらないサーバーが残った作業を「ワークフローが動いている」とみなして切り上げられなくなる
  const taskType = str(m.task_type);
  if (state && taskId && !(state === "started" && taskType !== undefined && taskType !== "local_workflow")) {
    const usage = (m.usage ?? {}) as { total_tokens?: unknown };
    // 完了の知らせには description がなく、summary（「Dynamic workflow "…" completed」など）に入る
    const description = str(m.description) ?? (state === "done" ? str(m.summary) : undefined);
    const status = str(m.status);
    const tokens = num(usage.total_tokens);
    return [
      {
        kind: "background",
        taskId,
        state,
        ...(status !== undefined && { status }),
        ...(description !== undefined && { description }),
        ...(tokens !== undefined && { tokens }),
      },
    ];
  }
  if (m.type === "stream_event") {
    const ev = m.event as { type?: string; delta?: { type?: string; text?: string } } | undefined;
    if (ev?.type === "content_block_delta" && ev.delta?.type === "text_delta" && ev.delta.text) {
      return [{ kind: "delta", text: ev.delta.text }];
    }
    return [];
  }
  if (m.type === "assistant") {
    const parent = str(m.parent_tool_use_id);
    return blocks(m).flatMap((b): AgentEvent[] => {
      if (b.type === "text" && b.text)
        return [{ kind: "text", text: b.text, ...(parent && { parentToolUseId: parent }) }];
      if (b.type === "tool_use" && b.name) {
        return [{ kind: "tool", id: b.id, name: b.name, input: b.input, ...(parent && { parentToolUseId: parent }) }];
      }
      return [];
    });
  }
  if (m.type === "user") {
    const results = blocks(m).filter((b) => b.type === "tool_result");
    if (results.length === 0) return [{ kind: "other", message: m }];
    return results.map((b) => ({
      kind: "tool-result",
      toolUseId: b.tool_use_id,
      isError: b.is_error === true,
      text: resultText(b.content),
    }));
  }
  if (m.type === "rate_limit_event") {
    const info = (m.rate_limit_info ?? {}) as {
      status?: string;
      unifiedWindows?: Record<string, { utilization?: number; resetsAt?: number; status?: string }>;
    };
    const windows = Object.entries(info.unifiedWindows ?? {}).map(([name, w]) => ({
      name,
      utilization: num(w.utilization),
      resetsAt: toIso(w.resetsAt),
      status: str(w.status),
    }));
    return [{ kind: "limit", status: str(info.status), windows }];
  }
  if (m.type === "result") {
    const text = str(m.result);
    const terminal = str(m.terminal_reason) ?? "";
    const ok = m.subtype === "success" && m.is_error !== true;
    const reason: FinishReason = ok
      ? "completed"
      : terminal.startsWith("aborted")
        ? "aborted"
        : text && NOT_LOGGED_IN.test(text)
          ? "not-logged-in"
          : text && LIMIT_REACHED.test(text)
            ? "limit"
            : "error";
    const denials = Array.isArray(m.permission_denials)
      ? (m.permission_denials as { tool_name?: string; tool_input?: Record<string, unknown> }[]).map((d) => ({
          tool: d.tool_name ?? "",
          target: str(d.tool_input?.file_path) ?? str(d.tool_input?.notebook_path) ?? str(d.tool_input?.command) ?? "",
        }))
      : [];
    return [
      {
        kind: "finished",
        ok,
        reason,
        sessionId: str(m.session_id),
        costUsd: num(m.total_cost_usd),
        ...(denials.length > 0 && { denied: denials }),
        ...(ok && text !== undefined && { result: text }),
        ...(!ok && {
          error:
            reason === "aborted"
              ? "中断しました"
              : reason === "not-logged-in"
                ? NOT_LOGGED_IN_MESSAGE
                : reason === "limit"
                  ? `使用制限に達しました（${text}）`
                  : (text ?? m.subtype),
        }),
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

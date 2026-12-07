import type { AgentMode, AgentStatus } from "@aidc/shared";
import type { AgentEvent } from "./events.ts";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface AgentRunRequest {
  /** 社員への指示 */
  prompt: string;
  /** 作業フォルダ。AIはこの中だけで作業する */
  cwd: string;
  /** 使うモデル（例：sonnet、opus） */
  model?: string;
  /** 推論の強さ */
  effort?: Effort;
  /** 使える道具。省略すると読み書きだけ（Bash は渡さない。T2） */
  tools?: string[];
  /** 確認なしで使ってよい道具（例：AIDCのMCPの道具） */
  allowedTools?: string[];
  /** 続きから再開するときのセッション */
  sessionId?: string;
  /** 新しく始めるときに付けるセッションのID（UUID）。記録と再開のために AIDC 側で決める */
  newSessionId?: string;
  /** 役割・スキルなど、社員ごとの指示文（Claude Code の既定の指示文に足す） */
  appendSystemPrompt?: string;
  /** AIDC の MCP サーバーの設定（JSON の文字列） */
  mcpConfig?: string;
  /** 許可の確認を答える道具（例：mcp__aidc__approve）。省略すると確認が要る操作は自動で拒否する */
  permissionPromptTool?: string;
  /** Bash を渡すときに、OS の砂場で書き込み先と通信先を制限する（T2） */
  sandbox?: boolean;
  /** 途中経過の文字を細かく受け取る */
  partial?: boolean;
  /** 試験用の応答を再生するときの場面の名前 */
  replayKey?: string;
  signal?: AbortSignal;
}

/** AIへの接続。接続部分をここに集め、差し替えられるようにする（Q010） */
export interface AgentConnector {
  readonly mode: AgentMode;
  status(): Promise<AgentStatus>;
  run(request: AgentRunRequest): AsyncIterable<AgentEvent>;
}

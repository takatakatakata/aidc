import type { AgentMode, AgentStatus } from "@aidc/shared";
import type { AgentEvent } from "./events.ts";

export interface AgentRunRequest {
  /** 社員への指示 */
  prompt: string;
  /** 作業フォルダ。AIはこの中だけで作業する */
  cwd: string;
  /** 使うモデル（例：sonnet、opus） */
  model?: string;
  /** 続きから再開するときのセッション */
  sessionId?: string;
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

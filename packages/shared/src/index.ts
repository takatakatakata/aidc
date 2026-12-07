// 画面と実行サービスで共有する型。画面は実行サービスのAPIだけを通して操作する（要件定義書 Q096）。

/** AIの接続方式。試験では記録済みの応答を再生し、実際の利用ではインストール済みのClaude Codeを起動する（Q010） */
export type AgentMode = "replay" | "claude-code";

export interface AgentStatus {
  mode: AgentMode;
  /** 接続先が使える状態か */
  available: boolean;
  /** 画面に出す説明。例：「試験用の応答を再生します」 */
  detail: string;
  /** Claude Codeのバージョン（検出できた場合） */
  version?: string;
  /** Claude Code にログインしているか（確かめられた場合） */
  loggedIn?: boolean;
  /** 認証の種類（claude.ai など）。ログイン情報そのものは扱わない（Q067） */
  authMethod?: string;
  /** サブスクリプションのプラン（max、pro など） */
  plan?: string;
}

export interface StoreStatus {
  ok: boolean;
  /** 保存データの版（移行のたびに上がる） */
  schemaVersion: number;
}

/** GET /api/health の応答 */
export interface HealthResponse {
  ok: true;
  appVersion: string;
  startedAt: string;
  store: StoreStatus;
  agent: AgentStatus;
}

/** 実行サービスへの接続情報。PCの画面にはpreload経由で渡す */
export interface ServiceConnection {
  baseUrl: string;
  token: string;
}

export const API_PREFIX = "/api";

/** 実行サービスのAPIの応答 */
export interface ApiResult<T = unknown> {
  status: number;
  body: T;
}

/**
 * PCの画面に preload が渡す橋渡し。合言葉（トークン）は画面に渡さず、
 * Electron のメインプロセスが実行サービスへ中継する。
 */
export interface AidcBridge {
  request<T = unknown>(
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    body?: unknown,
  ): Promise<ApiResult<T>>;
}

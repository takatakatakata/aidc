import type { Game, Mark, MoveError } from "./game.ts";

export const MAX_MESSAGE_BYTES = 1024;
export const MAX_MESSAGES_PER_SECOND = 10;

/** 部屋は全体でこの数まで */
export const MAX_ROOMS = 100;
/** 同じ接続元から同時につなげる数（番号を送る前の接続も数える） */
export const MAX_CONNECTIONS_PER_SOURCE = 20;
/** 同じ接続元が、下の幅の間に部屋を作れる回数 */
export const MAX_CREATES_PER_WINDOW = 10;
/** 部屋を作る回数を数える幅 */
export const CREATE_WINDOW_MS = 600_000;

/** サーバーが接続の生存を確かめる間隔 */
export const HEARTBEAT_MS = 10_000;
/**
 * この時間なにも届かなければ、切れた接続とみなす（サーバーも画面も同じ）。
 * 画面はサーバーの ping を受け取ったときに返事をするので、裏のタブでタイマーが遅くなっても返事は遅れない
 */
export const SILENCE_TIMEOUT_MS = 25_000;

/** 接続を閉じる理由の番号 */
export const CLOSE = {
  unsupported: 1003,
  rateLimit: 1008,
  tooBig: 1009,
  replaced: 4001,
  full: 4003,
  gone: 4004,
  silent: 4008,
  tooMany: 4029,
} as const;

export type ClientMessage =
  | { type: "join"; code: string; token: string }
  | { type: "move"; cell: number }
  | { type: "rematch" }
  | { type: "ping" }
  | { type: "pong" };

export type ServerMessage =
  | { type: "state"; you: Mark; game: Game; ready: boolean; opponentOnline: boolean }
  | { type: "rejected"; reason: MoveError | "waiting" }
  | { type: "ping" }
  | { type: "pong" };

/** 部屋を作れなかったときの応答（POST /api/rooms） */
export type CreateError = { error: "rooms" } | { error: "rate"; retryAfter: number };

const TOKEN_PATTERN = /^[0-9a-f]{32}$/;

/** 形のおかしいメッセージは null（中身は記録しない） */
export function parseClientMessage(text: string): ClientMessage | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  const m = data as Record<string, unknown>;
  switch (m.type) {
    case "join":
      return typeof m.code === "string" && typeof m.token === "string" && TOKEN_PATTERN.test(m.token)
        ? { type: "join", code: m.code, token: m.token }
        : null;
    case "move":
      return typeof m.cell === "number" ? { type: "move", cell: m.cell } : null;
    case "rematch":
      return { type: "rematch" };
    case "ping":
      return { type: "ping" };
    case "pong":
      return { type: "pong" };
    default:
      return null;
  }
}

/** 直近1秒の送信数を数える。上限を超えたら false */
export function allowMessage(times: number[], now: number): boolean {
  while (times.length && now - times[0]! >= 1000) times.shift();
  if (times.length >= MAX_MESSAGES_PER_SECOND) return false;
  times.push(now);
  return true;
}

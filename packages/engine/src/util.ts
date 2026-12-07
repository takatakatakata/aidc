import { randomBytes } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";

/** 内部の識別子。表示には使わない */
export const newId = (prefix: string) => `${prefix}_${randomBytes(9).toString("base64url")}`;

export const now = () => new Date().toISOString();

/** 1行を読む */
export function one<T>(db: DatabaseSync, sql: string, ...params: SQLInputValue[]): T | undefined {
  return db.prepare(sql).get(...params) as T | undefined;
}

/** 複数行を読む */
export function all<T>(db: DatabaseSync, sql: string, ...params: SQLInputValue[]): T[] {
  return db.prepare(sql).all(...params) as T[];
}

export function run(db: DatabaseSync, sql: string, ...params: SQLInputValue[]) {
  return db.prepare(sql).run(...params);
}

/** まとめて書き込む。途中で失敗したらすべて取り消す */
export function tx<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const r = fn();
    db.exec("COMMIT");
    return r;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

/** 操作を受け付けられないときのエラー。API は status で応答する */
export class OperationError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 502 = 400,
    readonly stale = false,
  ) {
    super(message);
  }
}

export const STALE_MESSAGE = "すでに対応済みか、内容が更新されています。最新の状態を確認してください";

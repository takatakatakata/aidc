import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { LATEST_SCHEMA_VERSION, type Migration, migrations } from "./migrations.ts";

export * from "./backup.ts";
export type { Migration };
export { LATEST_SCHEMA_VERSION, migrations };

export interface OpenOptions {
  /**
   * 未適用の移行があるとき、移行の前に呼ぶ（更新の前のバックアップを作る）。
   * 新しく作った保存データ（版0）では呼ばない
   */
  beforeMigrate?: (db: DatabaseSync, from: number, to: number) => void;
  /** 移行しない（バックアップの中の保存データを、そのままの版で書き換えるとき） */
  noMigrate?: boolean;
}

export interface Store {
  readonly db: DatabaseSync;
  readonly path: string;
  schemaVersion(): number;
  getSetting(key: string): string | undefined;
  setSetting(key: string, value: string): void;
  /** 文章を保存する時点で機密値を伏せる関数（SQL の aidc_mask）。null なら何も変えない */
  setMasker(fn: ((text: string) => string) | null): void;
  masker(): ((text: string) => string) | null;
  close(): void;
}

/**
 * SQLite を開き、未適用の移行を順に適用する。
 * path に ":memory:" を渡すと、試験用にメモリ上で開く。
 */
export function openStore(path: string, list: readonly Migration[] = migrations, opts: OpenOptions = {}): Store {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  // 機密値を伏せる関数（移行 版12 のトリガーが使う）。伏せ方は実行管理が setMasker で決める
  let masker: ((text: string) => string) | null = null;
  db.function("aidc_mask", { deterministic: false }, (v) =>
    typeof v === "string" && masker ? masker(v) : (v as string | null),
  );
  const from = readVersion(db);
  const to = list.at(-1)?.version ?? 0;
  try {
    if (!opts.noMigrate) {
      if (opts.beforeMigrate && from > 0 && from < to) opts.beforeMigrate(db, from, to);
      migrate(db, list);
    }
  } catch (e) {
    db.close();
    throw e;
  }

  return {
    db,
    path,
    schemaVersion: () => readVersion(db),
    getSetting(key) {
      const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
      return row?.value;
    },
    setSetting(key, value) {
      db.prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
      ).run(key, value);
    },
    setMasker(fn) {
      masker = fn;
    },
    masker: () => masker,
    close: () => db.close(),
  };
}

function readVersion(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  return row.user_version;
}

/** 現在の版より新しい移行を、それぞれ1つのトランザクションで適用する */
export function migrate(db: DatabaseSync, list: readonly Migration[]): void {
  const current = readVersion(db);
  const latest = list.at(-1)?.version ?? 0;
  if (current > latest) {
    throw new Error(
      `保存データの版（${current}）がこのアプリの対応する版（${latest}）より新しいため開けません。アプリを更新してください。`,
    );
  }
  for (const m of list) {
    if (m.version <= current) continue;
    // 表を作り直すときは、外部キーの確認を止める（トランザクションの外でしか切り替えられない）
    if (m.rebuild) db.exec("PRAGMA foreign_keys = OFF;");
    // 前からある食い違いでは止めない（この移行で増えたときだけ取り消す）
    const before = m.rebuild ? db.prepare("PRAGMA foreign_key_check").all().length : 0;
    db.exec("BEGIN");
    try {
      db.exec(m.sql);
      if (m.rebuild) {
        const broken = db.prepare("PRAGMA foreign_key_check").all().length - before;
        if (broken > 0) throw new Error(`外部キーの整合が取れません（${broken}件）`);
      }
      db.exec(`PRAGMA user_version = ${m.version}`);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw new Error(`保存データの移行（版${m.version}：${m.description}）に失敗しました: ${String(e)}`);
    } finally {
      if (m.rebuild) db.exec("PRAGMA foreign_keys = ON;");
    }
  }
}

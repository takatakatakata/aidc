// バックアップと復元（要件定義書 Q021・Q034）。
// 1回分のバックアップは、保存データ（仕事の記録と設定。SQLite）と、AIDC が管理するファイル
// （資料室の資料 libraries/ と、回ごとの作業フォルダ workspaces/）の組とし、manifest.json に
// 作った日時・理由・アプリの版・保存データの版・Claude Code の版を添える。
// CEO が選んだ専用フォルダと Claude Code のログインは含めず、復元の後につなぎ直しが要る対象として示す。

import {
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type BackupReason = "update" | "daily" | "manual" | "restore";

/** 外部の作業フォルダ（専用フォルダ）。バックアップに含めないため、復元の後に確かめる */
export interface BackupFolder {
  projectId: string;
  title: string;
  path: string;
}

export interface BackupManifest {
  id: string;
  createdAt: string;
  reason: BackupReason;
  appVersion: string;
  /** 保存データの版（PRAGMA user_version） */
  schemaVersion: number;
  claudeCodeVersion: string | null;
  /** 設定の版（settings_history の最大） */
  settingsVersion: number;
  counts: { projects: number; documents: number; files: number; bytes: number };
  folders: BackupFolder[];
}

/** 保存データのファイル名（データ領域の直下） */
export const DB_FILE = "aidc.sqlite";
/** AIDC が管理するファイルの置き場（データ領域の直下） */
export const MANAGED_DIRS = ["libraries", "workspaces"] as const;
/**
 * 作業フォルダの中で、道具が作る大きなフォルダ（ライブラリと一時ファイル。M15・Q117）。入れ直せば戻るため、
 * バックアップに写さず、伏せ字の対象にもしない（ライブラリのファイルを書き換えないため）
 */
export const TOOL_DIRS: ReadonlySet<string> = new Set([".aidc-cache", "node_modules", ".venv", "__pycache__"]);
/** 自動で作ったバックアップを残す数 */
export const KEEP_AUTOMATIC = 7;

export const backupsDir = (dataDir: string) => join(dataDir, "backups");

const REASONS: BackupReason[] = ["update", "daily", "manual", "restore"];

/** 2026-12-08T01:02:03.456Z → 20261208-010203 */
const stamp = (iso: string) => iso.replace(/[-:]/g, "").replace("T", "-").slice(0, 15);

export interface CreateBackupOptions {
  dataDir: string;
  /** 開いている保存データ。VACUUM INTO で、その時点の一貫した写しを作る */
  db: DatabaseSync;
  reason: BackupReason;
  appVersion: string;
  claudeCodeVersion?: string | null;
  now?: Date;
  /** 文章のファイルを写すときに機密値を伏せる（作業フォルダの元の値をバックアップに残さない） */
  mask?: ((text: string) => string) | null;
}

/**
 * バックアップを作る。途中で失敗しても半端なものが一覧に出ないよう、作業用の名前で作ってから名前を変える。
 * ファイルは、できるかぎり複製（APFS のクローン）で写して容量を節約する。元を書き換えても写しは変わらない
 */
export function createBackup(o: CreateBackupOptions): BackupManifest {
  const createdAt = (o.now ?? new Date()).toISOString();
  const root = backupsDir(o.dataDir);
  mkdirSync(root, { recursive: true });
  let id = `${stamp(createdAt)}-${o.reason}`;
  for (let i = 2; existsSync(join(root, id)); i++) id = `${stamp(createdAt)}-${o.reason}-${i}`;
  const tmp = join(root, `.tmp-${id}`);
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  try {
    const dbPath = join(tmp, DB_FILE);
    o.db.exec(`VACUUM INTO '${dbPath.replaceAll("'", "''")}'`);
    const info = inspect(dbPath);
    let files = 0;
    let bytes = statSync(dbPath).size;
    for (const dir of MANAGED_DIRS) {
      const src = join(o.dataDir, dir);
      if (!existsSync(src)) continue;
      const r = copyTree(src, join(tmp, "files", dir), o.mask ?? undefined);
      files += r.files;
      bytes += r.bytes;
    }
    const manifest: BackupManifest = {
      id,
      createdAt,
      reason: o.reason,
      appVersion: o.appVersion,
      schemaVersion: info.schemaVersion,
      claudeCodeVersion: o.claudeCodeVersion ?? null,
      settingsVersion: info.settingsVersion,
      counts: { projects: info.projects, documents: info.documents, files, bytes },
      folders: info.folders,
    };
    writeFileSync(join(tmp, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    renameSync(tmp, join(root, id));
    return manifest;
  } catch (e) {
    rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
}

/** バックアップの一覧（新しい順）。作りかけや壊れたものは出さない */
export function listBackups(dataDir: string): BackupManifest[] {
  const root = backupsDir(dataDir);
  if (!existsSync(root)) return [];
  const out: BackupManifest[] = [];
  for (const name of readdirSync(root)) {
    if (name.startsWith(".")) continue;
    const m = readManifest(join(root, name));
    if (m && m.id === name && existsSync(join(root, name, DB_FILE))) out.push(m);
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
}

export function findBackup(dataDir: string, id: string): BackupManifest | undefined {
  if (!/^[\w-]+$/.test(id)) return undefined;
  return listBackups(dataDir).find((b) => b.id === id);
}

function readManifest(dir: string): BackupManifest | undefined {
  try {
    const m = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as BackupManifest;
    return typeof m.id === "string" && REASONS.includes(m.reason) ? m : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 自動で作ったもの（毎日・更新の前・復元の直前）は直近 keep 回分を残す。更新の前に作ったもののうち最新の1回分は
 * 残す（更新に失敗したときに戻る先）。手動のものは利用者が消すまで残す。消したバックアップの id を返す
 */
export function pruneBackups(dataDir: string, keep = KEEP_AUTOMATIC): string[] {
  const list = listBackups(dataDir);
  const latestUpdate = list.find((b) => b.reason === "update")?.id;
  const auto = list.filter((b) => b.reason !== "manual");
  const removed: string[] = [];
  for (const b of auto.slice(keep)) {
    if (b.id === latestUpdate) continue;
    rmSync(join(backupsDir(dataDir), b.id), { recursive: true, force: true });
    removed.push(b.id);
  }
  return removed;
}

export function deleteBackup(dataDir: string, id: string): boolean {
  const b = findBackup(dataDir, id);
  if (!b) return false;
  rmSync(join(backupsDir(dataDir), b.id), { recursive: true, force: true });
  return true;
}

/**
 * バックアップの保存データとファイルで、データ領域を置き換える。保存データは閉じてから呼ぶ。
 * まず作業用の場所に写してから入れ替えるため、写す途中で失敗しても今のデータは残る。
 * 移行（新しい版への）は、このあと保存データを開くときに行われる
 */
export function restoreFiles(dataDir: string, id: string, latestSchema: number): BackupManifest {
  const b = findBackup(dataDir, id);
  if (!b) throw new Error(`バックアップ「${id}」が見つかりません`);
  if (b.schemaVersion > latestSchema) {
    throw new Error(
      `このバックアップの保存データの版（${b.schemaVersion}）は、このアプリの対応する版（${latestSchema}）より新しいため復元できません。アプリを更新してから復元してください。`,
    );
  }
  const src = join(backupsDir(dataDir), b.id);
  const stage = join(dataDir, ".restore-new");
  const old = join(dataDir, ".restore-old");
  rmSync(stage, { recursive: true, force: true });
  rmSync(old, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });
  cpSync(join(src, DB_FILE), join(stage, DB_FILE));
  for (const dir of MANAGED_DIRS) {
    const from = join(src, "files", dir);
    if (existsSync(from)) copyTree(from, join(stage, dir));
  }
  // 入れ替え。古いものは .restore-old に退避してから消す
  mkdirSync(old, { recursive: true });
  for (const name of [DB_FILE, `${DB_FILE}-wal`, `${DB_FILE}-shm`, ...MANAGED_DIRS]) {
    const cur = join(dataDir, name);
    if (existsSync(cur)) renameSync(cur, join(old, name));
  }
  for (const name of [DB_FILE, ...MANAGED_DIRS]) {
    const next = join(stage, name);
    if (existsSync(next)) renameSync(next, join(dataDir, name));
  }
  rmSync(stage, { recursive: true, force: true });
  rmSync(old, { recursive: true, force: true });
  return b;
}

/** 写しの保存データから、一覧に出す数と、つなぎ直しが要る専用フォルダを読む */
function inspect(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const ok = (db.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check;
    if (ok !== "ok") throw new Error(`バックアップの保存データを確かめられません（${ok}）`);
    const has = (t: string) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(t));
    const cols = (t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
    const count = (sql: string) => (db.prepare(sql).get() as { n: number | null }).n ?? 0;
    const projectCols = has("projects") ? cols("projects") : [];
    const live = projectCols.includes("deleted_at") ? " WHERE deleted_at IS NULL" : "";
    return {
      schemaVersion: (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version,
      settingsVersion: has("settings_history") ? count("SELECT max(version) AS n FROM settings_history") : 0,
      projects: has("projects") ? count(`SELECT count(*) AS n FROM projects${live}`) : 0,
      documents: has("documents") ? count("SELECT count(*) AS n FROM documents") : 0,
      folders: projectCols.includes("folder")
        ? (
            db
              .prepare(
                `SELECT id, title, folder FROM projects WHERE folder <> ''${live ? " AND deleted_at IS NULL" : ""}`,
              )
              .all() as { id: string; title: string; folder: string }[]
          ).map((p) => ({ projectId: p.id, title: p.title, path: p.folder }))
        : [],
    };
  } finally {
    db.close();
  }
}

/** フォルダを写す。ファイルは、できればクローン（書き込むまで容量を使わない写し）にする。mask があれば文章を伏せる */
function copyTree(src: string, dst: string, mask?: (text: string) => string): { files: number; bytes: number } {
  let files = 0;
  let bytes = 0;
  mkdirSync(dst, { recursive: true });
  for (const e of readdirSync(src, { withFileTypes: true })) {
    const from = join(src, e.name);
    const to = join(dst, e.name);
    if (e.isDirectory()) {
      if (TOOL_DIRS.has(e.name)) continue;
      const r = copyTree(from, to, mask);
      files += r.files;
      bytes += r.bytes;
    } else if (e.isFile()) {
      const size = statSync(from).size;
      const text = mask && size <= 20 * 1024 * 1024 ? textOf(readFileSync(from)) : undefined;
      const masked = text === undefined || !mask ? undefined : mask(text);
      if (masked !== undefined && masked !== text) writeFileSync(to, masked);
      else copyFileSync(from, to, constants.COPYFILE_FICLONE);
      files++;
      bytes += size;
    }
    // シンボリックリンクなどは写さない（データ領域の外を指しうるため）
  }
  return { files, bytes };
}

/** 文章として扱えるファイルか。NUL を含まず、UTF-8 として読めるもの */
export function textOf(buf: Buffer): string | undefined {
  if (buf.subarray(0, 8000).includes(0)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return undefined;
  }
}

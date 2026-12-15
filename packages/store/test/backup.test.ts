import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  backupsDir,
  createBackup,
  DB_FILE,
  deleteBackup,
  LATEST_SCHEMA_VERSION,
  listBackups,
  migrations,
  openStore,
  pruneBackups,
  restoreFiles,
} from "../src/index.ts";

const dirs: string[] = [];
const dataDir = () => {
  const d = mkdtempSync(join(tmpdir(), "aidc-backup-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const write = (path: string, text: string) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
};

describe("バックアップ", () => {
  it("保存データとAIDCが管理するファイルを組にして、版と数を記録する", () => {
    const dir = dataDir();
    const store = openStore(join(dir, DB_FILE));
    store.setSetting("company.name", "サンプル商事");
    write(join(dir, "libraries", "company", "doc1", "1", "a.md"), "# 資料");
    write(join(dir, "workspaces", "run1", "draft.md"), "途中");
    write(join(dir, "run", "x.mcp.json"), "合言葉を含む");
    // 社員の道具が作るライブラリと一時ファイル（入れ直せば戻る）
    write(join(dir, "workspaces", "run1", "node_modules", "left-pad", "index.js"), "x");
    write(join(dir, "workspaces", "run1", ".aidc-cache", "npm", "x"), "x");
    write(join(dir, "workspaces", "run1", ".venv", "bin", "python"), "x");
    const b = createBackup({
      dataDir: dir,
      db: store.db,
      reason: "manual",
      appVersion: "1.2.3",
      claudeCodeVersion: "2.1.0",
    });
    store.close();

    expect(b).toMatchObject({
      reason: "manual",
      appVersion: "1.2.3",
      claudeCodeVersion: "2.1.0",
      schemaVersion: LATEST_SCHEMA_VERSION,
      counts: { files: 2 },
    });
    const root = join(backupsDir(dir), b.id);
    expect(existsSync(join(root, DB_FILE))).toBe(true);
    expect(readFileSync(join(root, "files", "libraries", "company", "doc1", "1", "a.md"), "utf8")).toBe("# 資料");
    // 元を書き換えても、写しは変わらない
    writeFileSync(join(dir, "libraries", "company", "doc1", "1", "a.md"), "書き換えた");
    expect(readFileSync(join(root, "files", "libraries", "company", "doc1", "1", "a.md"), "utf8")).toBe("# 資料");
    // 実行の合言葉などの一時的なファイルは含めない
    expect(existsSync(join(root, "files", "run"))).toBe(false);
    for (const d of ["node_modules", ".aidc-cache", ".venv"])
      expect(existsSync(join(root, "files", "workspaces", "run1", d))).toBe(false);
    expect(listBackups(dir).map((x) => x.id)).toEqual([b.id]);
  });

  it("自動のものは直近7回を残し、更新の前の最新1回分と手動のものは残す", () => {
    const dir = dataDir();
    const store = openStore(join(dir, DB_FILE));
    const at = (i: number) => new Date(Date.UTC(2026, 11, 1, 0, i));
    const mk = (reason: "update" | "daily" | "manual", i: number) =>
      createBackup({ dataDir: dir, db: store.db, reason, appVersion: "x", now: at(i) }).id;
    const update = mk("update", 0);
    const manual = mk("manual", 1);
    const daily = Array.from({ length: 9 }, (_, i) => mk("daily", i + 2));
    store.close();
    const removed = pruneBackups(dir);
    const left = listBackups(dir).map((b) => b.id);
    expect(left).toContain(update);
    expect(left).toContain(manual);
    expect(left.filter((id) => id.endsWith("daily"))).toEqual(daily.slice(2).reverse());
    expect(removed).toEqual(daily.slice(0, 2).reverse());
    expect(deleteBackup(dir, manual)).toBe(true);
    expect(deleteBackup(dir, "../etc")).toBe(false);
  });

  it("復元すると、保存データと資料・作業フォルダがバックアップの時点に戻る", () => {
    const dir = dataDir();
    let store = openStore(join(dir, DB_FILE));
    store.setSetting("company.name", "前の名前");
    write(join(dir, "libraries", "company", "doc1", "1", "a.md"), "第1版");
    write(join(dir, "workspaces", "run1", "draft.md"), "途中");
    const b = createBackup({ dataDir: dir, db: store.db, reason: "daily", appVersion: "x" });
    // バックアップのあとの変更
    store.setSetting("company.name", "後の名前");
    write(join(dir, "libraries", "company", "doc2", "1", "b.md"), "あとで足した資料");
    write(join(dir, "workspaces", "run1", "draft.md"), "書き換えた");
    store.close();

    restoreFiles(dir, b.id, LATEST_SCHEMA_VERSION);
    store = openStore(join(dir, DB_FILE));
    expect(store.getSetting("company.name")).toBe("前の名前");
    store.close();
    expect(readFileSync(join(dir, "workspaces", "run1", "draft.md"), "utf8")).toBe("途中");
    expect(existsSync(join(dir, "libraries", "company", "doc2"))).toBe(false);
    expect(existsSync(join(dir, ".restore-old"))).toBe(false);
    // バックアップは残る
    expect(listBackups(dir).map((x) => x.id)).toEqual([b.id]);
  });

  it("このアプリより新しい版の保存データは復元しない", () => {
    const dir = dataDir();
    const store = openStore(join(dir, DB_FILE));
    const b = createBackup({ dataDir: dir, db: store.db, reason: "manual", appVersion: "x" });
    store.close();
    expect(() => restoreFiles(dir, b.id, LATEST_SCHEMA_VERSION - 1)).toThrow(/より新しいため復元できません/);
  });

  it("移行が要るときだけ、移行の前に呼び出す", () => {
    const dir = dataDir();
    const path = join(dir, DB_FILE);
    const calls: [number, number][] = [];
    const hook = { beforeMigrate: (_db: unknown, from: number, to: number) => calls.push([from, to]) };
    openStore(path, migrations.slice(0, 3), hook).close(); // 新しく作るときは呼ばない
    openStore(path, migrations, hook).close();
    openStore(path, migrations, hook).close(); // 移行がなければ呼ばない
    expect(calls).toEqual([[3, LATEST_SCHEMA_VERSION]]);
  });
});

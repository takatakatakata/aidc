import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LATEST_SCHEMA_VERSION, openStore } from "../src/index.ts";

const dirs: string[] = [];
const tempDb = () => {
  const dir = mkdtempSync(join(tmpdir(), "aidc-store-"));
  dirs.push(dir);
  return join(dir, "nested", "aidc.sqlite");
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("openStore", () => {
  it("新しいファイルを作り、最新の版まで移行する", () => {
    const store = openStore(tempDb());
    expect(store.schemaVersion()).toBe(LATEST_SCHEMA_VERSION);
    store.close();
  });

  it("開き直しても移行を重ねて適用しない", () => {
    const path = tempDb();
    const a = openStore(path);
    a.setSetting("company.name", "サンプル商事");
    a.close();
    const b = openStore(path);
    expect(b.schemaVersion()).toBe(LATEST_SCHEMA_VERSION);
    expect(b.getSetting("company.name")).toBe("サンプル商事");
    b.close();
  });

  it("設定を上書きできる", () => {
    const store = openStore(":memory:");
    store.setSetting("k", "1");
    store.setSetting("k", "2");
    expect(store.getSetting("k")).toBe("2");
    expect(store.getSetting("missing")).toBeUndefined();
    store.close();
  });

  it("失敗した移行は途中まで適用せず、版も上げない", () => {
    const path = tempDb();
    const broken = [
      { version: 1, description: "正常", sql: "CREATE TABLE a (x INTEGER);" },
      { version: 2, description: "壊れた移行", sql: "CREATE TABLE b (y INTEGER); SELECT * FROM nope;" },
    ];
    expect(() => openStore(path, broken)).toThrow(/版2/);
    const store = openStore(path, broken.slice(0, 1));
    expect(store.schemaVersion()).toBe(1);
    const tables = store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'b'").all();
    expect(tables).toHaveLength(0);
    store.close();
  });

  it("アプリより新しい版のデータは開かない", () => {
    const path = tempDb();
    openStore(path, [
      { version: 1, description: "a", sql: "CREATE TABLE a (x INTEGER);" },
      { version: 2, description: "b", sql: "CREATE TABLE b (x INTEGER);" },
    ]).close();
    expect(() => openStore(path, [{ version: 1, description: "a", sql: "CREATE TABLE a (x INTEGER);" }])).toThrow(
      /アプリを更新/,
    );
  });
});

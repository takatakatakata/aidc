import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LATEST_SCHEMA_VERSION, migrations, openStore } from "../src/index.ts";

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

  it("表を作り直す移行では、参照されている行を残したまま作り直し、外部キーの確認を戻す", () => {
    const path = tempDb();
    const list = [
      {
        version: 1,
        description: "親と子",
        sql: `CREATE TABLE p (id TEXT PRIMARY KEY, kind TEXT CHECK (kind IN ('a'))) STRICT;
              CREATE TABLE c (id TEXT PRIMARY KEY, p_id TEXT REFERENCES p(id)) STRICT;
              INSERT INTO p VALUES ('p1', 'a'); INSERT INTO c VALUES ('c1', 'p1');`,
      },
      {
        version: 2,
        description: "親の CHECK を広げる",
        rebuild: true,
        sql: `CREATE TABLE p_new (id TEXT PRIMARY KEY, kind TEXT CHECK (kind IN ('a', 'b'))) STRICT;
              INSERT INTO p_new SELECT * FROM p; DROP TABLE p; ALTER TABLE p_new RENAME TO p;`,
      },
    ];
    const store = openStore(path, list);
    expect(store.schemaVersion()).toBe(2);
    store.db.exec("INSERT INTO p VALUES ('p2', 'b')");
    expect(store.db.prepare("SELECT p_id FROM c").all()).toEqual([{ p_id: "p1" }]);
    expect(store.db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
    expect(() => store.db.exec("INSERT INTO c VALUES ('c2', 'nope')")).toThrow(/FOREIGN KEY/);
    store.close();
  });

  it("作り直しで外部キーの整合が崩れる移行は適用しない", () => {
    const path = tempDb();
    const list = [
      {
        version: 1,
        description: "親と子",
        sql: `CREATE TABLE p (id TEXT PRIMARY KEY) STRICT;
              CREATE TABLE c (id TEXT PRIMARY KEY, p_id TEXT REFERENCES p(id)) STRICT;
              INSERT INTO p VALUES ('p1'); INSERT INTO c VALUES ('c1', 'p1');`,
      },
      {
        version: 2,
        description: "親の行を落とす",
        rebuild: true,
        sql: "CREATE TABLE p_new (id TEXT PRIMARY KEY) STRICT; DROP TABLE p; ALTER TABLE p_new RENAME TO p;",
      },
    ];
    expect(() => openStore(path, list)).toThrow(/外部キーの整合/);
    const store = openStore(path, list.slice(0, 1));
    expect(store.db.prepare("SELECT id FROM p").all()).toEqual([{ id: "p1" }]);
    store.close();
  });

  it("接続をアクセス権限にまとめる移行：GitHub の接続があれば、アプリ全体で使える操作に GitHub を足す", () => {
    const before = migrations.filter((m) => m.version < 22);
    const open = (setup: (db: ReturnType<typeof openStore>["db"]) => void) => {
      const path = tempDb();
      const a = openStore(path, before);
      setup(a.db);
      a.close();
      const b = openStore(path);
      const v = b.getSetting("access.capabilities");
      b.close();
      return v;
    };
    const connect = "INSERT INTO connections (id, kind) VALUES ('github', 'github')";
    // 接続がなければ変えない
    expect(open(() => {})).toBeUndefined();
    // 既定のまま（保存していない）なら、既定に GitHub を足して保存する
    expect(open((db) => db.exec(connect))).toBe("web,command,browser,github");
    // 選んだ値があれば、その値に足す。何も選んでいなければ GitHub だけ
    expect(
      open((db) => {
        db.exec(connect);
        db.exec("INSERT INTO settings (key, value) VALUES ('access.capabilities', 'web')");
      }),
    ).toBe("web,github");
    expect(
      open((db) => {
        db.exec(connect);
        db.exec("INSERT INTO settings (key, value) VALUES ('access.capabilities', '')");
      }),
    ).toBe("github");
  });

  it("並列作業の移行：これまでの計画書のステップは「1つ前のステップのあと」になり、順のまま進む", () => {
    const m23 = migrations.find((m) => m.version === 23);
    if (!m23) throw new Error("移行23がありません");
    const path = tempDb();
    const base = {
      version: 1,
      description: "計画書のステップ（移行23の前の形の一部）",
      sql: `CREATE TABLE plan_steps (id TEXT PRIMARY KEY, plan_id TEXT NOT NULL, seq INTEGER NOT NULL) STRICT;
            INSERT INTO plan_steps VALUES ('a1', 'pa', 1), ('a2', 'pa', 2), ('a3', 'pa', 3), ('b1', 'pb', 1);`,
    };
    const store = openStore(path, [base, { ...m23, version: 2 }]);
    expect(store.db.prepare("SELECT id, depends_on, area FROM plan_steps ORDER BY id").all()).toEqual([
      { id: "a1", depends_on: "[]", area: "" },
      { id: "a2", depends_on: "[1]", area: "" },
      { id: "a3", depends_on: "[2]", area: "" },
      { id: "b1", depends_on: "[]", area: "" },
    ]);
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

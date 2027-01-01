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

  it("移行25：続けた会話の通算の料金を、1回ごとの料金に直す", () => {
    const path = tempDb();
    const before = openStore(
      path,
      migrations.filter((m) => m.version < 25),
    );
    before.db.exec("PRAGMA foreign_keys = OFF");
    const add = before.db.prepare(
      "INSERT INTO agent_runs (id, employee_id, session_id, status, cost_usd, started_at) VALUES (?, 'e', ?, 'completed', ?, ?)",
    );
    add.run("a1", "s1", 0.2, "2026-12-15T00:00:01Z");
    add.run("a2", "s1", null, "2026-12-15T00:00:02Z"); // 止まって料金が分からない回
    add.run("a3", "s1", 0.5, "2026-12-15T00:00:03Z");
    add.run("a4", "s1", 0.6, "2026-12-15T00:00:04Z");
    add.run("b1", "s2", 0.3, "2026-12-15T00:00:02Z");
    add.run("c1", null, 0.1, "2026-12-15T00:00:02Z");
    before.close();
    const after = openStore(path);
    const cost = Object.fromEntries(
      (after.db.prepare("SELECT id, cost_usd FROM agent_runs").all() as { id: string; cost_usd: number | null }[]).map(
        (r) => [r.id, r.cost_usd === null ? null : Math.round(r.cost_usd * 1000) / 1000],
      ),
    );
    expect(cost).toEqual({ a1: 0.2, a2: null, a3: 0.3, a4: 0.1, b1: 0.3, c1: 0.1 });
    after.close();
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

  it("部署の権限を、部長とメンバーが実際に使えていたものだけ、1人ずつの権限に写す（版26）", () => {
    const path = tempDb();
    const before = openStore(
      path,
      migrations.filter((m) => m.version < 26),
    );
    const db = before.db;
    db.exec(`
      INSERT INTO roles (id, name, position) VALUES ('r', '役割', 'member');
      INSERT INTO departments (id, name, domain, policy, allowed) VALUES
        ('d1', '既定のまま', '', '', NULL),
        ('d2', '開発部', '', '', '["web","command","packages","github:o/r:branch","github:o/x:read"]');
      INSERT INTO departments (id, name, domain, policy, allowed, status) VALUES ('d3', '解体', '', '', '["web"]', 'dissolved');
    `);
    const add = db.prepare(
      "INSERT INTO employees (id, handle, name, position, role_id, department_id, capabilities, status) VALUES (?, ?, ?, ?, 'r', ?, ?, ?)",
    );
    const person = (id: string, position: string, dept: string | null, caps: string, status = "active") =>
      add.run(id, id, id, position, dept, caps, status);
    person("ceo", "ceo", null, "[]");
    person("b1", "manager", "d1", "[]");
    person("m1", "member", "d1", "[]");
    person("b2", "manager", "d2", '["ios","browser"]');
    person("m2", "member", "d2", '["github:o/r:main","github:o/x:read","web"]');
    person("free", "member", null, '["ios"]');
    person("gone", "member", null, "[]", "dismissed");
    const option = (label: string) => ({
      label,
      impact: "部署の全員が、ほかのプロジェクトでも「Web検索・閲覧」を使えます",
    });
    const request = db.prepare(
      "INSERT INTO ceo_requests (id, from_id, kind, title, options, status) VALUES (?, 'b1', 'decision', 't', ?, ?)",
    );
    request.run("q1", JSON.stringify([option("部署に持たせる（部員全員）")]), "open");
    request.run("q2", JSON.stringify([option("部署に持たせる（部員全員）")]), "decided");
    const ops = [
      { kind: "create_department", name: "新", allowed: ["web"], n: null, ok: true },
      { kind: "hire", name: "a", capabilities: ["packages"], department: null, appearance: { parts: { a: "b" } } },
      { kind: "assign", handle: "free" },
    ];
    db.prepare("INSERT INTO proposals (id, title, ops, status) VALUES ('p', 't', ?, 'open')").run(JSON.stringify(ops));
    const draft = db.prepare("INSERT INTO form_drafts (id, kind, data) VALUES (?, 'hire', ?)");
    draft.run("f1", JSON.stringify({ form: { name: "x", capabilities: [] } }));
    draft.run("f2", JSON.stringify({ form: { name: "y", capabilities: ["ios"] } }));
    before.close();

    const s = openStore(
      path,
      migrations.filter((m) => m.version <= 26),
    ).db;
    const people = s.prepare("SELECT id, capabilities, version FROM employees").all() as {
      id: string;
      capabilities: string;
      version: number;
    }[];
    expect(Object.fromEntries(people.map((e) => [e.id, [JSON.parse(e.capabilities), e.version]]))).toEqual({
      ceo: [[], 1],
      b1: [["web", "browser"], 2],
      m1: [["web", "command", "browser"], 2],
      b2: [["web", "browser", "github:o/r:branch", "github:o/x:read"], 2],
      m2: [["web", "command", "packages", "github:o/r:main", "github:o/x:read"], 2],
      free: [["ios"], 1],
      gone: [[], 1],
    });
    const options = (id: string) =>
      JSON.parse((s.prepare("SELECT options FROM ceo_requests WHERE id = ?").get(id) as { options: string }).options);
    expect(options("q1")).toEqual([
      {
        label: "いまの部署の全員に常に持たせる",
        impact: "いま部署にいる部長とメンバーの全員が、ほかのプロジェクトでも「Web検索・閲覧」を使えます",
      },
    ]);
    expect(options("q2")[0].label).toBe("部署に持たせる（部員全員）");
    const after = JSON.parse((s.prepare("SELECT ops FROM proposals").get() as { ops: string }).ops);
    expect(after[0]).toEqual({ kind: "create_department", name: "新", n: null, ok: true });
    expect(after[1].capabilities.sort()).toEqual(["browser", "command", "packages", "web"]);
    expect(after[1]).toMatchObject({ department: null, appearance: { parts: { a: "b" } } });
    expect(after[2]).toEqual(ops[2]);
    const form = (id: string) =>
      JSON.parse((s.prepare("SELECT data FROM form_drafts WHERE id = ?").get(id) as { data: string }).data).form;
    expect(form("f1").capabilities).toEqual(["web", "command", "browser"]);
    expect(form("f2").capabilities).toEqual(["ios"]);
    s.close();
  });

  it("ライブラリの取得と外部サービスの閲覧を、設定・社員・開いている申請・案から除く（版34）", () => {
    const path = tempDb();
    const before = openStore(
      path,
      migrations.filter((m) => m.version < 34),
    );
    const db = before.db;
    db.exec(`
      INSERT OR REPLACE INTO settings (key, value) VALUES
        ('access.capabilities', 'web,command,packages,ios'),
        ('access.packages', 'js,go'),
        ('access.packageHosts', 'cdn.example.com');
      INSERT INTO roles (id, name, position) VALUES ('r', '役割', 'member');
      INSERT INTO employees (id, handle, name, position, role_id, capabilities, version) VALUES
        ('a', 'a', 'a', 'member', 'r', '["web","packages","service:地図"]', 3),
        ('b', 'b', 'b', 'member', 'r', '["web","command"]', 3);
      INSERT INTO ceo_requests (id, from_id, kind, title, data, status) VALUES
        ('reg', 'a', 'application', '置き場の追加：x', '{"type":"registry","service":"x"}', 'open'),
        ('svc', 'a', 'application', '利用申請：地図', '{"service":"地図"}', 'open'),
        ('ok', 'a', 'application', '利用申請：古い', '{"service":"古い"}', 'approved'),
        ('ins', 'a', 'application', 'この Mac への導入：go', '{"type":"install","service":"go"}', 'open');
      INSERT INTO proposals (id, title, ops, status) VALUES
        ('p', 't', '[{"kind":"hire","name":"x","capabilities":["web","packages"]},{"kind":"assign","handle":"a"}]', 'open');
      INSERT INTO form_drafts (id, kind, data) VALUES ('f', 'hire', '{"form":{"name":"y","capabilities":["packages","ios"]}}');
    `);
    before.close();

    const s = openStore(path).db;
    const setting = (k: string) =>
      (s.prepare("SELECT value FROM settings WHERE key = ?").get(k) as { value: string } | undefined)?.value;
    expect(setting("access.capabilities")).toBe("web,command,ios");
    expect(setting("access.packages")).toBeUndefined();
    expect(setting("access.packageHosts")).toBeUndefined();
    const people = s.prepare("SELECT id, capabilities, version FROM employees ORDER BY id").all();
    expect(people).toEqual([
      { id: "a", capabilities: '["web"]', version: 4 },
      { id: "b", capabilities: '["web","command"]', version: 3 },
    ]);
    const status = Object.fromEntries(
      (s.prepare("SELECT id, status FROM ceo_requests").all() as { id: string; status: string }[]).map((r) => [
        r.id,
        r.status,
      ]),
    );
    expect(status).toEqual({ reg: "withdrawn", svc: "withdrawn", ok: "approved", ins: "open" });
    const ops = JSON.parse((s.prepare("SELECT ops FROM proposals").get() as { ops: string }).ops);
    expect(ops).toEqual([
      { kind: "hire", name: "x", capabilities: ["web"] },
      { kind: "assign", handle: "a" },
    ]);
    const form = JSON.parse((s.prepare("SELECT data FROM form_drafts").get() as { data: string }).data).form;
    expect(form).toEqual({ name: "y", capabilities: ["ios"] });
    s.close();
  });

  it("サブエージェントのトークン数の列を足し、前の版の実行は NULL のまま残す（版37）", () => {
    const path = tempDb();
    const before = openStore(
      path,
      migrations.filter((m) => m.version < 37),
    );
    before.db.exec("PRAGMA foreign_keys = OFF");
    before.db
      .prepare(
        "INSERT INTO agent_runs (id, employee_id, status, cost_usd, started_at) VALUES ('a1', 'e', 'completed', 0.2, '2026-12-25T00:00:00Z')",
      )
      .run();
    before.close();
    const after = openStore(path);
    expect(after.schemaVersion()).toBe(LATEST_SCHEMA_VERSION);
    after.db.exec("PRAGMA foreign_keys = OFF");
    after.db
      .prepare(
        "INSERT INTO agent_runs (id, employee_id, status, cost_usd, subagent_tokens, started_at) VALUES ('a2', 'e', 'completed', 0.1, 12345, '2026-12-25T00:00:01Z')",
      )
      .run();
    const rows = after.db.prepare("SELECT id, subagent_tokens FROM agent_runs ORDER BY id").all();
    expect(rows.map((r) => ({ ...r }))).toEqual([
      { id: "a1", subagent_tokens: null },
      { id: "a2", subagent_tokens: 12345 },
    ]);
    after.close();
  });

  it("依頼の表を作り直しても、前の依頼・つながる記録・伏せるトリガーが残る（版45）", () => {
    const path = tempDb();
    const before = openStore(
      path,
      migrations.filter((m) => m.version < 45),
    );
    before.db.exec(`
      INSERT INTO roles (id, name, position) VALUES ('r', '役割', 'member');
      INSERT INTO employees (id, name, handle, position, role_id) VALUES ('e', '人', 'hito', 'member', 'r');
      INSERT INTO ceo_requests (id, from_id, kind, title, body, status, version, decided_device) VALUES
        ('q2', 'e', 'question', '質問', '本文', 'answered', 3, 'iPhone'), ('q1', 'e', 'report', '報告', '', 'open', 1, NULL);
    `);
    const all = (db: typeof before.db) =>
      db
        .prepare("SELECT * FROM ceo_requests ORDER BY rowid")
        .all()
        .map((r) => ({ ...r }));
    const old = all(before.db);
    before.close();
    const after = openStore(path);
    expect(all(after.db)).toEqual(old);
    after.db
      .prepare("INSERT INTO ceo_requests (id, from_id, kind, title) VALUES ('q3', 'e', 'tool_install', 'a')")
      .run();
    expect(() =>
      after.db.prepare("INSERT INTO ceo_requests (id, from_id, kind, title) VALUES ('q4', 'e', 'other', 'a')").run(),
    ).toThrow("CHECK");
    const triggers = after.db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name IN ('ceo_requests', 'tool_installs')",
      )
      .all();
    expect(triggers).toHaveLength(4);
    expect(after.db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
    after.close();
  });

  it("部屋と席を、今までの並びのまま引き継ぐ（版40）", () => {
    const path = tempDb();
    const before = openStore(
      path,
      migrations.filter((m) => m.version < 40),
    );
    before.db.exec(`
      INSERT INTO roles (id, name, position) VALUES ('r', '役割', 'member');
      INSERT INTO departments (id, name, domain, policy, sort, status) VALUES
        ('d1', '先', '', '', 1, 'active'), ('gone', '解体', '', '', 2, 'dissolved'),
        ('d2', '次', '', '', 3, 'active'), ('d3', '大', '', '', 4, 'active');
    `);
    const add = before.db.prepare(
      "INSERT INTO employees (id, handle, name, kana, position, role_id, department_id, status) VALUES (?, ?, ?, ?, ?, 'r', ?, ?)",
    );
    const put = (id: string, kana: string, dept: string | null, position = "member", status = "active") =>
      add.run(id, id, id, kana, position, dept, status);
    put("boss", "あ", "d1", "manager");
    put("c", "う", "d1");
    put("a", "あ", "d1");
    put("b", "い", "d1");
    put("d", "え", "d1");
    put("free", "あ", null);
    put("old", "あ", null, "member", "dismissed");
    for (let i = 0; i < 10; i++) put(`m${i}`, `か${i}`, "d2");
    for (let i = 0; i < 16; i++) put(`n${String(i).padStart(2, "0")}`, `さ${String(i).padStart(2, "0")}`, "d3");
    before.close();

    const s = openStore(path);
    const rooms = s.db.prepare("SELECT id, room FROM departments ORDER BY sort").all() as {
      id: string;
      room: number;
    }[];
    expect(rooms.map((r) => [r.id, r.room])).toEqual([
      ["d1", 0],
      ["gone", null],
      ["d2", 1],
      ["d3", 2],
    ]);
    const seats = Object.fromEntries(
      (s.db.prepare("SELECT id, seat FROM employees").all() as { id: string; seat: number | null }[]).map((r) => [
        r.id,
        r.seat,
      ]),
    );
    // 4人：読みの順に、前の行の左から（3列。4人目は2行目の左）
    expect([seats.a, seats.b, seats.c, seats.d]).toEqual([0, 3, 6, 1]);
    expect([seats.boss, seats.free, seats.old]).toEqual([null, null, null]);
    // 10人：4列。15人まで：5列。16人目は席がない
    expect(Array.from({ length: 10 }, (_, i) => seats[`m${i}`])).toEqual([0, 3, 6, 9, 1, 4, 7, 10, 2, 5]);
    expect(Array.from({ length: 16 }, (_, i) => seats[`n${String(i).padStart(2, "0")}`])).toEqual([
      0,
      3,
      6,
      9,
      12,
      1,
      4,
      7,
      10,
      13,
      2,
      5,
      8,
      11,
      14,
      null,
    ]);
    s.close();
  });

  it("スキルとプラグインを全員が使える形に変え、社員ごとに外したものと MCP の選択は残す（版42）", () => {
    const path = tempDb();
    const before = openStore(
      path,
      migrations.filter((m) => m.version < 42),
    );
    before.db.exec(`
      INSERT OR REPLACE INTO settings (key, value) VALUES ('access.claudeTools', '["mcp:notes","plugin:*","skill:pdf"]');
      INSERT INTO roles (id, name, position, tools) VALUES ('r', '役割', 'member', '["mcp:notes","skill:pdf"]');
      INSERT INTO employees (id, handle, name, position, role_id, capabilities, tools_off) VALUES
        ('a', 'a', 'a', 'member', 'r', '["web","skill:*","mcp:notes","plugin:x@m"]', '["skill:pdf","mcp:notes"]'),
        ('b', 'b', 'b', 'member', 'r', '["web"]', '[]');
    `);
    before.close();
    const after = openStore(path);
    const get = (sql: string) =>
      after.db
        .prepare(sql)
        .all()
        .map((r) => Object.values(r)[0]);
    expect(get("SELECT value FROM settings WHERE key = 'access.claudeTools'")).toEqual(['["mcp:notes"]']);
    expect(get("SELECT tools FROM roles WHERE id = 'r'")).toEqual(['["mcp:notes"]']);
    expect(get("SELECT capabilities FROM employees ORDER BY id")).toEqual(['["web","mcp:notes"]', '["web"]']);
    expect(get("SELECT tools_off FROM employees ORDER BY id")).toEqual(['["skill:pdf","mcp:notes"]', "[]"]);
    expect(get("SELECT kind FROM notices WHERE closed_at IS NULL")).toEqual(["tools-default"]);
    after.close();
    // 使い始めていない会社には知らせない
    const fresh = openStore(":memory:");
    expect(fresh.db.prepare("SELECT id FROM notices").all()).toEqual([]);
    fresh.close();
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

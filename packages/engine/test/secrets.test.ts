import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBackup, DB_FILE, listBackups, openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
import {
  deleteHistoryBefore,
  deleteSecret,
  diagnostics,
  Engine,
  exportHistory,
  historyCountBefore,
  installMasker,
  maskEverywhere,
  purgeHistory,
  registerSecret,
  searchHistory,
  secretsOf,
} from "../src/index.ts";
import { addHistory, postMessage, saveDocument } from "../src/ops.ts";
import { TurnConnector } from "./turns.ts";

// 設定 › データ管理（M7⑤）：機密値の伏せ字、業務履歴の保存期間・出力・削除、診断ログ

const SECRET = "corp-9f8e7d6c5b4a3210";
const ANTHROPIC = `sk-ant-api03-${"x".repeat(40)}`;

function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-secret-"));
  const store = openStore(join(dataDir, DB_FILE));
  const engine = new Engine({ seed: "sample", store, agent: new TurnConnector({}), dataDir, manual: true });
  const db = store.db;
  const dept = db.prepare("SELECT id, manager_id FROM departments LIMIT 1").get() as { id: string; manager_id: string };
  const say = (body: string) =>
    postMessage(engine.ctx, { departmentId: dept.id, senderId: dept.manager_id, kind: "text", body });
  const bodyOf = (id: string) =>
    (db.prepare("SELECT body FROM messages WHERE id = ?").get(id) as { body: string }).body;
  return { dataDir, store, engine, ctx: engine.ctx, db, dept, say, bodyOf };
}

describe("機密値の伏せ字", () => {
  it("APIキーなどの決まった形は、保存する時点で伏せる（設定で切り替えられる）", () => {
    const s = setup();
    expect(s.bodyOf(s.say(`キーは ${ANTHROPIC} です`))).toBe("キーは ［機密］ です");
    s.db.prepare("INSERT INTO settings (key, value) VALUES ('data.maskPatterns', '0')").run();
    installMasker(s.store);
    expect(s.bodyOf(s.say(`キーは ${ANTHROPIC} です`))).toContain(ANTHROPIC);
  });

  it("登録すると、値そのものは残さず、保存済みの記録・資料・作業フォルダ・バックアップからも伏せる", () => {
    const s = setup();
    const before = s.say(`社内の合言葉は ${SECRET} です`);
    const doc = saveDocument(s.ctx, {
      departmentId: s.dept.id,
      runId: null,
      title: "接続の手順",
      kind: "reference",
      authorId: null,
      body: `接続には ${SECRET} を使う`,
    });
    const work = join(s.dataDir, "workspaces", "run1");
    mkdirSync(work, { recursive: true });
    writeFileSync(join(work, "memo.md"), `メモ：${SECRET}`);
    const b = createBackup({ dataDir: s.dataDir, db: s.db, reason: "manual", appVersion: "x" });

    const r = registerSecret(s.ctx, s.store, { name: "社内の合言葉", value: SECRET });
    expect(r.item).toMatchObject({ name: "社内の合言葉", hint: "co…10（21文字）" });
    expect(r.masked.records).toBeGreaterThan(0);
    expect(r.masked.backups).toBe(1);
    // 保存した値そのものはどこにもない
    const dump = JSON.stringify(s.db.prepare("SELECT * FROM secrets").all());
    expect(dump).not.toContain(SECRET);
    expect(s.bodyOf(before)).toBe("社内の合言葉は ［機密：社内の合言葉］ です");
    const path = (
      s.db.prepare("SELECT path FROM document_versions WHERE document_id = ?").get(doc.id) as { path: string }
    ).path;
    expect(readFileSync(path, "utf8")).toBe("接続には ［機密：社内の合言葉］ を使う");
    expect(readFileSync(join(work, "memo.md"), "utf8")).toBe("メモ：［機密：社内の合言葉］");
    const copy = openStore(join(s.dataDir, "backups", b.id, DB_FILE), undefined, { noMigrate: true });
    expect(JSON.stringify(copy.db.prepare("SELECT body FROM messages").all())).not.toContain(SECRET);
    copy.close();
    expect(
      readFileSync(join(s.dataDir, "backups", b.id, "files", "workspaces", "run1", "memo.md"), "utf8"),
    ).not.toContain(SECRET);

    // これから保存するものも伏せる。履歴・資料室・バックアップに写す作業フォルダのファイルも
    expect(s.bodyOf(s.say(`もう一度 ${SECRET}`))).toBe("もう一度 ［機密：社内の合言葉］");
    addHistory(s.ctx, { kind: "tool:report", summary: `報告 ${SECRET}` });
    expect(searchHistory(s.db, { q: "報告" }).items[0]?.summary).toBe("報告 ［機密：社内の合言葉］");
    writeFileSync(join(work, "memo2.md"), `あとで ${SECRET}`);
    const b2 = createBackup({
      dataDir: s.dataDir,
      db: s.db,
      reason: "manual",
      appVersion: "x",
      mask: s.store.masker(),
    });
    expect(readFileSync(join(s.dataDir, "backups", b2.id, "files", "workspaces", "run1", "memo2.md"), "utf8")).toBe(
      "あとで ［機密：社内の合言葉］",
    );
    expect(listBackups(s.dataDir)).toHaveLength(2);
  });

  it("短い値・同じ値は登録できない。登録を消すと、それからは伏せない（伏せたものは戻らない）", () => {
    const s = setup();
    expect(() => registerSecret(s.ctx, s.store, { name: "短い", value: "abc" })).toThrow(/8文字以上/);
    const r = registerSecret(s.ctx, s.store, { name: "鍵", value: SECRET });
    expect(() => registerSecret(s.ctx, s.store, { name: "鍵2", value: SECRET })).toThrow(/すでに登録/);
    const masked = s.say(SECRET);
    deleteSecret(s.ctx, s.store, r.item.id);
    expect(secretsOf(s.db)).toEqual([]);
    expect(s.bodyOf(masked)).toBe("［機密：鍵］");
    expect(s.bodyOf(s.say(SECRET))).toBe(SECRET);
    expect(maskEverywhere(s.store, s.dataDir).records).toBe(0);
  });
});

describe("業務履歴の保存期間・出力・削除と診断ログ", () => {
  const at = (iso: string, summary: string, db: ReturnType<typeof setup>["db"]) =>
    db.prepare("INSERT INTO history (at, kind, summary) VALUES (?, 'project_created', ?)").run(iso, summary);

  it("保存期間を過ぎたものを消す。0なら消さない", () => {
    const s = setup();
    const now = Date.parse("2026-12-08T00:00:00Z");
    at("2026-08-01T00:00:00.000Z", "古い", s.db);
    at("2026-12-01T00:00:00.000Z", "新しい", s.db);
    expect(purgeHistory(s.db, 0, now)).toBe(0);
    expect(purgeHistory(s.db, 90, now)).toBe(1);
    const left = (
      s.db.prepare("SELECT summary FROM history WHERE kind = 'project_created'").all() as { summary: string }[]
    ).map((r) => r.summary);
    expect(left).toEqual(["新しい"]);
  });

  it("期間・種類を選んで CSV と JSON に出力し、日付より前を消す", () => {
    const s = setup();
    s.db.prepare("DELETE FROM history").run();
    at("2026-11-01T03:00:00.000Z", "11月の記録, 「引用」", s.db);
    at("2026-12-01T03:00:00.000Z", "12月の記録", s.db);
    const csv = exportHistory(s.db, { from: "2026-11-01", to: "2026-11-30", category: "project" });
    expect(csv.count).toBe(1);
    expect(csv.fileName).toBe("AIDC業務履歴_20261101_20261130.csv");
    expect(csv.text.startsWith("﻿日時,種類,部署,プロジェクト,担当,端末,内容\r\n")).toBe(true);
    expect(csv.text).toContain('"11月の記録, 「引用」"');
    const json = JSON.parse(exportHistory(s.db, { format: "json" }).text) as { items: { summary: string }[] };
    expect(json.items.map((i) => i.summary)).toEqual(["11月の記録, 「引用」", "12月の記録"]);
    expect(exportHistory(s.db, { category: "settings" }).count).toBe(0);
    expect(() => exportHistory(s.db, { from: "2026-12-02", to: "2026-12-01" })).toThrow(/開始日は終了日より前/);

    expect(historyCountBefore(s.db, "2026-11-15")).toBe(1);
    expect(deleteHistoryBefore(s.ctx, "2026-11-15")).toBe(1);
    const left = searchHistory(s.db, { limit: 10 }).items.map((i) => i.summary);
    expect(left[0]).toMatch(/2026\/11\/15より前の業務履歴1件を削除しました/);
    expect(left).toContain("12月の記録");
  });

  it("診断ログには、機密値の照合用の値や本文を含めない", () => {
    const s = setup();
    registerSecret(s.ctx, s.store, { name: "鍵", value: SECRET });
    s.say(`本文 ${SECRET}`);
    const d = diagnostics(s.db, { appVersion: "1.0.0", agent: { mode: "replay" }, backups: [], dataDir: s.dataDir });
    expect(d.fileName).toMatch(/^AIDC診断ログ_\d{8}-\d{6}\.json$/);
    const body = JSON.parse(d.text) as { counts: { secrets: number }; app: { version: string } };
    expect(body.counts.secrets).toBe(1);
    expect(body.app.version).toBe("1.0.0");
    expect(d.text).not.toContain(SECRET);
    expect(d.text).not.toContain("本文");
    expect(d.text).not.toMatch(/"hash"|secretSalt/);
  });
});

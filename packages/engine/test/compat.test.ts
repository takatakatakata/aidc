import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ReplayConnector } from "@aidc/agent";
import { DB_FILE, LATEST_SCHEMA_VERSION, listBackups, openStore } from "@aidc/store";
import { afterAll, describe, expect, it } from "vitest";
import { Engine, queries, searchHistory } from "../src/index.ts";

// 更新時の互換性（要件定義書 Q034）：過去の各段階のコードで作った保存データ（packages/store/fixtures/<段階>.sql。
// spikes/m7/make-old-data.mjs で作る）が、最新の版へ移行でき、そのまま仕事の記録として読めること

const fixtures = fileURLToPath(new URL("../../store/fixtures", import.meta.url));
const agentFixtures = fileURLToPath(new URL("../../agent/fixtures", import.meta.url));
const files = readdirSync(fixtures).filter((f) => f.endsWith(".sql"));
const work = mkdtempSync(join(tmpdir(), "aidc-compat-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** 書き出した SQL から、その時点の保存データのファイルを作る */
function load(name: string): { dir: string; version: number } {
  const dir = join(work, name);
  const sql = readFileSync(join(fixtures, name), "utf8");
  const version = Number(/保存データの版 (\d+)/.exec(sql)?.[1]);
  const store = openStore(join(dir, DB_FILE), []);
  store.db.exec(sql);
  store.close();
  return { dir, version };
}

describe("過去の版の保存データを最新の版へ移行する", () => {
  it("段階ごとの保存データがそろっている", () => {
    expect(files).toEqual(["m2.sql", "m3.sql", "m4.sql", "m5.sql"]);
  });

  for (const name of files) {
    it(`${name}：移行の前にバックアップを作り、移行後も記録を読める`, () => {
      const { dir, version } = load(name);
      expect(version).toBeGreaterThan(0);
      expect(version).toBeLessThanOrEqual(LATEST_SCHEMA_VERSION);
      const store = openStore(join(dir, DB_FILE), undefined, {
        beforeMigrate: () => {
          // 実行サービスはここでバックアップを作る（packages/service の試験で確かめる）
        },
      });
      try {
        expect(store.schemaVersion()).toBe(LATEST_SCHEMA_VERSION);
        const db = store.db;
        expect((db.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check).toBe("ok");
        expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
        // 実行管理を起こす（初期データの補い、名前のしるしへの置き換え、再起動の復旧）
        const engine = new Engine({ store, agent: new ReplayConnector(agentFixtures), dataDir: dir, manual: true });
        const org = queries.org(db);
        expect(org.departments.map((d) => d.name)).toContain("企画部");
        expect(org.employees.some((e) => e.position === "advisor")).toBe(true);
        const titles = queries.projects(db).map((p) => p.title);
        expect(titles).toContain("新人向けに『良い議事録の書き方』を1ページにまとめる");
        expect(titles).toContain("下書きのままのプロジェクト");
        // CEOへの最初の依頼（計画書の確認）が受信箱に残っている
        expect(queries.requests(db).some((r) => r.kind === "plan_review" && r.status === "open")).toBe(true);
        expect(searchHistory(db, { limit: 50 }).items.length).toBeGreaterThan(0);
        void engine.stop();
      } finally {
        store.close();
      }
      expect(listBackups(dir)).toEqual([]);
    });
  }
});

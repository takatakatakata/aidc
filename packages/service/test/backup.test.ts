import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ReplayConnector } from "@aidc/agent";
import type { BackupInfo, BackupsResponse, ProjectSummary } from "@aidc/shared";
import { DB_FILE, LATEST_SCHEMA_VERSION, listBackups, migrations, openStore } from "@aidc/store";
import { afterEach, describe, expect, it } from "vitest";
import { MigrationError, startService } from "../src/index.ts";

const fixtures = fileURLToPath(new URL("../../agent/fixtures", import.meta.url));
const agent = new ReplayConnector(fixtures);

const dirs: string[] = [];
const dataDir = () => {
  const d = mkdtempSync(join(tmpdir(), "aidc-svc-backup-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const start = (dir: string) =>
  startService({ dataDir: dir, agent, appVersion: "9.9.9", seed: "sample", backupCheckMs: 0 });

const api = (svc: Awaited<ReturnType<typeof start>>) => async (method: string, path: string, body?: unknown) => {
  const res = await fetch(svc.connection.baseUrl + path, {
    method,
    headers: { authorization: `Bearer ${svc.connection.token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as unknown };
};

describe("バックアップと復元（実行サービス）", () => {
  it("手動でバックアップを作り、一覧と業務履歴に出る", async () => {
    const dir = dataDir();
    const svc = await start(dir);
    const call = api(svc);
    try {
      const made = await call("POST", "/api/data/backups");
      expect(made.status).toBe(201);
      const list = (await call("GET", "/api/data/backups")).body as BackupsResponse;
      expect(list).toMatchObject({ dataDir: dir, keepAutomatic: 7, schemaVersion: LATEST_SCHEMA_VERSION });
      expect(list.backups.map((b) => b.reason)).toEqual(["manual"]);
      expect(list.backups[0]?.appVersion).toBe("9.9.9");
      const history = (await call("GET", "/api/history?category=data")).body as {
        items: { summary: string; device: string | null }[];
      };
      expect(history.items[0]).toMatchObject({
        summary: expect.stringMatching(/バックアップを作りました（手動/),
        device: "PC",
      });
    } finally {
      await svc.close();
    }
  });

  it("復元すると記録と資料がバックアップの時点に戻り、会話を始め直して、結果を相談役の部屋に返す", async () => {
    const dir = dataDir();
    const svc = await start(dir);
    const call = api(svc);
    try {
      await call("POST", "/api/projects", { title: "残るプロジェクト", body: "内容", goal: "目標" });
      const file = join(dir, "libraries", "company", "d1", "1", "a.md");
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, "第1版");
      const b = (await call("POST", "/api/data/backups")).body as BackupInfo;

      // バックアップのあとの変更（相談役のスレッドもバックアップより後に作った）
      await call("POST", "/api/projects", { title: "消えるプロジェクト", body: "内容", goal: "目標" });
      writeFileSync(file, "書き換えた");
      const thread = { id: "th_after_backup" };
      const oldEngine = svc.engine;

      const report = await svc.data.restore(b.id, {
        threadId: thread.id,
        request: "更新前のバックアップから復元して",
        device: "PC",
      });
      expect(report).toMatchObject({ backup: { id: b.id }, schemaVersion: LATEST_SCHEMA_VERSION });
      expect(report.before.reason).toBe("restore");
      expect(svc.engine).not.toBe(oldEngine);

      const titles = ((await call("GET", "/api/projects")).body as ProjectSummary[]).map((p) => p.title);
      expect(titles).toContain("残るプロジェクト");
      expect(titles).not.toContain("消えるプロジェクト");
      expect(readFileSync(file, "utf8")).toBe("第1版");

      // 頼んだスレッドは復元したデータにないため、新しいスレッドに依頼と結果を残す
      expect(report.threadId).toBeTruthy();
      expect(report.threadId).not.toBe(thread.id);
      const detail = (await call("GET", `/api/advisor/threads/${report.threadId}`)).body as {
        messages: { kind: string; body: string }[];
      };
      expect(detail.messages.map((m) => m.kind)).toEqual(["text", "system"]);
      expect(detail.messages[1]?.body).toMatch(/から復元しました/);
      expect(detail.messages[1]?.body).toMatch(/つなぎ直しが要るもの：\n- ありません/);
      // 会話を始め直す
      const sessions = svc.store.db
        .prepare("SELECT count(*) AS n FROM advisor_threads WHERE session_id IS NOT NULL")
        .get() as { n: number };
      expect(sessions.n).toBe(0);
      const history = (await call("GET", "/api/history?category=data")).body as { items: { summary: string }[] };
      expect(history.items[0]?.summary).toMatch(/から復元しました/);
      // 復元の直前と手動の2つが残る
      expect(
        listBackups(dir)
          .map((x) => x.reason)
          .sort(),
      ).toEqual(["manual", "restore"]);
    } finally {
      await svc.close();
    }
  });

  it("移行が要る保存データは、移行の前にバックアップを作る", async () => {
    const dir = dataDir();
    openStore(join(dir, DB_FILE), migrations.slice(0, 5)).close();
    const svc = await start(dir);
    try {
      const [b] = listBackups(dir);
      expect(b).toMatchObject({ reason: "update", schemaVersion: 5 });
      expect(svc.store.schemaVersion()).toBe(LATEST_SCHEMA_VERSION);
    } finally {
      await svc.close();
    }
  });

  it("このアプリより新しい保存データは開かず、理由を示す", async () => {
    const dir = dataDir();
    const s = openStore(join(dir, DB_FILE));
    s.db.exec(`PRAGMA user_version = ${LATEST_SCHEMA_VERSION + 1}`);
    s.close();
    await expect(start(dir)).rejects.toThrow(/より新しいため開けません/);
    void MigrationError;
  });
});

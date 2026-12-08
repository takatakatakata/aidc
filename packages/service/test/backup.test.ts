import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ReplayConnector } from "@aidc/agent";
import type { BackupInfo, BackupsResponse, ProjectSummary } from "@aidc/shared";
import { DB_FILE, LATEST_SCHEMA_VERSION, listBackups, migrations, openStore } from "@aidc/store";
import { afterEach, describe, expect, it } from "vitest";
import { type Turn, TurnConnector } from "../../engine/test/turns.ts";
import { agentCheckOf, MigrationError, startService } from "../src/index.ts";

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

  it("相談役に頼むと、候補を確かめて復元の案を出し、CEOが確認して実行すると戻る", async () => {
    const dir = dataDir();
    const turns: Record<string, Turn> = {};
    const svc = await startService({
      dataDir: dir,
      agent: new TurnConnector(turns),
      appVersion: "9.9.9",
      seed: "sample",
      backupCheckMs: 0,
    });
    const call = api(svc);
    try {
      await call("POST", "/api/projects", { title: "前", body: "内容", goal: "目標" });
      const b = (await call("POST", "/api/data/backups")).body as BackupInfo;
      await call("POST", "/api/projects", { title: "後", body: "内容", goal: "目標" });
      const restoreOp = { kind: "restore_backup", backup_id: b.id };
      turns["advisor-01"] = {
        actions: [
          { tool: "list_backups", input: {} },
          // ほかの操作と一緒には出せない。ないIDも出せない
          {
            tool: "propose_operations",
            input: {
              title: "x",
              summary: "x",
              operations: [restoreOp, { kind: "assign", handle: "a", department: "b" }],
            },
          },
          {
            tool: "propose_operations",
            input: { title: "x", summary: "x", operations: [{ ...restoreOp, backup_id: "nope" }] },
          },
          {
            tool: "propose_operations",
            input: { title: "手動のバックアップから復元", summary: "戻します", operations: [restoreOp] },
          },
        ],
        result: "復元の案を出しました。",
      };
      const threads = (await call("GET", "/api/advisor/threads")).body as { id: string }[];
      const th = threads[0]?.id ?? "";
      await call("POST", `/api/advisor/threads/${th}/messages`, { body: "さっきのバックアップから復元して" });
      type Detail = { proposals: { id: string; version: number; status: string; ops: { kind: string }[] }[] };
      let d: Detail = { proposals: [] };
      for (let i = 0; i < 100 && !d.proposals.length; i++) {
        await new Promise((r) => setTimeout(r, 20));
        d = (await call("GET", `/api/advisor/threads/${th}`)).body as Detail;
      }
      const out = (svc.engine as unknown as { opts: { agent: TurnConnector } }).opts.agent.results["advisor-01"] ?? [];
      expect(out[0]).toContain(`ID ${b.id}：`);
      expect(out[1]).toMatch(/ほかの操作と一緒に出せません/);
      expect(out[2]).toMatch(/バックアップ「nope」はありません/);
      const p = d.proposals[0];
      expect(p?.ops.map((o) => o.kind)).toEqual(["restore_backup"]);

      const res = await call("POST", `/api/proposals/${p?.id}/execute`, { version: p?.version });
      expect(res.status).toBe(200);
      const body = res.body as { status: string; restore: { backup: { id: string }; threadId: string } };
      expect(body).toMatchObject({ status: "executed", restore: { backup: { id: b.id } } });
      const titles = ((await call("GET", "/api/projects")).body as ProjectSummary[]).map((x) => x.title);
      expect(titles).toEqual(["前"]);
      // 結果は相談役の部屋に残る
      const after = (await call("GET", `/api/advisor/threads/${body.restore.threadId}`)).body as {
        messages: { kind: string; body: string }[];
      };
      expect(after.messages.at(-1)?.body).toMatch(/から復元しました/);
      // 置き換える前の状態（復元の直前）には、実行した記録が残っている
      const before = listBackups(dir).find((x) => x.reason === "restore");
      const old = openStore(join(dir, "backups", before?.id ?? "", DB_FILE));
      try {
        const row = old.db.prepare("SELECT status FROM proposals WHERE id = ?").get(p?.id ?? "") as { status: string };
        expect(row.status).toBe("executed");
      } finally {
        old.close();
      }
    } finally {
      await svc.close();
    }
  });
});

describe("Claude Code の版の変化", () => {
  it("起動時に版が変わっていたら接続を確かめ、設定 › AI接続と業務履歴に残す", async () => {
    const dir = dataDir();
    let version = "2.1.0";
    const fake = {
      mode: "claude-code" as const,
      status: async () => ({ mode: "claude-code" as const, available: true, detail: "ログイン済み", version }),
      run: () => (async function* () {})(),
    };
    const first = await startService({ dataDir: dir, agent: fake, appVersion: "1", seed: "sample", backupCheckMs: 0 });
    await new Promise((r) => setTimeout(r, 50));
    expect(agentCheckOf(first.store)).toBeNull(); // 初めてのときは覚えるだけ
    await first.close();

    version = "2.2.0";
    const svc = await startService({ dataDir: dir, agent: fake, appVersion: "1", seed: "sample", backupCheckMs: 0 });
    const call = api(svc);
    try {
      await new Promise((r) => setTimeout(r, 50));
      const health = (await call("GET", "/api/health")).body as { agentCheck: unknown };
      expect(health.agentCheck).toMatchObject({ previous: "2.1.0", version: "2.2.0", available: true });
      const h = (await call("GET", "/api/history?category=settings")).body as { items: { summary: string }[] };
      expect(h.items[0]?.summary).toMatch(/2\.1\.0 から 2\.2\.0 に変わりました。接続を確かめました：使えます/);
    } finally {
      await svc.close();
    }
  });
});

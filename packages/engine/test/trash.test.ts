import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
import {
  addDocument,
  createDepartment,
  createProject,
  deleteForever,
  deleteProject,
  dissolveDepartment,
  documentsIn,
  Engine,
  emptyTrash,
  moveToTrash,
  projectDocuments,
  purgeExpiredTrash,
  queries,
  requestProject,
  restoreFromTrash,
  trashCheck,
  trashItems,
} from "../src/index.ts";
import { finishRun, saveDocument } from "../src/ops.ts";
import { TurnConnector } from "./turns.ts";

// 資料の削除とゴミ箱（M5④）：移せない資料と理由、30日での自動削除、元に戻す、完全に削除、
// プロジェクトの削除・部署の解体で資料をゴミ箱に移す

function setup() {
  const store = openStore(":memory:");
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-trash-"));
  const engine = new Engine({
    seed: "sample",
    store,
    agent: new TurnConnector({}),
    dataDir,
    replayScenario: "t",
    manual: true,
  });
  const db = store.db;
  const planning = (db.prepare("SELECT id FROM departments ORDER BY created_at LIMIT 1").get() as { id: string }).id;
  return { db, ctx: engine.ctx, planning, dataDir };
}

const pathsOf = (db: ReturnType<typeof setup>["db"], id: string) =>
  (db.prepare("SELECT path FROM document_versions WHERE document_id = ?").all(id) as { path: string }[]).map(
    (r) => r.path,
  );

describe("ゴミ箱", () => {
  it("資料をゴミ箱に移し、元に戻せる。完全に削除するとファイルも消え、業務履歴は残る", () => {
    const s = setup();
    const a = addDocument(s.ctx, { place: s.planning, title: "メモ", body: "x" });
    moveToTrash(s.ctx, [a.id]);
    expect(documentsIn(s.db, s.planning)).toEqual([]);
    expect(trashItems(s.db)[0]).toMatchObject({ id: a.id, from: "企画部の資料室", daysLeft: 30 });
    restoreFromTrash(s.ctx, a.id);
    expect(documentsIn(s.db, s.planning).map((d) => d.id)).toEqual([a.id]);

    const files = pathsOf(s.db, a.id);
    moveToTrash(s.ctx, [a.id]);
    expect(() => deleteForever({ ...s.ctx, device: "スマホ" }, a.id)).toThrow(/PCで行います/);
    deleteForever(s.ctx, a.id);
    expect(trashItems(s.db)).toEqual([]);
    expect(files.every((f) => !existsSync(f))).toBe(true);
    const kinds = (s.db.prepare("SELECT kind FROM history").all() as { kind: string }[]).map((h) => h.kind);
    expect(kinds).toEqual(expect.arrayContaining(["document_trashed", "document_restored", "document_deleted"]));
  });

  it("進行中のプロジェクトの資料、依頼済みのプロジェクトの参考資料、利用申請書は移せず、理由を示す", () => {
    const s = setup();
    const dev = createDepartment(s.ctx, { name: "開発部", domain: "ツール" });
    const spec = addDocument(s.ctx, { place: dev, title: "仕様", body: "x" });
    const p = createProject(s.ctx, {
      title: "紹介文",
      body: "b",
      goal: "g",
      completionApproval: false,
      refDocs: [spec.id],
    });
    requestProject(s.ctx, p, s.planning, 1);
    const runId = queries.project(s.db, p)?.run?.id ?? "";
    const work = saveDocument(s.ctx, {
      departmentId: s.planning,
      runId,
      title: "下書き",
      kind: "working",
      authorId: null,
      body: "y",
    });
    const app = saveDocument(s.ctx, {
      departmentId: s.planning,
      runId,
      title: "利用申請書：X",
      kind: "application",
      authorId: null,
      body: "z",
    });
    const check = trashCheck(s.db, [spec.id, work.id, app.id]);
    expect(check.movable).toEqual([]);
    expect(check.blocked.map((b) => b.reason)).toEqual([
      expect.stringMatching(/依頼済みで完了していないプロジェクト「紹介文」が参考資料/),
      expect.stringMatching(/進行中のプロジェクト「紹介文」の作業の資料/),
      expect.stringMatching(/利用申請書/),
    ]);
    expect(() => moveToTrash(s.ctx, [spec.id])).toThrow(/参考資料に指定しています/);
    // 回が終わると移せる。実績書は「記録として使われている」ことを示す
    finishRun(s.ctx, runId, "completed");
    const rec = saveDocument(s.ctx, {
      departmentId: s.planning,
      runId,
      title: "実績書",
      kind: "record",
      authorId: null,
      body: "r",
    });
    const after = trashCheck(s.db, [spec.id, work.id, rec.id]);
    expect(after.movable.map((m) => m.id)).toEqual([spec.id, work.id, rec.id]);
    expect(after.records.map((r) => r.title)).toEqual(["実績書"]);
  });

  it("30日を過ぎた資料は自動で削除する", () => {
    const s = setup();
    const a = addDocument(s.ctx, { place: s.planning, title: "古い", body: "x" });
    const b = addDocument(s.ctx, { place: s.planning, title: "新しい", body: "y" });
    moveToTrash(s.ctx, [a.id, b.id]);
    s.db.prepare("UPDATE documents SET trashed_at = ? WHERE id = ?").run("2026-01-01T00:00:00.000Z", a.id);
    expect(purgeExpiredTrash(s.ctx, Date.parse("2026-02-01T00:00:00.000Z"))).toBe(1);
    expect(trashItems(s.db).map((t) => t.title)).toEqual(["新しい"]);
    expect(emptyTrash(s.ctx)).toBe(1);
  });

  it("完了したプロジェクトの削除で資料をゴミ箱に移せる（初期値は移さない）", () => {
    const s = setup();
    const p = createProject(s.ctx, { title: "調査", body: "b", goal: "g", completionApproval: false });
    requestProject(s.ctx, p, s.planning, 1);
    const runId = queries.project(s.db, p)?.run?.id ?? "";
    saveDocument(s.ctx, {
      departmentId: s.planning,
      runId,
      title: "成果",
      kind: "deliverable",
      authorId: null,
      body: "y",
    });
    finishRun(s.ctx, runId, "completed");
    expect(projectDocuments(s.db, p).count).toBe(1);
    const version = queries.project(s.db, p)?.version;
    deleteProject(s.ctx, p, version, { trashDocs: true });
    expect(trashItems(s.db).map((t) => t.title)).toEqual(["成果"]);
  });

  it("部署を解体するとき、資料をゴミ箱に移せる。元に戻すと会社の資料室の「旧〇〇部」に戻る", () => {
    const s = setup();
    const dev = createDepartment(s.ctx, { name: "開発部", domain: "ツール" });
    const a = addDocument(s.ctx, { place: dev, title: "設計", body: "x" });
    const version = (s.db.prepare("SELECT version FROM departments WHERE id = ?").get(dev) as { version: number })
      .version;
    dissolveDepartment(s.ctx, dev, "開発部", version, { docs: "trash" });
    expect(trashItems(s.db)[0]).toMatchObject({ id: a.id, from: "会社の資料室・旧開発部（部署は解体済み）" });
    restoreFromTrash(s.ctx, a.id);
    expect(documentsIn(s.db, "company")[0]).toMatchObject({ id: a.id, folder: "旧開発部" });
  });
});

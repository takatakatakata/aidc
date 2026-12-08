import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
import {
  addDocument,
  callTool,
  createDepartment,
  createProject,
  documentDetail,
  documentsIn,
  Engine,
  libraryPlaces,
  queries,
  requestProject,
  updateProject,
} from "../src/index.ts";
import { listForAgent, readableDocuments, readForAgent } from "../src/library.ts";
import { saveDocument, workspaceDir } from "../src/ops.ts";
import { TurnConnector } from "./turns.ts";

// 資料室（M5①）：版ごとのファイル、会社の資料室、読める範囲（自部署・会社・参考資料の指定した版）、利用の記録

function setup() {
  const store = openStore(":memory:");
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-lib-"));
  const engine = new Engine({
    seed: "sample",
    store,
    agent: new TurnConnector({}),
    dataDir,
    replayScenario: "t",
    manual: true,
  });
  const db = store.db;
  const ctx = engine.ctx;
  const planning = (db.prepare("SELECT id FROM departments ORDER BY created_at LIMIT 1").get() as { id: string }).id;
  const dev = createDepartment(ctx, { name: "開発部", domain: "ツール" });
  return { db, ctx, dataDir, planning, dev };
}

/** 部署にプロジェクトを依頼して、回の id を返す */
function startRun(s: ReturnType<typeof setup>, refDocs: string[] = []) {
  const p = createProject(s.ctx, { title: "紹介文", body: "書く", goal: "400字", completionApproval: false, refDocs });
  requestProject(s.ctx, p, s.planning, 1);
  const run = queries.project(s.db, p)?.run;
  if (!run) throw new Error("回がありません");
  return { projectId: p, runId: run.id };
}

const managerOf = (s: ReturnType<typeof setup>) =>
  (s.db.prepare("SELECT manager_id FROM departments WHERE id = ?").get(s.planning) as { manager_id: string })
    .manager_id;

describe("資料室", () => {
  it("ファイルを版ごとにコピーして持ち、同じ内容なら版を増やさない", () => {
    const s = setup();
    const src = join(s.dataDir, "chart.png");
    writeFileSync(src, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
    const a = saveDocument(s.ctx, {
      departmentId: s.planning,
      runId: null,
      title: "図",
      kind: "reference",
      authorId: null,
      file: src,
    });
    const again = saveDocument(s.ctx, {
      departmentId: s.planning,
      runId: null,
      title: "図",
      kind: "reference",
      authorId: null,
      file: src,
    });
    expect(again).toMatchObject({ id: a.id, version: 1, unchanged: true });
    writeFileSync(src, Buffer.from([0x89, 0x50, 0x4e, 0x47, 9]));
    const b = saveDocument(s.ctx, {
      departmentId: s.planning,
      runId: null,
      title: "図",
      kind: "reference",
      authorId: null,
      file: src,
    });
    expect(b.version).toBe(2);
    const d = documentDetail(s.db, a.id);
    expect(d).toMatchObject({ fileName: "chart.png", fileType: "image", size: 5, version: 2 });
    expect(d?.versions.map((v) => v.version)).toEqual([2, 1]);
    // 前の版のファイルはそのまま残る
    expect(documentDetail(s.db, a.id, 1)?.shownVersion).toBe(1);
  });

  it("CEOは部署と会社の資料室に資料を追加できる。解体した部署には追加できない", () => {
    const s = setup();
    const a = addDocument(s.ctx, { place: "company", title: "表現ルール", body: "# 表現ルール\n- 敬体で書く" });
    const src = join(s.dataDir, "機能説明.pdf");
    writeFileSync(src, "%PDF-1.4 test");
    const b = addDocument(s.ctx, { place: s.dev, path: src });
    expect(documentsIn(s.db, "company").map((d) => d.title)).toEqual(["表現ルール"]);
    expect(documentsIn(s.db, s.dev)[0]).toMatchObject({
      id: b.id,
      title: "機能説明.pdf",
      fileType: "pdf",
      kind: "reference",
    });
    expect(documentDetail(s.db, a.id)?.body).toContain("敬体で書く");
    expect(libraryPlaces(s.db).find((p) => p.id === "company")?.count).toBe(1);
    expect(() => addDocument(s.ctx, { place: s.dev, title: "空" })).toThrow(/本文を入力するか/);
    expect(() => addDocument({ ...s.ctx, device: "スマホ" }, { place: s.dev, path: src })).toThrow(/PCで行います/);
  });

  it("部長とメンバーが読めるのは自部署・会社・参考資料に指定した他部署の資料（指定した時点の版）だけ", () => {
    const s = setup();
    addDocument(s.ctx, { place: "company", title: "表現ルール", body: "敬体で書く" });
    const spec = addDocument(s.ctx, { place: s.dev, title: "新商品の機能説明", body: "第1版の説明" });
    addDocument(s.ctx, { place: s.dev, title: "開発部の内部メモ", body: "見せない" });
    const { projectId, runId } = startRun(s, [spec.id]);
    // 指定したあとで開発部が資料を更新しても、読めるのは指定した時点の第1版
    addDocument(s.ctx, { place: s.dev, title: "新商品の機能説明", body: "第2版の説明" });

    const titles = readableDocuments(s.db, runId).map((d) => `${d.title}:${d.version}`);
    expect(titles).toContain("表現ルール:1");
    expect(titles).toContain("新商品の機能説明:1");
    expect(titles).not.toContain("開発部の内部メモ:1");
    expect(listForAgent(s.db, runId, "")).toContain(
      "「新商品の機能説明」（開発部の資料室・参考資料・第1版・参考資料に指定）",
    );

    const me = { runId, employeeId: managerOf(s) };
    expect(readForAgent(s.ctx, me, "新商品の機能説明")).toMatchObject({ ok: true });
    expect(readForAgent(s.ctx, me, "新商品の機能説明").text).toContain("第1版の説明");
    expect(readForAgent(s.ctx, me, "新商品の機能説明", 2)).toMatchObject({ ok: false });
    expect(readForAgent(s.ctx, me, "開発部の内部メモ")).toMatchObject({ ok: false });
    // 読んだ記録が資料の利用状況に出る
    const d = documentDetail(s.db, spec.id);
    expect(d?.uses[0]).toMatchObject({ employeeId: me.employeeId, version: 1, projectTitle: "紹介文" });
    expect(d?.referencedBy).toEqual([expect.objectContaining({ projectId, version: 1 })]);
    // プロジェクトの指示文に参考資料が入る
    expect(queries.project(s.db, projectId)?.refDocs).toEqual([
      expect.objectContaining({ title: "新商品の機能説明", place: "開発部", version: 1 }),
    ]);
  });

  it("参考資料を編集で足すと、そのときの版で固定し、指定済みの資料は版を変えない", () => {
    const s = setup();
    const a = addDocument(s.ctx, { place: s.dev, title: "A", body: "1" });
    const p = createProject(s.ctx, { title: "x", body: "y", goal: "z", completionApproval: false, refDocs: [a.id] });
    addDocument(s.ctx, { place: s.dev, title: "A", body: "2" });
    const b = addDocument(s.ctx, { place: s.dev, title: "B", body: "1" });
    updateProject(s.ctx, p, {
      title: "x",
      body: "y",
      goal: "z",
      completionApproval: false,
      refDocs: [a.id, b.id],
      version: 1,
    });
    expect(queries.project(s.db, p)?.refDocs.map((r) => `${r.title}:${r.version}`)).toEqual(["A:1", "B:1"]);
  });

  it("PDFは作業フォルダの「参考資料」にコピーし、Read で読めるよう置き場所を返す", () => {
    const s = setup();
    const src = join(s.dataDir, "report.pdf");
    writeFileSync(src, "%PDF-1.4 report");
    addDocument(s.ctx, { place: s.planning, title: "前月のレポート", path: src });
    const { runId } = startRun(s);
    const r = readForAgent(s.ctx, { runId, employeeId: managerOf(s) }, "前月のレポート");
    expect(r.text).toContain("参考資料/前月のレポート_第1版.pdf");
    const copied = join(workspaceDir(s.ctx, runId), "参考資料", "前月のレポート_第1版.pdf");
    expect(existsSync(copied)).toBe(true);
    expect(readFileSync(copied, "utf8")).toBe("%PDF-1.4 report");
  });

  it("道具：部長は依頼で読ませる資料を指定でき、読めない資料の指定は断る。成果物のファイルはそのままコピーする", () => {
    const s = setup();
    addDocument(s.ctx, { place: "company", title: "表現ルール", body: "敬体" });
    const { runId } = startRun(s);
    const caller = { role: "manager" as const, employeeId: managerOf(s), runId, agentRunId: "" };
    const list = callTool(s.ctx, caller, "list_documents", {});
    expect(list.text).toContain("「表現ルール」（会社の資料室");
    const read = callTool(s.ctx, caller, "read_document", { title: "存在しない資料" });
    expect(read.isError).toBe(true);
    // 作業フォルダの画像を成果物として保存する（文字に直さない）
    writeFileSync(join(workspaceDir(s.ctx, runId), "cover.png"), Buffer.from([1, 2, 3, 4]));
    const saved = callTool(s.ctx, caller, "save_document", { title: "表紙", kind: "deliverable", file: "cover.png" });
    expect(saved.text).toContain("第1版");
    const doc = queries.project(s.db, startRunProject(s, runId))?.run?.documents.find((d) => d.title === "表紙");
    expect(doc).toMatchObject({ fileType: "image", size: 4 });
  });
});

function startRunProject(s: ReturnType<typeof setup>, runId: string) {
  return (s.db.prepare("SELECT project_id FROM project_runs WHERE id = ?").get(runId) as { project_id: string })
    .project_id;
}

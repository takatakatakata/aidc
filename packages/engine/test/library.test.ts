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
  setForCeo,
  updateProject,
} from "../src/index.ts";
import { headingsOf, listForAgent, READ_LIMIT, readableDocuments, readForAgent, readText } from "../src/library.ts";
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

/** 06 の資料に似せた長い資料（1,915行。節ごとに見出し、各行に行番号の印） */
function longDoc(lines = 1915) {
  const out: string[] = [];
  for (let i = 1; i <= lines; i++) {
    if (i === 1) out.push("# ゲームの企画書");
    else if (i % 100 === 2) out.push(`## 第${Math.ceil(i / 100)}章`);
    else if (i % 50 === 2) out.push(`### 節${i}`);
    else out.push(`行${i}：広いフィールドを歩き、敵と戦い、町で買い物をする。`.padEnd(40, "。"));
  }
  return `${out.join("\n")}\n`;
}

describe("長い資料を範囲で読む（Q006、v0.124）", () => {
  it("見出しはコードの囲みの中を除き、行番号付きで取り出す", () => {
    const lines = ["# 表題", "本文", "```md", "# 囲みの中", "```", "## 節 ##", "#タグ"];
    expect(headingsOf(lines)).toEqual([
      { line: 1, level: 1, text: "表題" },
      { line: 6, level: 2, text: "節" },
    ]);
  });

  it("上限より短い資料は、範囲を省くと本文をそのまま返す", () => {
    expect(readText("# 表題\n本文\n")).toEqual({ ok: true, text: "# 表題\n本文\n" });
  });

  it("範囲を省いて長い資料を読むと、行数・見出しの一覧・先頭の一部と、続きの行番号を返す", () => {
    const body = longDoc();
    const r = readText(body);
    expect(r.ok).toBe(true);
    expect(r.text.length).toBeLessThanOrEqual(READ_LIMIT);
    expect(r.text).toContain("全1,915行");
    expect(r.text).toContain("1行目 # ゲームの企画書");
    expect(r.text).toContain("1902行目 ## 第20章");
    expect(r.text).toContain("行3：");
    expect(r.text).not.toContain("行1900：");
    expect(r.text).toMatch(/続きは from_line: \d+ ---$/);
  });

  it("続きの行番号をたどると、上限を超えずに最後の行まで1行も欠けずに読める", () => {
    const body = longDoc();
    const lines = body.trimEnd().split("\n");
    const got: string[] = [];
    let from = 1;
    for (let guard = 0; guard < 100; guard++) {
      const r = readText(body, { fromLine: from });
      expect(r.ok).toBe(true);
      expect(r.text.length).toBeLessThanOrEqual(READ_LIMIT + 200);
      const m = /^(\d+)〜(\d+)行目（[^）]*）：\n([\s\S]*)\n\n（[^\n]*）$/.exec(r.text);
      if (!m) throw new Error(r.text.slice(0, 200));
      expect(Number(m[1])).toBe(from);
      got.push(...(m[3] ?? "").split("\n"));
      const next = /続きは from_line: (\d+)/.exec(r.text)?.[1];
      if (!next) {
        expect(r.text).toContain("資料の最後まで返しました");
        break;
      }
      from = Number(next);
    }
    expect(got).toEqual(lines);
  });

  it("範囲を指定すると、その行だけを返し、範囲の外れは理由を返す", () => {
    const body = longDoc();
    const r = readText(body, { fromLine: 1900, toLine: 1902 });
    expect(r.text).toMatch(/^1900〜1902行目（全1,915行・/);
    expect(r.text).toContain("行1900：");
    expect(r.text).toContain("## 第20章");
    expect(r.text).not.toContain("行1903：");
    expect(r.text).toContain("1915行目まであります");
    expect(readText(body, { fromLine: 2000 })).toMatchObject({ ok: false });
    expect(readText(body, { fromLine: 0 })).toMatchObject({ ok: false });
    expect(readText(body, { fromLine: 10, toLine: 5 })).toMatchObject({ ok: false });
    // to_line が行数を超えても最後の行までにする
    expect(readText(body, { fromLine: 1915, toLine: 3000 }).text).toContain("資料の最後まで返しました");
  });

  it("outline: true は見出しだけを返し、範囲で絞れる。見出しがなければそう伝える", () => {
    const body = longDoc();
    const all = readText(body, { outline: true }).text;
    expect(all).toContain("1行目 # ゲームの企画書");
    expect(all).toContain("1852行目 ### 節1852");
    expect(all).not.toContain("行3：");
    const part = readText(body, { outline: true, fromLine: 1800, toLine: 1915 }).text;
    expect(part).toContain("1800〜1915行目の見出しの一覧");
    expect(part).toContain("1802行目 ## 第19章");
    expect(part).not.toContain("1702行目");
    expect(readText("本文だけ\n", { outline: true }).text).toContain("見出しはありません");
  });

  it("見出しが上限に収まらないときは深い見出しから省き、1行が上限を超えるときはその行を途中で切る", () => {
    const many = Array.from({ length: 400 }, (_, i) => (i % 2 ? `### 小見出し${i}` : `## 見出し${i}`)).join("\n");
    const o = readText(many, { outline: true }, 4000).text;
    expect(o).toContain("## 見出し0");
    expect(o).not.toContain("### 小見出し1");
    expect(o).toContain("## までを示しました");
    // いちばん浅い見出しだけでも収まらなければ途中で切り、続きの見方を示す
    const cut = readText(many, { outline: true }, 1000).text;
    expect(cut).toMatch(/ここまで。続きは outline: true と from_line: \d+ で見られます/);
    const r = readText(`${"あ".repeat(500)}\n次の行`, { fromLine: 1 }, 100);
    expect(r.text).toContain("1行目は長いため");
    expect(r.text).toContain("続きは from_line: 2");
  });

  it("道具：参考資料の長い資料を範囲で読め、何度に分けて読んでも利用状況は1回にまとめる", () => {
    const s = setup();
    const spec = addDocument(s.ctx, { place: s.dev, title: "06 ゲームの企画書", body: longDoc() });
    const { runId } = startRun(s, [spec.id]);
    const caller = { role: "manager" as const, employeeId: managerOf(s), runId, agentRunId: "" };
    const head = callTool(s.ctx, caller, "read_document", { title: "06 ゲームの企画書" });
    expect(head.text).toContain("資料「06 ゲームの企画書」（開発部の資料室・第1版）");
    expect(head.text).toContain("1902行目 ## 第20章");
    const tail = callTool(s.ctx, caller, "read_document", {
      title: "06 ゲームの企画書",
      from_line: 1900,
      to_line: "1915",
    });
    expect(tail.text).toContain("行1915：");
    expect(tail.text).toContain("資料の最後まで返しました");
    const outline = callTool(s.ctx, caller, "read_document", { title: "06 ゲームの企画書", outline: true });
    expect(outline.text).toContain("見出しの一覧（行番号付き）");
    const bad = callTool(s.ctx, caller, "read_document", { title: "06 ゲームの企画書", from_line: 5000 });
    expect(bad.isError).toBe(true);
    expect(documentDetail(s.db, spec.id)?.uses).toHaveLength(1);
  });
});

describe("CEO向けの印（要件 Q129 (3)）", () => {
  it("CEOが資料の画面で付け外しでき、ゴミ箱の資料や誤った値は断る", () => {
    const s = setup();
    const a = addDocument(s.ctx, { place: "company", title: "見る手順", body: "# 手順" });
    expect(documentDetail(s.db, a.id)?.forCeo).toBe(false);
    setForCeo(s.ctx, a.id, true);
    expect(documentDetail(s.db, a.id)?.forCeo).toBe(true);
    setForCeo(s.ctx, a.id, false);
    expect(documentDetail(s.db, a.id)?.forCeo).toBe(false);
    expect(() => setForCeo(s.ctx, a.id, "yes")).toThrow(/true か false/);
    expect(() => setForCeo(s.ctx, "doc_none", true)).toThrow(/見つかりません/);
  });
});

function startRunProject(s: ReturnType<typeof setup>, runId: string) {
  return (s.db.prepare("SELECT project_id FROM project_runs WHERE id = ?").get(runId) as { project_id: string })
    .project_id;
}

import { describe, expect, it } from "vitest";
import {
  CEO_FOLDER,
  cleanPath,
  displayName,
  folderView,
  MEMO_FOLDER,
  type Placement,
  pathDirs,
  searchDocs,
  stepOf,
} from "../src/doc-tree.ts";

type Doc = { id: string; title: string; path: string; forCeo: boolean; fileName: string; run: string };
const doc = (id: string, run: string, path: string, o: { title?: string; forCeo?: boolean } = {}): Doc => ({
  id,
  run,
  path,
  title: o.title ?? (path ? `作業（${path}）` : id),
  forCeo: o.forCeo ?? false,
  fileName: path.split("/").pop() || "content.md",
});
const place = (d: Doc): Placement => ({
  base: ["ゲーム", d.run],
  rest: d.path ? pathDirs(d.path) : [MEMO_FOLDER],
});

describe("資料のフォルダの表示（要件 Q129、v0.128）", () => {
  const docs = [
    doc("a", "第2回", "docs/test/R2/結果.md", { forCeo: true }),
    doc("b", "第2回", "docs/test/R2/写し10.png"),
    doc("c", "第2回", "docs/test/R2/写し9.png"),
    doc("d", "第2回", "Assets/Game/U03/Field.cs"),
    doc("e", "第2回", "", { title: "部長メモ：決定事項" }),
    doc("f", "第1回", "README.md"),
  ];

  it("置き場所の区切りは資料の順（新しい順）、その中は名前の順に並べ、CEO向けを先頭・メモを最後に置く", () => {
    expect(folderView(docs, place, []).folders.map((f) => [f.name, f.count])).toEqual([["ゲーム", 6]]);
    expect(folderView(docs, place, ["ゲーム"]).folders.map((f) => f.name)).toEqual(["第2回", "第1回"]);
    const run = folderView(docs, place, ["ゲーム", "第2回"]);
    expect(run.folders.map((f) => [f.name, f.kind, f.count])).toEqual([
      [CEO_FOLDER, "ceo", 1],
      ["Assets", "plain", 1],
      ["docs", "plain", 3],
      [MEMO_FOLDER, "memo", 1],
    ]);
    expect(run.files).toEqual([]);
    // ファイルは名前の順。数字は数として並べる（写し9 → 写し10）
    expect(folderView(docs, place, ["ゲーム", "第2回", "docs", "test", "R2"]).files.map((d) => d.id)).toEqual([
      "a",
      "c",
      "b",
    ]);
    expect(folderView(docs, place, ["ゲーム", "第2回", CEO_FOLDER]).files.map((d) => d.id)).toEqual(["a"]);
    expect(folderView(docs, place, ["ゲーム", "第1回"]).files.map((d) => d.id)).toEqual(["f"]);
  });

  it("名前と場所で、現在地より下を探す", () => {
    expect(searchDocs(docs, place, ["ゲーム", "第2回"], "写し").map((r) => [r.doc.id, r.where.join("/")])).toEqual([
      ["c", "docs/test/R2"],
      ["b", "docs/test/R2"],
    ]);
    expect(searchDocs(docs, place, ["ゲーム", "第2回"], "readme")).toEqual([]);
    expect(searchDocs(docs, place, ["ゲーム"], "readme").map((r) => r.doc.id)).toEqual(["f"]);
    expect(searchDocs(docs, place, [], "  ")).toEqual([]);
  });

  it("名前は場所のファイル名、ステップの名前は資料の名前から取り出す", () => {
    expect(cleanPath("./docs\\a//b.md")).toBe("docs/a/b.md");
    expect(pathDirs("./docs/a/b.md")).toEqual(["docs", "a"]);
    expect(displayName({ title: "U01（Assets/U01.cs）", path: "Assets/U01.cs" })).toBe("U01.cs");
    expect(displayName({ title: "部長メモ", path: "" })).toBe("部長メモ");
    expect(stepOf({ title: "第1回 U01 操作（原っぱ）（Assets/U01.cs）", path: "Assets/U01.cs" })).toBe(
      "第1回 U01 操作（原っぱ）",
    );
    expect(stepOf({ title: "テスト項目一覧", path: "docs/a.md" })).toBe("");
  });
});

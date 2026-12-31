import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "@aidc/store";
import { describe, expect, it, vi } from "vitest";
import {
  ASSET_IMPORT_DIR,
  ASSET_STORE_DIR,
  addAsset,
  assetShelf,
  changeProjectAssets,
  findDownloads,
  placeText,
  removeAsset,
  updateAsset,
} from "../src/assets.ts";
import { createProject, Engine, queries, requestProject } from "../src/index.ts";
import { workspaceDir } from "../src/ops.ts";
import { projectBlock } from "../src/prompts.ts";
import { type Caller, callToolAsync, toolsOf, USE_ASSET_TOOL } from "../src/tools.ts";
import type { UnityUse } from "../src/unity.ts";

// 写したあとに残る空き（5GB）を見る決まりが、試験を動かす Mac の空きに左右されないようにする
const disk = vi.hoisted(() => ({ freeGb: 100 }));
vi.mock("node:fs", async (load) => ({
  ...(await load<typeof import("node:fs")>()),
  statfsSync: () => ({ bavail: disk.freeGb * 1024 ** 2, bsize: 1024 }),
}));

import { TurnConnector } from "./turns.ts";

// 素材棚（Q126、M21）：登録・状態・外す・プロジェクトで選ぶ・指示文・社員の道具

function setup() {
  const store = openStore(":memory:");
  const root = mkdtempSync(join(tmpdir(), "aidc-assets-"));
  const dataDir = join(root, "data");
  mkdirSync(dataDir);
  const engine = new Engine({
    seed: "sample",
    store,
    agent: new TurnConnector({}),
    dataDir,
    replayScenario: "t",
    manual: true,
  });
  // ホームフォルダの代わり：Unity のダウンロードと、CEO の素材のフォルダ
  const home = join(root, "home");
  const store5 = join(home, ASSET_STORE_DIR, "Ruins Co", "3D ModelsEnvironments");
  mkdirSync(store5, { recursive: true });
  const pkg = join(store5, "Stylized Ruins.unitypackage");
  writeFileSync(pkg, "unitypackage-bytes");
  const folder = join(home, "素材", "足音");
  mkdirSync(join(folder, "stone"), { recursive: true });
  writeFileSync(join(folder, "stone", "step1.wav"), "wav1");
  writeFileSync(join(folder, "stone", "step2.wav"), "wav22");
  writeFileSync(join(folder, "LICENSE.txt"), "CC0");
  writeFileSync(join(home, "secret.txt"), "secret");
  symlinkSync(join(home, "secret.txt"), join(folder, "link.txt"));
  const db = store.db;
  const dept = queries.org(db).departments[0];
  if (!dept) throw new Error();
  return { db, ctx: engine.ctx, home, pkg, folder, dept: dept.id };
}

describe("素材棚", () => {
  it("Unity のダウンロードを名前と発行元で見つけ、棚に入れたものは一覧から外す", () => {
    const s = setup();
    expect(findDownloads(s.home)).toEqual([
      expect.objectContaining({ name: "Stylized Ruins", publisher: "Ruins Co", category: "3D ModelsEnvironments" }),
    ]);
    const id = addAsset(s.ctx, { path: s.pkg }, s.home);
    const shelf = assetShelf(s.db, s.home);
    expect(shelf.downloads).toEqual([]);
    expect(shelf.assets).toEqual([
      expect.objectContaining({
        id,
        name: "Stylized Ruins",
        kind: "unitypackage",
        source: "Unity アセットストア（Ruins Co）",
        state: "ok",
        size: 18,
      }),
    ]);
    expect(shelf.assets[0]?.place).toMatch(/^.*Asset Store-5\.x/);
    expect(placeText(join(s.home, "a"), s.home)).toBe("~/a");
  });

  it("フォルダは中のファイルを合わせて測り、リンクは数えない。登録できない場所を断る", () => {
    const s = setup();
    const id = addAsset(s.ctx, { path: s.folder, license: "CC0", memo: "足音", category: " 音 " }, s.home);
    expect(assetShelf(s.db, s.home).assets[0]).toMatchObject({
      id,
      kind: "folder",
      name: "足音",
      size: 12,
      category: "音",
    });
    // 分類は編集で変えられ、1行・40字まで（要件 Q126 (7)）
    updateAsset(s.ctx, id, { category: "効果", version: 1 });
    expect(assetShelf(s.db, s.home).assets[0]?.category).toBe("効果");
    expect(() => updateAsset(s.ctx, id, { category: "a\nb", version: 2 })).toThrow(/1行/);
    expect(() => updateAsset(s.ctx, id, { category: "あ".repeat(41), version: 2 })).toThrow(/40字/);
    const bad = (path: string, msg: RegExp) => expect(() => addAsset(s.ctx, { path }, s.home)).toThrow(msg);
    bad(join(s.home, "secret.txt"), /\.unitypackage のファイルかフォルダ/);
    bad(s.home, /ホームフォルダ/);
    bad(s.ctx.dataDir, /AIDC のデータ/);
    bad(s.folder, /もう棚にあります/);
    bad(join(s.folder, "link.txt"), /リンク/);
    bad("relative/path", /選んでください/);
    mkdirSync(join(s.home, "別"));
    expect(() => addAsset(s.ctx, { path: join(s.home, "別"), name: "足音" }, s.home)).toThrow(/別の名前/);
    // スマホからは登録しない
    expect(() => addAsset({ ...s.ctx, device: "iPhone" }, { path: s.pkg }, s.home)).toThrow(/PCで行います/);
  });

  it("元が変われば「更新あり」、消えれば「見つからない」。確かめたら控えを新しくする", () => {
    const s = setup();
    const id = addAsset(s.ctx, { path: s.pkg }, s.home);
    writeFileSync(s.pkg, "changed-bytes-longer");
    const a = assetShelf(s.db, s.home).assets[0];
    expect(a?.state).toBe("changed");
    updateAsset(s.ctx, id, { version: a?.version, recheck: true, license: "標準の規約" });
    expect(assetShelf(s.db, s.home).assets[0]).toMatchObject({ state: "ok", license: "標準の規約", version: 2 });
    expect(() => updateAsset(s.ctx, id, { version: 1, memo: "x" })).toThrow(/更新されています/);
    rmSync(s.pkg);
    expect(assetShelf(s.db, s.home).assets[0]?.state).toBe("missing");
  });

  it("プロジェクトで選び、依頼したあとも変えられる。使っている間は棚から外せず、外しても元は消さない", () => {
    const s = setup();
    const pkg = addAsset(s.ctx, { path: s.pkg }, s.home);
    const steps = addAsset(s.ctx, { path: s.folder }, s.home);
    const pid = createProject(s.ctx, {
      title: "遺跡",
      body: "作る",
      goal: "遊べる",
      completionApproval: false,
      assets: [pkg],
    });
    expect(queries.project(s.db, pid)?.assets).toEqual([
      { id: pkg, name: "Stylized Ruins", kind: "unitypackage", state: "ok" },
    ]);
    requestProject(s.ctx, pid, s.dept, 1);
    const v = queries.project(s.db, pid)?.version;
    changeProjectAssets(s.ctx, pid, { assets: [pkg, steps], version: v });
    expect(queries.project(s.db, pid)?.assets.map((a) => a.name)).toEqual(["Stylized Ruins", "足音"]);
    expect(() => changeProjectAssets(s.ctx, pid, { assets: [], version: v })).toThrow(/更新されています/);
    expect(() =>
      changeProjectAssets(s.ctx, pid, { assets: ["ast_none"], version: queries.project(s.db, pid)?.version }),
    ).toThrow(/棚にありません/);
    const history = s.db.prepare("SELECT summary FROM history WHERE kind = 'project_assets'").all();
    expect(history).toEqual([{ summary: "プロジェクト「遺跡」の使う素材を変えた：「Stylized Ruins」「足音」" }]);
    const a = assetShelf(s.db, s.home).assets.find((x) => x.id === steps);
    expect(a?.projects.map((p) => p.title)).toEqual(["遺跡"]);
    expect(() => removeAsset(s.ctx, steps, a?.version)).toThrow(/「遺跡」が使っているため外せません/);
    // 完了・中止したプロジェクトは変えられず、そのプロジェクトだけが使う素材は外せる
    s.db.prepare("UPDATE projects SET status = 'completed' WHERE id = ?").run(pid);
    expect(() => changeProjectAssets(s.ctx, pid, { assets: [], version: queries.project(s.db, pid)?.version })).toThrow(
      /完了・中止/,
    );
    removeAsset(s.ctx, steps, a?.version);
    expect(existsSync(join(s.folder, "LICENSE.txt"))).toBe(true);
    expect(queries.project(s.db, pid)?.assets.map((x) => x.name)).toEqual(["Stylized Ruins"]);
  });

  it("選んだ素材を、名前・ライセンス・使い方とともに指示文に載せる", () => {
    const s = setup();
    const id = addAsset(s.ctx, { path: s.folder, license: "CC0", memo: "石の床の足音", source: "Kenney" }, s.home);
    const pid = createProject(s.ctx, { title: "遺跡", body: "作る", goal: "遊べる", completionApproval: false });
    expect(projectBlock(s.db, pid)).not.toContain("使う素材");
    createProject(s.ctx, { title: "別", body: "b", goal: "g", completionApproval: false, assets: [id] });
    changeProjectAssets(s.ctx, pid, { assets: [id], version: queries.project(s.db, pid)?.version });
    const text = projectBlock(s.db, pid);
    expect(text).toContain("使う素材（CEO が素材棚から選んだもの");
    expect(text).toContain("- 「足音」（フォルダ・1KB）／入手先：Kenney／ライセンス：CC0／用途：石の床の足音");
    expect(text).toContain("use_asset");
    expect(text).toContain("run_unity の import で asset");
  });
});

describe("素材を使う道具", () => {
  function started() {
    const s = setup();
    const pkg = addAsset(s.ctx, { path: s.pkg }, s.home);
    const steps = addAsset(s.ctx, { path: s.folder }, s.home);
    mkdirSync(join(s.home, "ほか"));
    writeFileSync(join(s.home, "ほか", "a.txt"), "a");
    addAsset(s.ctx, { path: join(s.home, "ほか") }, s.home);
    const pid = createProject(s.ctx, {
      title: "遺跡",
      body: "作る",
      goal: "遊べる",
      completionApproval: false,
      assets: [pkg, steps],
    });
    requestProject(s.ctx, pid, s.dept, 1);
    const run = queries.project(s.db, pid)?.run;
    if (!run) throw new Error();
    const caller: Caller = { agentRunId: "a", employeeId: "e", runId: run.id, role: "member", assets: true };
    const root = workspaceDir(s.ctx, run.id);
    return {
      ...s,
      caller,
      root,
      use: (i: Record<string, unknown>, c: Partial<Caller> = {}) =>
        callToolAsync(s.ctx, { ...caller, ...c }, USE_ASSET_TOOL.name, i),
    };
  }

  it("素材が選ばれたメンバーにだけ見せる", () => {
    const base = { agentRunId: "a", employeeId: "e", runId: "r" };
    const names = (c: Partial<Caller>) => toolsOf({ ...base, role: "member", ...c } as Caller).map((t) => t.name);
    expect(names({})).not.toContain(USE_ASSET_TOOL.name);
    expect(names({ assets: true })).toContain(USE_ASSET_TOOL.name);
    expect(names({ role: "manager", assets: true })).not.toContain(USE_ASSET_TOOL.name);
  });

  it("フォルダの中を見て、作業フォルダへ写す。リンクは写さず、同じ名前は置き換えを求める", async () => {
    const s = started();
    const list = await s.use({ asset: "足音", action: "list" });
    expect(list.text).toContain("ファイル 3個");
    expect(list.text).toContain("stone/step1.wav");
    expect(list.text).toContain("リンク 1個は飛ばす");
    const copy = await s.use({ asset: "足音", action: "copy", part: "stone", to: "Assets/ThirdParty/足音" });
    expect(copy.isError).toBeUndefined();
    expect(copy.text).toContain("Assets/ThirdParty/足音/ に写しました（ファイル 2個");
    expect(readFileSync(join(s.root, "Assets/ThirdParty/足音/step2.wav"), "utf8")).toBe("wav22");
    const again = await s.use({ asset: "足音", action: "copy", part: "stone", to: "Assets/ThirdParty/足音" });
    expect(again).toMatchObject({ isError: true, text: expect.stringContaining("replace を true") });
    expect((await s.use({ asset: "足音", action: "copy", to: "all", replace: true })).isError).toBeUndefined();
    expect(existsSync(join(s.root, "all", "link.txt"))).toBe(false);
    expect(existsSync(join(s.root, "all", "LICENSE.txt"))).toBe(true);
    const history = s.db.prepare("SELECT summary FROM history WHERE kind = 'tool:use_asset'").all();
    expect(history).toHaveLength(2);
  });

  it("選ばれていない素材・外への書き込み・書き込み先の外・パッケージは断る", async () => {
    const s = started();
    const err = async (i: Record<string, unknown>, re: RegExp, c: Partial<Caller> = {}) =>
      expect(await s.use(i, c)).toMatchObject({ isError: true, text: expect.stringMatching(re) });
    await err({ asset: "ほか", action: "list" }, /使う素材にありません。使える素材：「Stylized Ruins」「足音」/);
    await err({ asset: "足音", action: "copy", to: "../x" }, /作業フォルダの中/);
    await err({ asset: "足音", action: "copy", to: ".git/x" }, /使えません/);
    await err({ asset: "足音", action: "list", part: "../.." }, /素材の中の場所/);
    await err({ asset: "足音", action: "list", part: "link.txt" }, /リンク/);
    await err({ asset: "Stylized Ruins", action: "list" }, /run_unity の import/);
    await err({ asset: "足音", action: "copy", to: "Assets/x" }, /書き込み先の外/, {
      writeArea: [join(s.root, "Scenes")],
    });
    await err({ asset: "足音", action: "list" }, /選ばれていません/, { assets: false });
    disk.freeGb = 5;
    await err({ asset: "足音", action: "copy", to: "Assets/x" }, /Mac の空きが5GBを切ります/).finally(() => {
      disk.freeGb = 100;
    });
    expect(existsSync(join(s.root, "Assets/x"))).toBe(false);
  });

  it("パッケージは一時置き場に写して取り込み、終わったら消す", async () => {
    const s = started();
    const seen: { package?: string; exists: boolean }[] = [];
    s.ctx.unityHost = {
      run: async (_use, _scope, o) => {
        seen.push({ package: o.package, exists: Boolean(o.package && existsSync(o.package)) });
        return { code: 0, timedOut: false, aborted: false, seconds: 1, lines: [], notable: ["AIDC IMPORTED"], log: "" };
      },
      stop: () => {},
    };
    mkdirSync(join(s.root, "ProjectSettings"), { recursive: true });
    writeFileSync(join(s.root, "ProjectSettings", "ProjectVersion.txt"), "m_EditorVersion: 6000.0.0f1");
    const unity = {
      use: { version: "6000.0.0f1" } as UnityUse,
      scope: { denyRead: [], allowRead: [], denyWrite: [] },
    };
    const r = await callToolAsync(s.ctx, { ...s.caller, unity }, "run_unity", {
      action: "import",
      asset: "Stylized Ruins",
    });
    expect(r.isError).toBeUndefined();
    expect(seen).toEqual([{ package: expect.stringContaining(ASSET_IMPORT_DIR), exists: true }]);
    expect(existsSync(seen[0]?.package ?? "")).toBe(false);
    const history = s.db.prepare("SELECT summary FROM history WHERE kind = 'tool:run_unity'").all();
    expect(history).toEqual([{ summary: "Unity を動かした：import 素材「Stylized Ruins」（成功、1秒）" }]);
    // 元が消えていれば取り込まない
    rmSync(s.pkg);
    const gone = await callToolAsync(s.ctx, { ...s.caller, unity }, "run_unity", {
      action: "import",
      asset: "Stylized Ruins",
    });
    expect(gone).toMatchObject({ isError: true, text: expect.stringContaining("見つかりません") });
    expect(seen).toHaveLength(1);
  });

  it("日時だけが変わっても「更新あり」と示す", () => {
    const s = setup();
    addAsset(s.ctx, { path: s.pkg }, s.home);
    utimesSync(s.pkg, new Date(2020, 0, 1), new Date(2020, 0, 1));
    expect(assetShelf(s.db, s.home).assets[0]?.state).toBe("changed");
  });
});

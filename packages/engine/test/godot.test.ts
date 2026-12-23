import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentRunRequest } from "@aidc/agent";
import { openStore } from "@aidc/store";
import { afterEach, describe, expect, it } from "vitest";
import { claudeToolsFor } from "../src/claude-tools.ts";
import { fakeGodot, GodotChecks, godotFor, godotSetupView, planGodot, readGodot, templateName } from "../src/godot.ts";
import { GODOT_SKILL } from "../src/godot-skill.ts";
import { createProject, decide, Engine, queries, requestProject } from "../src/index.ts";
import { godotBlock } from "../src/prompts.ts";
import { type Turn, TurnConnector } from "./turns.ts";

// Godot（要件 Q122 (10)）：CEO が入れた Godot を確かめ、使える状態なら条件に合う社員に場所と版を伝え、
// AIDC のスキル「godot」を必ず付ける

const temp = (name: string) => mkdtempSync(join(tmpdir(), `aidc-${name}-`));
const USE = { bin: "/Applications/Godot.app/Contents/MacOS/Godot", version: "4.8.stable.official.6b1d9928d" };

/** CEO が入れた形：home/Applications/Godot.app と、版のひな形 */
function fakeMac(o: { templates?: ("web" | "ios")[] } = {}) {
  const home = temp("godot-home");
  const app = join(home, "Applications", "Godot.app");
  mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
  writeFileSync(join(app, "Contents", "MacOS", "Godot"), "");
  const dir = join(home, "Library", "Application Support", "Godot", "export_templates", "4.8.stable");
  mkdirSync(dir, { recursive: true });
  const t = o.templates ?? ["web", "ios"];
  if (t.includes("web")) writeFileSync(join(dir, "web_nothreads_release.zip"), "");
  if (t.includes("ios")) writeFileSync(join(dir, "ios.zip"), "");
  return { home, app, dir };
}

describe("Godot の確かめ", () => {
  it("版から、書き出しのひな形のフォルダの名前を作る", () => {
    expect(templateName("4.8.stable.official.6b1d9928d")).toBe("4.8.stable");
    expect(templateName("4.3.1.stable.official.abc")).toBe("4.3.1.stable");
    expect(templateName("4.4.rc2.official")).toBe("4.4.rc2");
    expect(templateName("4.8.stable")).toBe("4.8.stable");
    expect(templateName("Godot")).toBeUndefined();
  });

  it("「アプリケーション」フォルダの Godot.app と、その版のひな形を読む", async () => {
    const m = fakeMac();
    const calls: string[][] = [];
    const runner = async (cmd: string, args: string[]) => {
      calls.push([cmd, ...args]);
      return { ok: true, out: "4.8.stable.official.6b1d9928d", err: "" };
    };
    const f = await readGodot({ runner, home: m.home, apps: [join(m.home, "none", "Godot.app"), m.app] });
    expect(f).toEqual({
      app: m.app,
      version: "4.8.stable.official.6b1d9928d",
      templates: { dir: m.dir, web: true, ios: true },
    });
    expect(calls).toEqual([[join(m.app, "Contents", "MacOS", "Godot"), "--headless", "--version"]]);
    expect(await readGodot({ runner, home: m.home, apps: [join(m.home, "none", "Godot.app")] })).toEqual({});
    const fail = async () => ({ ok: false, out: "", err: "x" });
    expect(await readGodot({ runner: fail, home: m.home, apps: [m.app] })).toEqual({ app: m.app });
  });

  it("使えるのは Godot 4 で、Web 用と iOS 用のひな形があるとき。足りないものは入れ方を示す", () => {
    const ok = planGodot({
      app: "/Applications/Godot.app",
      version: USE.version,
      templates: { dir: "/t", web: true, ios: true },
    });
    expect(ok.view).toMatchObject({
      usable: true,
      missing: [],
      skill: GODOT_SKILL,
      templates: { web: true, ios: true },
    });
    expect(ok.use).toEqual(USE);
    const none = planGodot({});
    expect(none.use).toBeUndefined();
    expect(none.view.missing[0]).toContain("Godot.app を「アプリケーション」フォルダに入れてください");
    expect(planGodot({ app: "/a" }).view.missing[0]).toContain("版を読めませんでした");
    expect(planGodot({ app: "/a", version: "3.6.stable.official" }).view.missing[0]).toContain(
      "Godot 4 を入れてください",
    );
    const noIos = planGodot({ app: "/a", version: USE.version, templates: { dir: "/t", web: true, ios: false } });
    expect(noIos.use).toBeUndefined();
    expect(noIos.view.missing[0]).toMatch(/^書き出しのひな形（iOS 用）がありません。.*エクスポートテンプレートの管理/);
  });

  it("確かめを使い回し、確かめ直すと読み直す", async () => {
    let n = 0;
    const checks = new GodotChecks(async () => {
      n++;
      return {};
    });
    await checks.check();
    await checks.check();
    expect(n).toBe(1);
    await checks.check(true);
    expect(n).toBe(2);
    const broken = new GodotChecks(async () => {
      throw new Error("x");
    });
    expect((await broken.check()).view.usable).toBe(false);
  });
});

describe("Godot を社員に使わせる", () => {
  it("使えるのは、Godot が使える状態で、Bash を持ち、サンドボックスが「広い」かサンドボックスなしの社員", () => {
    expect(godotFor(USE, ["command"], "wide")).toEqual(USE);
    expect(godotFor(USE, ["command"], "none")).toEqual(USE);
    expect(godotFor(USE, ["command"], "standard")).toBeUndefined();
    expect(godotFor(USE, ["web"], "wide")).toBeUndefined();
    expect(godotFor(undefined, ["command"], "wide")).toBeUndefined();
    const block = godotBlock(USE, ["command"], "wide").join("\n");
    expect(block).toContain(`Godot ${USE.version}`);
    expect(block).toContain(`"${USE.bin}"`);
    expect(block).toContain("aidc-tools:godot");
    expect(block).toContain("xcodebuild");
    expect(block).toContain(".aidc-cache/app-shots/ に置いたまま");
    expect(godotBlock(USE, ["command"], "standard")).toEqual([]);
  });

  it("スキルに、段階の終わりの確認で分かったこと（書き出しの設定・.gdignore・日本語の字・本物の入力での試験）がある", () => {
    // 書き出しの設定のひな形は、2つとも取り込む・外すファイルの項目を持つ（無いと書き出しの記録に ERROR が出る）
    expect(GODOT_SKILL.match(/include_filter=""\nexclude_filter=""/g)).toHaveLength(2);
    expect(GODOT_SKILL).toContain("touch build/.gdignore ios/.gdignore");
    // .gdignore を置いてから取り込む
    expect(GODOT_SKILL.indexOf("touch build/.gdignore")).toBeLessThan(GODOT_SKILL.indexOf("--import"));
    expect(GODOT_SKILL).toMatch(/Web 版では日本語が「□」/);
    expect(GODOT_SKILL).toContain("theme/custom_font");
    expect(GODOT_SKILL).toMatch(/`drag`.*`touch`/);
    expect(GODOT_SKILL).toContain("html/head_include");
  });

  it("AIDC のスキルは、CEOの道具が無くても中身を書いて渡し、同じ名前のCEOのスキルより先に置く", () => {
    const store = openStore(":memory:");
    const home = temp("godot-cc");
    mkdirSync(join(home, ".claude", "skills", "godot"), { recursive: true });
    writeFileSync(join(home, ".claude", "skills", "godot", "SKILL.md"), "---\nname: godot\n---\nCEO のもの\n");
    const dir = temp("godot-run");
    const own = [{ name: "godot", content: GODOT_SKILL }];
    const req = claudeToolsFor(store.db, ["command"], { dir, external: "all", home, own });
    expect(req).toMatchObject({ skills: true, allow: [] });
    expect(req?.pluginDirs).toEqual([join(dir, "aidc-tools")]);
    expect(readFileSync(join(dir, "aidc-tools", "skills", "godot", "SKILL.md"), "utf8")).toBe(GODOT_SKILL);
    expect(claudeToolsFor(store.db, ["command"], { dir, external: "all", home })).toBeUndefined();
  });

  const engines: Engine[] = [];
  afterEach(async () => {
    for (const e of engines.splice(0)) await e.stop();
  });

  async function run(o: { fence: string; caps: string[]; usable?: boolean }) {
    const turns: Record<string, Turn> = {
      "misaki-01": {
        actions: [
          {
            tool: "submit_plan",
            input: {
              summary: "作ります",
              steps: [{ title: "ゲーム", detail: "作る", assignee: "@ren", deliverable: "g.md", check_method: "遊ぶ" }],
            },
          },
        ],
      },
      "misaki-02": { actions: [{ tool: "request_work", input: { step: 1, instruction: "作る" } }] },
      "ren-01": {
        actions: [
          { write: "g.md", content: "g" },
          { tool: "submit_report", input: { summary: "作りました", files: ["g.md"] } },
        ],
      },
    };
    const store = openStore(":memory:");
    const agent = new TurnConnector(turns);
    const engine = new Engine({
      seed: "sample",
      store,
      agent,
      dataDir: temp("godot-data"),
      replayScenario: "t",
      manual: true,
      godot: fakeGodot({ usable: o.usable }),
    });
    engines.push(engine);
    const db = store.db;
    for (const [k, v] of Object.entries({ "access.fence": o.fence, "access.capabilities": "web,command,browser,ios" }))
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(k, v);
    const dept = queries.org(db).departments[0];
    if (!dept) throw new Error();
    db.prepare("UPDATE employees SET capabilities = ? WHERE department_id = ?").run(JSON.stringify(o.caps), dept.id);
    const pid = createProject(engine.ctx, { title: "ゲーム", body: "作る", goal: "遊べる", completionApproval: false });
    requestProject(engine.ctx, pid, dept.id, 1);
    await engine.step();
    const plan = queries.requests(db).find((r) => r.kind === "plan_review");
    if (plan) decide(engine.ctx, plan.id, { decision: "approve", version: plan.version });
    await engine.step();
    await engine.step();
    const last = (key: string) => agent.requests.find((r) => r.replayKey === `t/${key}`) as AgentRunRequest;
    return { engine, boss: last("misaki-02"), ren: last("ren-01") };
  }

  it("実行では、条件に合う社員に Godot の場所とスキルを渡し、部長には使えることを伝える。合わなければ渡さない", async () => {
    const wide = await run({ fence: "wide", caps: ["command"] });
    expect(wide.ren.claudeTools).toMatchObject({ skills: true });
    expect(wide.ren.claudeTools?.pluginDirs[0]).toMatch(/\.tools\/aidc-tools$/);
    expect(existsSync(wide.ren.claudeTools?.pluginDirs[0] ?? "")).toBe(false);
    expect(wide.ren.prompt).toContain("【Godot】");
    expect(wide.ren.prompt).toContain("4.8.stable.official.fake");
    expect(wide.boss.prompt).toContain(
      "Godot：この Mac に Godot 4.8.stable.official.fake が入っている。権限「Bash」を持つ社員が使え",
    );
    expect((await godotSetupView(wide.engine.ctx)).usable).toBe(true);

    const standard = await run({ fence: "standard", caps: ["command"] });
    expect(standard.ren.claudeTools).toBeUndefined();
    expect(standard.ren.prompt).not.toContain("【Godot】");
    expect(standard.boss.prompt).toContain("「作業フォルダだけ」）では使えない");

    const noBash = await run({ fence: "wide", caps: ["web"] });
    expect(noBash.ren.claudeTools).toBeUndefined();
    expect(noBash.ren.prompt).not.toContain("【Godot】");

    const missing = await run({ fence: "wide", caps: ["command"], usable: false });
    expect(missing.ren.claudeTools).toBeUndefined();
    expect(missing.ren.prompt).not.toContain("【Godot】");
    expect(missing.ren.prompt).not.toContain("aidc-tools:godot");
    expect(missing.boss.prompt).not.toContain("Godot：");
  });
});

import { existsSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildArgs, findPlugins, findSkills, parseMcpList } from "@aidc/agent";
import { openStore } from "@aidc/store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claudeToolsFor, pickTools, recordMcp, scanLocalTools, setCompanyTools } from "../src/claude-tools.ts";
import {
  claudeToolsView,
  createProject,
  decide,
  Engine,
  editEmployee,
  queries,
  requestProject,
  settingsOf,
  updateRole,
  updateSettings,
} from "../src/index.ts";
import { judge } from "../src/permissions.ts";
import { TurnConnector } from "./turns.ts";

// スキル・プラグイン・MCP（Q125、技術検証 M18 t4）：CEOが入れたスキル・プラグイン・MCP を、会社全体・役割・社員・プロジェクトで
// 社員に使わせる。CEOのホームフォルダは試験用に作る（AIDC_CLAUDE_HOME）

/** CEOの Claude Code の設定の置き場を作る（スキル2つと同期したスキル1つ、プラグイン1つ） */
function fakeHome() {
  const home = mkdtempSync(join(tmpdir(), "aidc-cc-home-"));
  const skill = (dir: string, name: string, desc: string) => {
    mkdirSync(join(dir, name), { recursive: true });
    writeFileSync(join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${desc}\n---\n本文\n`);
  };
  skill(join(home, ".claude", "skills"), "review", "レビューの手順");
  skill(join(home, ".claude", "skills"), "slides", "資料の作り方");
  skill(join(home, ".claude", "skills", "synced", "bucket-1"), "pdf", "PDF を扱う");
  // 同期したものと同じ名前なら、自分で入れたものを使う
  skill(join(home, ".claude", "skills", "synced", "bucket-1"), "review", "同期したレビュー");
  const plugin = join(home, ".claude", "plugins", "cache", "mkt", "figma", "1.0.0");
  mkdirSync(plugin, { recursive: true });
  writeFileSync(
    join(home, ".claude", "plugins", "installed_plugins.json"),
    JSON.stringify({ version: 2, plugins: { "figma@mkt": [{ scope: "user", installPath: plugin }] } }),
  );
  return { home, plugin };
}

let saved: string | undefined;
let home: ReturnType<typeof fakeHome>;
beforeEach(() => {
  saved = process.env.AIDC_CLAUDE_HOME;
  home = fakeHome();
  process.env.AIDC_CLAUDE_HOME = home.home;
});
afterEach(() => {
  if (saved === undefined) delete process.env.AIDC_CLAUDE_HOME;
  else process.env.AIDC_CLAUDE_HOME = saved;
});

describe("CEOの道具を名前だけで探す", () => {
  it("スキル（自分で入れたものと同期したもの）とプラグインを見つけ、MCP の一覧から合言葉の入りうる部分を除く", () => {
    expect(findSkills().map((s) => [s.name, s.source, s.description])).toEqual([
      ["pdf", "claude.ai", "PDF を扱う"],
      ["review", "personal", "レビューの手順"],
      ["slides", "personal", "資料の作り方"],
    ]);
    expect(findPlugins()).toEqual([{ id: "figma@mkt", dir: home.plugin }]);
    expect(
      parseMcpList(
        [
          "Checking MCP server health…",
          "",
          "claude.ai Slack: https://mcp.example.com/v1/abc?token=SECRET - ✔ Connected",
          "notes: npx -y notes-server --key SECRET - ✗ Failed to connect",
        ].join("\n"),
      ),
    ).toEqual([{ name: "claude.ai Slack", url: "https://mcp.example.com/v1/abc" }, { name: "notes" }]);
  });
});

describe("起動の引数", () => {
  const base = { prompt: "", cwd: "/w", tools: ["Read"] };
  it("道具がなければ、いままでどおりCEOのスキルと MCP を混ぜず、自動メモリを切る", () => {
    const a = buildArgs(base);
    expect(a).toEqual(expect.arrayContaining(["--disable-slash-commands", "--strict-mcp-config"]));
    expect(JSON.parse(a[a.indexOf("--settings") + 1] ?? "{}")).toEqual({ autoMemoryEnabled: false });
  });
  it("スキルはプラグインのフォルダで渡し、MCP は許すものの一覧で絞る（コネクタは URL）", () => {
    const a = buildArgs({
      ...base,
      claudeTools: {
        pluginDirs: ["/r/x.tools/aidc-tools", "/p/figma"],
        skills: true,
        mcp: { names: ["notes"], urls: ["https://mcp.example.com/v1/abc"] },
        allow: ["mcp__notes", "mcp__claude_ai_Slack"],
      },
    });
    expect(a).not.toContain("--disable-slash-commands");
    expect(a).not.toContain("--strict-mcp-config");
    expect(a.filter((_x, i) => a[i - 1] === "--plugin-dir")).toEqual(["/r/x.tools/aidc-tools", "/p/figma"]);
    expect(a[a.indexOf("--tools") + 1]).toBe("Read,Skill");
    expect(a[a.indexOf("--allowedTools") + 1]).toBe("Skill,mcp__notes,mcp__claude_ai_Slack");
    const s = JSON.parse(a[a.indexOf("--settings") + 1] ?? "{}");
    expect(s).toMatchObject({ autoMemoryEnabled: false, disableBundledSkills: true });
    expect(s.allowedMcpServers).toEqual([
      { serverName: "aidc" },
      { serverName: "notes" },
      { serverUrl: "https://mcp.example.com/v1/abc" },
    ]);
    // すべての MCP：一覧で絞らない
    const all = buildArgs({ ...base, claudeTools: { pluginDirs: [], skills: false, mcp: { all: true }, allow: [] } });
    expect(all).not.toContain("--strict-mcp-config");
    expect(all).toContain("--disable-slash-commands");
    expect(JSON.parse(all[all.indexOf("--settings") + 1] ?? "{}").allowedMcpServers).toBeUndefined();
  });
});

async function setup() {
  const store = openStore(":memory:");
  const agent = new TurnConnector({ "misaki-01": { actions: [] } });
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-cc-"));
  const engine = new Engine({ seed: "sample", store, agent, dataDir, replayScenario: "t", manual: true });
  const db = store.db;
  const ctx = engine.ctx;
  const emp = (handle: string) => {
    const e = queries.org(db).employees.find((x) => x.handle === handle);
    if (!e) throw new Error(handle);
    return e;
  };
  const version = () => settingsOf(db).version;
  return { store, agent, engine, db, ctx, dataDir, emp, version };
}

describe("会社全体・役割・社員・プロジェクトの道具", () => {
  it("会社全体で使わせてよいものの中で、役割から引き継ぎ、社員ごとに足す・外す", async () => {
    const t = await setup();
    scanLocalTools(t.ctx);
    recordMcp(t.ctx, [{ name: "notes" }, { name: "claude.ai Slack", url: "https://mcp.example.com/v1/abc" }]);
    const view = claudeToolsView(t.db);
    expect(view.tools.map((x) => `${x.kind}:${x.name}`)).toEqual([
      "mcp:claude.ai Slack",
      "mcp:notes",
      "plugin:figma@mkt",
      "skill:pdf",
      "skill:review",
      "skill:slides",
    ]);
    expect(view.tools.every((x) => x.isNew)).toBe(true);
    setCompanyTools(t.ctx, { allowed: ["skill:review", "skill:pdf", "mcp:notes"], version: view.version });
    expect(claudeToolsView(t.db).tools.some((x) => x.isNew)).toBe(false);
    expect(claudeToolsView(t.db).allowed).toEqual(["mcp:notes", "skill:pdf", "skill:review"]);

    // 役割に付けると、その役割の社員全員に付く（会社全体で許していないものは使えない）
    const ren = t.emp("ren");
    const role = queries.roles(t.db).find((r) => r.id === ren.roleId);
    if (!role) throw new Error();
    const detail = queries.role(t.db, role.id);
    updateRole(t.ctx, role.id, {
      name: role.name,
      model: role.model,
      effort: role.effort,
      skill: detail?.skill ?? "",
      tools: ["skill:review", "skill:slides"],
      version: role.version,
    });
    expect(queries.role(t.db, role.id)?.tools).toEqual(["skill:review", "skill:slides"]);
    const tools = (h: string) =>
      t
        .emp(h)
        .effective.filter((c) => /^(skill|plugin|mcp):/.test(c.capability))
        .map((c) => `${c.capability}<${c.from.join("+")}>`);
    expect(tools("ren")).toEqual(["skill:review<role>"]);
    // 社員に足す・役割の道具を外す
    editEmployee(t.ctx, ren.id, {
      capabilities: [...ren.capabilities, "mcp:notes", "skill:*"],
      version: t.emp("ren").version,
    });
    editEmployee(t.ctx, ren.id, { toolsOff: ["skill:review"], version: t.emp("ren").version });
    expect(tools("ren")).toEqual(["mcp:notes<employee>", "skill:*<employee>"]);
    expect(t.emp("ren").toolsOff).toEqual(["skill:review"]);
    // 起動の時点で、いまある道具の名前に直す（skill:* は会社全体で使わせてよいスキルすべて）
    const caps = t.emp("ren").effective.map((c) => c.capability);
    expect(
      pickTools(t.db, caps, { skill: ["pdf", "review", "slides"], plugin: ["figma@mkt"], mcp: ["notes"] }),
    ).toEqual({ skill: ["pdf", "review"], plugin: [], mcp: ["notes"] });
    // 外部への送信を止めると、MCP とプラグインは使えない（スキルは使える）
    updateSettings(t.ctx, { values: { "access.external": "read" }, version: t.version() });
    expect(tools("ren")).toEqual(["skill:*<employee>"]);
    expect(judge(t.db, "", "mcp:notes")).toEqual({ ok: false, reason: "external" });
    expect(judge(t.db, "", "skill:slides")).toEqual({ ok: false, reason: "tools" });
    expect(judge(t.db, "", "skill:pdf")).toEqual({ ok: true });
  });

  it("会社全体の「すべて」は、後から入れたものも使わせる。見つからなくなったものは渡さない", async () => {
    const t = await setup();
    scanLocalTools(t.ctx);
    setCompanyTools(t.ctx, { allowed: ["skill:*", "mcp:*"], version: claudeToolsView(t.db).version });
    recordMcp(t.ctx, [{ name: "notes" }, { name: "claude.ai Slack", url: "https://mcp.example.com/v1/abc" }]);
    const dir = mkdtempSync(join(tmpdir(), "aidc-cc-run-"));
    const req = claudeToolsFor(t.db, ["skill:*", "mcp:*"], { dir, external: "all" });
    expect(req).toMatchObject({ skills: true, mcp: { all: true }, allow: ["mcp__claude_ai_Slack", "mcp__notes"] });
    // スキルのフォルダには、スキルへのリンクだけを置く
    const skills = join(dir, "aidc-tools", "skills");
    expect(readlinkSync(join(skills, "pdf"))).toBe(join(home.home, ".claude", "skills", "synced", "bucket-1", "pdf"));
    expect(lstatSync(join(skills, "review")).isSymbolicLink()).toBe(true);
    // 後から入れたスキルも渡す
    mkdirSync(join(home.home, ".claude", "skills", "new-one"));
    writeFileSync(join(home.home, ".claude", "skills", "new-one", "SKILL.md"), "---\nname: new-one\n---\n");
    claudeToolsFor(t.db, ["skill:*"], { dir, external: "all" });
    expect(existsSync(join(skills, "new-one"))).toBe(true);
    // 選んだものだけ：一覧で絞り、見つからない MCP は渡さない
    setCompanyTools(t.ctx, {
      allowed: ["skill:review", "mcp:claude.ai Slack", "mcp:gone"],
      version: claudeToolsView(t.db).version,
    });
    const some = claudeToolsFor(t.db, ["skill:*", "mcp:claude.ai Slack", "mcp:gone"], { dir, external: "all" });
    expect(some).toMatchObject({
      skills: true,
      mcp: { names: [], urls: ["https://mcp.example.com/v1/abc"] },
      allow: ["mcp__claude_ai_Slack"],
    });
    expect(existsSync(join(skills, "pdf"))).toBe(false);
    // 道具がなければ何も渡さない
    expect(claudeToolsFor(t.db, ["web"], { dir, external: "all" })).toBeUndefined();
  });

  it("実行では、メンバーに付いた道具だけを渡し、指示文で伝える。終わったらリンクのフォルダだけを消す", async () => {
    const store = openStore(":memory:");
    const agent = new TurnConnector({
      "misaki-01": {
        actions: [
          {
            tool: "submit_plan",
            input: {
              summary: "まとめます",
              steps: [{ title: "資料", detail: "作る", assignee: "@ren", deliverable: "a.md", check_method: "見る" }],
            },
          },
        ],
      },
      "misaki-02": { actions: [{ tool: "request_work", input: { step: 1, instruction: "a.md を作る" } }] },
      "ren-01": {
        actions: [
          { write: "a.md", content: "a" },
          { tool: "submit_report", input: { summary: "作りました", files: ["a.md"] } },
        ],
      },
    });
    const dataDir = mkdtempSync(join(tmpdir(), "aidc-cc-"));
    const engine = new Engine({ seed: "sample", store, agent, dataDir, replayScenario: "t", manual: true });
    const db = store.db;
    const ctx = engine.ctx;
    scanLocalTools(ctx);
    setCompanyTools(ctx, { allowed: ["skill:slides"], version: claudeToolsView(db).version });
    db.prepare("UPDATE employees SET capabilities = ? WHERE handle = 'ren'").run('["web","skill:slides"]');
    const dept = queries.org(db).departments[0];
    if (!dept) throw new Error();
    const pid = createProject(ctx, { title: "資料", body: "作る", goal: "できる", completionApproval: false });
    requestProject(ctx, pid, dept.id, 1);
    await engine.step();
    const plan = queries.requests(db).find((r) => r.kind === "plan_review");
    if (plan) decide(ctx, plan.id, { decision: "approve", version: plan.version });
    await engine.step();
    await engine.step();
    const boss = agent.requests.find((r) => r.replayKey === "t/misaki-01");
    expect(boss?.claudeTools).toBeUndefined();
    expect(boss?.prompt).toContain("@ren が使える権限：WebSearch・WebFetch、スキル「slides」");
    const ren = agent.requests.find((r) => r.replayKey === "t/ren-01");
    expect(ren?.claudeTools).toMatchObject({ skills: true, allow: [] });
    expect(ren?.claudeTools?.mcp).toBeUndefined();
    expect(ren?.prompt).toContain("【CEOのスキル・プラグイン・MCP】");
    expect(ren?.prompt).toContain("aidc-tools:<名前>");
    // 実行が終わると、作ったフォルダ（リンク）を消す。CEOのスキルは消さない
    const dir = ren?.claudeTools?.pluginDirs[0] ?? "";
    expect(dir).toMatch(/\.tools\/aidc-tools$/);
    expect(existsSync(dir)).toBe(false);
    expect(existsSync(join(home.home, ".claude", "skills", "slides", "SKILL.md"))).toBe(true);
  });
});

import { existsSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentRunRequest, buildArgs, findPlugins, findSkills, parseMcpList, parsePluginList } from "@aidc/agent";
import { openStore } from "@aidc/store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  claudeToolsFor,
  learnMcpTools,
  notices,
  pickTools,
  recordMcp,
  scanLocalTools,
  setCompanyTools,
  splitMcpTool,
  unexpectedServers,
} from "../src/claude-tools.ts";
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

// スキル・プラグイン・MCP（Q125、技術検証 M18 t4・M27 t4）：スキルとプラグインは初めから全員が使え、使わせないものを外す。
// MCP は選んだものだけを、会社全体・役割・社員・プロジェクトで使わせる。CEOのホームフォルダは試験用に作る（AIDC_CLAUDE_HOME）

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
  it("プラグインは Claude Code の一覧から、名前・置き場・中の MCP の名前だけを取り出す", () => {
    const p = (id: string, more = {}) => ({ id, scope: "user", enabled: true, installPath: `/p/${id}`, ...more });
    const list = parsePluginList(
      JSON.stringify([
        p("board@mkt", { mcpServers: { board: { env: { KEY: "SECRET" } } }, mcpServerNamespace: "board" }),
        p("figma@synced", { scope: "synced" }),
        p("lint@builtin"),
        p("off@mkt", { enabled: false }),
        p("team@mkt", { scope: "project" }),
      ]),
    );
    expect(list).toEqual([
      { id: "board@mkt", dir: "/p/board@mkt", servers: ["plugin:board:board"] },
      { id: "figma@synced", dir: "/p/figma@synced", servers: [] },
    ]);
    expect(JSON.stringify(list)).not.toContain("SECRET");
    expect(parsePluginList("error")).toBeUndefined();
  });
});

describe("起動の引数", () => {
  const base = { prompt: "", cwd: "/w", tools: ["Read"] };
  it("道具がなければ、いままでどおりCEOのスキルと MCP を混ぜず、自動メモリを切る", () => {
    const a = buildArgs(base);
    expect(a).toEqual(expect.arrayContaining(["--disable-slash-commands", "--strict-mcp-config"]));
    expect(JSON.parse(a[a.indexOf("--settings") + 1] ?? "{}")).toEqual({ autoMemoryEnabled: false });
  });
  it("スキルはプラグインのフォルダで渡し、使わせない MCP を名前で止める。確認を省く指定はしない", () => {
    const a = buildArgs({
      ...base,
      claudeTools: {
        pluginDirs: ["/r/x.tools/aidc-tools", "/p/figma"],
        skills: true,
        mcp: { denied: ["claude.ai Slack", "plugin:figma:x"] },
        readDirs: ["/r/x.tools/aidc-tools/skills"],
      },
      permissionRules: { allow: ["Bash(ls)"], ask: [], deny: [] },
      hookCommand: "h",
    });
    expect(a).not.toContain("--disable-slash-commands");
    expect(a).not.toContain("--strict-mcp-config");
    expect(a.filter((_x, i) => a[i - 1] === "--plugin-dir")).toEqual(["/r/x.tools/aidc-tools", "/p/figma"]);
    expect(a[a.indexOf("--tools") + 1]).toBe("Read,Skill");
    expect(a[a.indexOf("--allowedTools") + 1]).toBe("Skill");
    const s = JSON.parse(a[a.indexOf("--settings") + 1] ?? "{}");
    expect(s).toMatchObject({ autoMemoryEnabled: false, disableBundledSkills: true });
    // 渡したスキルの付属のファイルを読むことだけを許す（M27）
    expect(s.permissions).toEqual({ allow: ["Bash(ls)", "Read(//r/x.tools/aidc-tools/skills/**)"] });
    expect(s.allowedMcpServers).toBeUndefined();
    expect(s.deniedMcpServers).toEqual([{ serverName: "claude.ai Slack" }, { serverName: "plugin:figma:x" }]);
    // フックは CEO の MCP にも掛け、AIDC の道具には掛けない
    const matcher = new RegExp(`^(?:${s.hooks.PreToolUse[0].matcher})$`);
    expect(matcher.test("mcp__notes__send")).toBe(true);
    expect(matcher.test("mcp__aidc__submit_report")).toBe(false);
    // すべての MCP：何も止めない
    const all = buildArgs({ ...base, claudeTools: { pluginDirs: [], skills: false, mcp: { denied: [] } } });
    expect(all).not.toContain("--strict-mcp-config");
    expect(all).toContain("--disable-slash-commands");
    expect(JSON.parse(all[all.indexOf("--settings") + 1] ?? "{}").deniedMcpServers).toBeUndefined();
    // MCP のないプラグインとスキルだけなら、AIDC の道具のほかは読まない
    expect(buildArgs({ ...base, claudeTools: { pluginDirs: ["/p/a"], skills: true } })).toContain(
      "--strict-mcp-config",
    );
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
  const setRole = (t: Awaited<ReturnType<typeof setup>>, more: Partial<Parameters<typeof updateRole>[2]>) => {
    const role = queries.roles(t.db).find((r) => r.id === t.emp("ren").roleId);
    if (!role) throw new Error();
    updateRole(t.ctx, role.id, {
      name: role.name,
      model: role.model,
      effort: role.effort,
      skill: queries.role(t.db, role.id)?.skill ?? "",
      version: role.version,
      ...more,
    });
    return role.id;
  };
  const toolsOf = (t: Awaited<ReturnType<typeof setup>>, h: string) =>
    t
      .emp(h)
      .effective.filter((c) => /^(skill|plugin|mcp):/.test(c.capability))
      .map((c) => `${c.capability}<${c.from.join("+")}>`);

  it("スキルとプラグインは初めから全員が使え、会社全体・役割・社員のどこかで外すと使えない", async () => {
    const t = await setup();
    scanLocalTools(t.ctx);
    expect(toolsOf(t, "ren")).toEqual(["skill:*<company>", "plugin:*<company>"]);
    expect(toolsOf(t, "misaki")).toEqual(["skill:*<company>", "plugin:*<company>"]);
    const view = claudeToolsView(t.db);
    expect(view.tools.every((x) => x.isNew)).toBe(true);
    setCompanyTools(t.ctx, { allowed: [], off: ["skill:slides", "plugin:figma@mkt"], version: view.version });
    expect(claudeToolsView(t.db).tools.some((x) => x.isNew)).toBe(false);
    expect(claudeToolsView(t.db).off).toEqual(["plugin:figma@mkt", "skill:slides"]);
    // 会社全体で外したものは、全員から消える。残りが全部使えるなら「すべて」のまま
    expect(toolsOf(t, "ren")).toEqual(["skill:*<company>"]);
    expect(judge(t.db, "", "skill:slides")).toEqual({ ok: false, reason: "tools" });
    expect(judge(t.db, "", "skill:pdf")).toEqual({ ok: true });
    // 役割で外すと、その役割の社員だけから消える
    const id = setRole(t, { toolsOff: ["skill:pdf"] });
    expect(queries.role(t.db, id)?.toolsOff).toEqual(["skill:pdf"]);
    expect(toolsOf(t, "ren")).toEqual(["skill:review<company>"]);
    expect(toolsOf(t, "misaki")).toEqual(["skill:*<company>"]);
    // 社員で外す
    editEmployee(t.ctx, t.emp("ren").id, { toolsOff: ["skill:review"], version: t.emp("ren").version });
    expect(toolsOf(t, "ren")).toEqual([]);
    // 外部への送信を止めると、プラグインは使えない（スキルは使える）
    setCompanyTools(t.ctx, { allowed: [], off: [], version: t.version() });
    updateSettings(t.ctx, { values: { "access.external": "read" }, version: t.version() });
    expect(toolsOf(t, "misaki")).toEqual(["skill:*<company>"]);
    // 付ける側と外す側を取り違えた一覧は受け付けない
    expect(() => setCompanyTools(t.ctx, { allowed: ["skill:pdf"], version: t.version() })).toThrow("一覧から");
    expect(() => setCompanyTools(t.ctx, { allowed: [], off: ["mcp:a"], version: t.version() })).toThrow("一覧から");
    expect(() => setRole(t, { tools: ["skill:pdf"] })).toThrow("一覧から");
  });

  it("MCP は会社全体で許したものの中で、役割から引き継ぎ、社員ごとに足す・外す", async () => {
    const t = await setup();
    recordMcp(t.ctx, [{ name: "notes" }, { name: "mail" }, { name: "other" }]);
    setCompanyTools(t.ctx, { allowed: ["mcp:notes", "mcp:mail"], version: t.version() });
    expect(toolsOf(t, "ren")).toEqual([]);
    setRole(t, { tools: ["mcp:notes", "mcp:other"] });
    // 会社全体で許していないものは使えない
    expect(toolsOf(t, "ren")).toEqual(["mcp:notes<role>"]);
    const ren = t.emp("ren");
    editEmployee(t.ctx, ren.id, {
      // 社員に付けるのは MCP だけ（スキルとプラグインは初めから付くので持たせない）
      capabilities: [...ren.capabilities, "mcp:mail", "skill:review"],
      version: ren.version,
    });
    expect(t.emp("ren").capabilities).not.toContain("skill:review");
    editEmployee(t.ctx, ren.id, { toolsOff: ["mcp:notes"], version: t.emp("ren").version });
    expect(toolsOf(t, "ren")).toEqual(["mcp:mail<employee>"]);
    const caps = t.emp("ren").effective.map((c) => c.capability);
    expect(pickTools(t.db, caps, { skill: [], plugin: [], mcp: ["notes", "mail", "other"] }).mcp).toEqual(["mail"]);
    updateSettings(t.ctx, { values: { "access.external": "read" }, version: t.version() });
    expect(toolsOf(t, "ren")).toEqual([]);
    expect(judge(t.db, "", "mcp:notes")).toEqual({ ok: false, reason: "external" });
  });

  it("使わせない MCP を名前で止め、プラグインの中の MCP はプラグインごとに渡す", async () => {
    const t = await setup();
    const dir = mkdtempSync(join(tmpdir(), "aidc-cc-run-"));
    scanLocalTools(t.ctx);
    recordMcp(t.ctx, [{ name: "notes" }, { name: "claude.ai Slack", url: "https://mcp.example.com/v1/abc" }]);
    setCompanyTools(t.ctx, { allowed: ["mcp:notes"], version: t.version() });
    const plugins = [{ id: "figma@mkt", dir: home.plugin, servers: ["plugin:figma:canvas"] }];
    const run = (caps: Parameters<typeof claudeToolsFor>[1], p = plugins) =>
      claudeToolsFor(t.db, caps, { dir, external: "all", plugins: p });
    // スキルのフォルダには、スキルへのリンクだけを置く
    const skills = join(dir, "aidc-tools", "skills");
    const all = run(["skill:*", "plugin:*", "mcp:notes"]);
    expect(all).toMatchObject({
      pluginDirs: [join(dir, "aidc-tools"), home.plugin],
      mcp: { denied: ["claude.ai Slack"] },
      expected: ["notes", "plugin:figma:"],
    });
    // 読んでよいのは、スキルのフォルダと、リンクの先だけ（プラグインの MCP の設定などは含めない）
    const pdf = join(home.home, ".claude", "skills", "synced", "bucket-1", "pdf");
    expect(all?.readDirs).toEqual(expect.arrayContaining([skills, realpathSync(pdf), join(home.plugin, "skills")]));
    expect(all?.readDirs).not.toContain(home.plugin);
    expect(readlinkSync(join(skills, "pdf"))).toBe(join(home.home, ".claude", "skills", "synced", "bucket-1", "pdf"));
    expect(lstatSync(join(skills, "review")).isSymbolicLink()).toBe(true);
    // 外したスキルの元のフォルダは含めない
    expect(run(["skill:review"])?.readDirs).not.toContain(pdf);
    // 後から入れたスキルも渡す
    mkdirSync(join(home.home, ".claude", "skills", "new-one"));
    writeFileSync(join(home.home, ".claude", "skills", "new-one", "SKILL.md"), "---\nname: new-one\n---\n");
    run(["skill:*"]);
    expect(existsSync(join(skills, "new-one"))).toBe(true);
    // MCP のないプラグインだけなら、CEOの MCP は読まない。中に MCP があるプラグインだけなら、ほかの MCP は止める
    expect(run(["plugin:*"], [{ id: "figma@mkt", dir: home.plugin, servers: [] }])?.mcp).toBeUndefined();
    expect(run(["plugin:*"])?.mcp).toEqual({ denied: ["claude.ai Slack", "notes"] });
    // 許していないのにつながったものだけを見分ける
    const at = (...names: string[]) =>
      unexpectedServers(
        all,
        names.map((name) => ({ name })),
      );
    expect(at("aidc", "notes", "plugin:figma:canvas")).toEqual([]);
    expect(at("aidc", "new", "plugin:other:x")).toEqual(["new", "plugin:other:x"]);
    // 「すべて許可」なら、後から足したものもそのまま使わせる
    setCompanyTools(t.ctx, { allowed: ["mcp:*"], version: t.version() });
    const every = run(["mcp:*"]);
    expect(every?.mcp).toEqual({ denied: [] });
    expect(unexpectedServers(every, [{ name: "new" }])).toEqual([]);
    // 見つからなくなった MCP しかなければ、何も渡さない
    expect(run(["mcp:gone"])).toBeUndefined();
    expect(run(["web"])).toBeUndefined();
  });

  it("MCP の操作の名前を覚える。禁止して一覧に出なくなったものは残す", async () => {
    const t = await setup();
    recordMcp(t.ctx, [{ name: "claude.ai Slack" }, { name: "a" }, { name: "a__b" }]);
    const tools = () =>
      (t.db.prepare("SELECT server || '/' || tool AS k FROM mcp_tools ORDER BY k").all() as { k: string }[]).map(
        (r) => r.k,
      );
    const up = (...names: string[]) => names.map((name) => ({ name, status: "connected" }));
    learnMcpTools(
      t.db,
      [...up("aidc", "claude.ai Slack", "a", "a__b"), { name: "down", status: "failed" }],
      [
        "Read",
        "mcp__aidc__x",
        "mcp__claude_ai_Slack__send",
        "mcp__claude_ai_Slack__read",
        "mcp__a__one",
        "mcp__a__b__two",
      ],
      [],
    );
    expect(tools()).toEqual(["a/one", "a__b/two", "claude.ai Slack/read", "claude.ai Slack/send"]);
    learnMcpTools(t.db, up("claude.ai Slack"), ["mcp__claude_ai_Slack__list"], ["mcp__claude_ai_Slack__send"]);
    expect(tools()).toEqual(["a/one", "a__b/two", "claude.ai Slack/list", "claude.ai Slack/send"]);
    expect(splitMcpTool(t.db, "mcp__claude_ai_Slack__send")).toEqual({ server: "claude.ai Slack", op: "send" });
    expect(splitMcpTool(t.db, "mcp__a__b__two")).toEqual({ server: "a__b", op: "two" });
  });

  it("許していない MCP がつながったら、社員が動く前に止めて始め直し、CEOに1回知らせる", async () => {
    for (const again of [false, true]) {
      const store = openStore(":memory:");
      const seen: AgentRunRequest[] = [];
      const agent = new TurnConnector({ "misaki-01": { actions: [] } });
      const real = agent.run.bind(agent);
      agent.run = async function* (req) {
        seen.push(req);
        const names = ["aidc", "notes", ...(again || seen.length === 1 ? ["surprise"] : [])];
        yield {
          kind: "started",
          sessionId: req.newSessionId,
          tools: ["mcp__notes__send"],
          mcpServers: names.map((name) => ({ name, status: "connected" })),
        };
        yield* real(req);
      };
      const engine = new Engine({
        seed: "sample",
        store,
        agent,
        dataDir: mkdtempSync(join(tmpdir(), "aidc-cc-")),
        replayScenario: "t",
        manual: true,
      });
      const db = store.db;
      recordMcp(engine.ctx, [{ name: "notes" }]);
      setCompanyTools(engine.ctx, { allowed: ["mcp:notes"], version: settingsOf(db).version });
      db.prepare("UPDATE employees SET capabilities = '[\"mcp:notes\"]' WHERE handle = 'misaki'").run();
      const dept = queries.org(db).departments[0];
      const pid = createProject(engine.ctx, { title: "資料", body: "作る", goal: "できる", completionApproval: false });
      requestProject(engine.ctx, pid, dept?.id ?? "", 1);
      await engine.step();
      expect(seen[0]?.claudeTools?.mcp).toEqual({ denied: [] });
      // Playwright は窓を出さず、プロフィールを残さずに動かす
      expect(seen[0]?.env).toMatchObject({ PLAYWRIGHT_MCP_HEADLESS: "true", PLAYWRIGHT_MCP_ISOLATED: "true" });
      expect(seen[1]?.claudeTools?.mcp).toEqual({ denied: ["surprise"] });
      // 始めかけた会話の番号は使い回さない
      expect(seen[1]?.newSessionId).not.toBe(seen[0]?.newSessionId);
      expect(db.prepare("SELECT manager_session AS s FROM project_runs").get()).toEqual({ s: seen[1]?.newSessionId });
      expect(notices(db).map((n) => n.kind)).toEqual(["mcp-new"]);
      expect(claudeToolsView(db).tools.find((x) => x.name === "surprise")).toMatchObject({
        isNew: true,
        present: true,
      });
      // それでもつながるときは、社員を動かさない
      expect(agent.requests.length).toBe(again ? 0 : 1);
    }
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
    setCompanyTools(ctx, { allowed: [], off: ["skill:pdf", "plugin:*"], version: claudeToolsView(db).version });
    db.prepare(
      "UPDATE employees SET capabilities = '[\"web\"]', tools_off = '[\"skill:review\"]' WHERE handle = 'ren'",
    ).run();
    db.prepare("UPDATE employees SET tools_off = '[\"skill:*\"]' WHERE handle = 'misaki'").run();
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
    expect(ren?.claudeTools).toMatchObject({ skills: true });
    expect(ren?.claudeTools?.mcp).toBeUndefined();
    expect(ren?.prompt).toContain("【CEOのスキル・プラグイン・MCP】");
    expect(ren?.prompt).toContain("aidc-tools:<名前>");
    // 実行が終わると、作ったフォルダ（リンク）を消す。CEOのスキルは消さない
    const dir = ren?.claudeTools?.pluginDirs[0] ?? "";
    expect(dir).toMatch(/\.tools\/aidc-tools$/);
    // スキルの付属のファイルを読めるよう、読ませない場所（合言葉を置く run など）の外に置く（M27）
    for (const d of ren?.denyReadFiles ?? [])
      expect(realpathSync(dataDir) + dir.slice(dataDir.length)).not.toContain(`${d}/`);
    expect(ren?.denyReadFiles).toContain(join(realpathSync(dataDir), "run"));
    expect(existsSync(dir)).toBe(false);
    expect(existsSync(join(home.home, ".claude", "skills", "slides", "SKILL.md"))).toBe(true);
  });
});

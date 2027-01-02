import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Proposal, RightsOp } from "@aidc/shared";
import { openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
import {
  createProject,
  Engine,
  executeProposal,
  permissionRules,
  postToAdvisor,
  queries,
  savePermissionRules,
  searchHistory,
  setCompanyTools,
  settingsOf,
  threadDetail,
  threads,
} from "../src/index.ts";
import { type Action, type Turn, TurnConnector } from "./turns.ts";

// 相談役から権限を変える案（要件「相談役が行える操作」(1)〜(3)、M28 段階C）

const PUSH = "git push *";
const CF = "npx cf deploy --prebuilt *";

const notesOf = (p: Proposal | undefined) => ((p?.ops[0] as { notes?: string[] } | undefined)?.notes ?? []).join();

function setup() {
  const store = openStore(":memory:");
  const turns: Record<string, Turn> = {};
  const engine = new Engine({
    seed: "sample",
    store,
    agent: new TurnConnector(turns),
    dataDir: mkdtempSync(join(tmpdir(), "aidc-rights-")),
    manual: true,
    retryDelayMs: 0,
  });
  const { db } = store;
  const ctx = engine.ctx;
  const agent = (engine as unknown as { opts: { agent: TurnConnector } }).opts.agent;
  for (const [kind, name] of [
    ["mcp", "Playwright"],
    ["mcp", "Linear"],
    ["skill", "xlsx"],
    ["plugin", "design@market"],
  ] as const)
    db.prepare("INSERT INTO claude_tools (kind, name, present, last_seen) VALUES (?, ?, 1, '')").run(kind, name);
  const projectId = createProject(ctx, { title: "タスク管理", body: "作る", goal: "動く", completionApproval: false });
  let n = 0;
  const thread = threads(db)[0]?.id ?? "";
  /** 相談役の道具を呼ばせ、返ってきた文を得る */
  const ask = async (...actions: Action[]) => {
    const key = `advisor-${String(++n).padStart(2, "0")}`;
    turns[key] = { actions };
    postToAdvisor(ctx, thread, "お願い");
    await engine.step();
    return agent.results[key] ?? [];
  };
  const propose = async (...operations: unknown[]) => {
    const [r] = await ask({ tool: "propose_operations", input: { title: "権限", summary: "x", operations } });
    const p = threadDetail(db, thread)?.proposals.at(-1);
    return { text: r ?? "", p: r?.startsWith("OK") ? p : undefined };
  };
  const run = (p: { id: string; version: number } | undefined, o?: { confirmed?: boolean }, device?: string) => {
    if (!p) throw new Error("案がありません");
    return executeProposal(device ? { ...ctx, device } : ctx, p.id, p.version, o);
  };
  const employee = (handle: string) => {
    const e = queries.org(db).employees.find((x) => x.handle === handle);
    const d = e && queries.employeeDetail(db, e.id);
    if (!d) throw new Error("社員がいません");
    return d;
  };
  const rulesOf = (scope: "employee" | "project" | "company", id: string) => permissionRules(db, { scope, id });
  return { db, ctx, ask, propose, run, employee, rulesOf, projectId };
}

describe("相談役から権限を変える案", () => {
  it("プロジェクトの許可ルールは、頼まれたものだけを変え、変更前と変更後・変えないものを示す。広げる案はPCでだけ実行する", async () => {
    const t = setup();
    savePermissionRules(
      t.ctx,
      { scope: "project", id: t.projectId },
      { rules: [{ pattern: CF, action: "ask", outside: true }], version: t.rulesOf("project", t.projectId).version },
      { desktop: true },
    );
    const { p, text } = await t.propose({
      kind: "edit_rules",
      project: "タスク管理",
      commands: [{ command: PUSH, action: "allow", outside: true }],
    });
    expect(text).toContain("CEOがPCで確認して実行します");
    expect(text).toContain("husky");
    expect(p?.pcOnly).toBe(true);
    const op = p?.ops[0] as Extract<RightsOp, { kind: "edit_rules" }>;
    expect(op).toMatchObject({
      name: "タスク管理",
      changes: [{ label: PUSH, before: "なし", after: "許可・サンドボックスの外で動かす", code: true }],
      keeps: [`${CF}（確認）`],
      widens: true,
    });
    expect(notesOf(p)).toMatch(/取り消せないことがある操作.*プロジェクトの社員全員に効きます/);
    // まだ変わっていない。スマホからは実行できない
    expect(t.rulesOf("project", t.projectId).rules).toHaveLength(1);
    expect(() => t.run(p, {}, "スマホ（iPhone）")).toThrow(/権限を広げる案の実行はPCで行います/);
    const done = t.run(p);
    expect(done.results).toEqual([
      { kind: "edit_rules", label: "プロジェクト「タスク管理」の許可ルールを変更", id: t.projectId },
    ]);
    expect(t.rulesOf("project", t.projectId).rules).toEqual([
      { pattern: CF, action: "ask", outside: true },
      { pattern: PUSH, action: "allow", outside: true },
    ]);
    expect(searchHistory(t.db, { q: "許可ルールを変更", limit: 5 }).items.length).toBeGreaterThan(0);

    // 狭める案は、スマホからも実行できる
    const less = await t.propose({
      kind: "edit_rules",
      project: "タスク管理",
      commands: [
        { command: PUSH, action: "deny" },
        { command: CF, action: "deny" },
      ],
    });
    expect(less.p?.pcOnly).toBe(false);
    t.run(less.p, {}, "スマホ（iPhone）");
    expect(t.rulesOf("project", t.projectId).rules.map((r) => r.action)).toEqual(["deny", "deny"]);
  });

  it("社員の許可ルール：外で動かす指定は断る。強いルールが残ることを添える。案のあとで変わっていれば実行しない", async () => {
    const t = setup();
    const outside = await t.propose({
      kind: "edit_rules",
      handle: "aoi",
      commands: [{ command: PUSH, action: "allow", outside: true }],
    });
    expect(outside.text).toMatch(/社員ごとには決められません。project を書いて/);
    savePermissionRules(
      t.ctx,
      { scope: "company", id: "" },
      {
        rules: [{ pattern: "git *", action: "ask", outside: false }],
        version: t.rulesOf("company", "").version,
      },
      { desktop: true },
    );
    const { p } = await t.propose({
      kind: "edit_rules",
      handle: "@aoi",
      commands: [{ command: "git log *", action: "allow" }],
    });
    expect(notesOf(p)).toMatch(/会社全体のルール「git \*」（確認）のほうが強いため、毎回の確認が残ります/);
    const id = t.employee("aoi").id;
    savePermissionRules(
      t.ctx,
      { scope: "employee", id },
      { rules: [{ pattern: "rm *", action: "deny", outside: false }], version: t.rulesOf("employee", id).version },
      { desktop: true },
    );
    expect(() => t.run(p)).toThrow(/許可ルールが変更されたため、実行できません/);
    expect(t.rulesOf("employee", id).rules.map((r) => r.pattern)).toEqual(["rm *"]);
    // CEOと相談役の許可ルールは決められない
    expect(
      (await t.propose({ kind: "edit_rules", handle: "ceo", commands: [{ command: "ls", action: "allow" }] })).text,
    ).toMatch(/部長とメンバーだけ/);
  });

  it("MCP は、会社全体で許可していなければ、許可と付与の2つの操作にする。ほかの社員と、ほかの MCP は変わらない", async () => {
    const t = setup();
    const add = { kind: "edit_employee", handle: "aoi", tools_add: ["mcp:playwright"] };
    expect((await t.propose(add)).text).toMatch(/会社全体でまだ許可していません.*allow_mcp/);
    const { p } = await t.propose({ kind: "allow_mcp", mcp: "Playwright" }, add, {
      kind: "edit_rules",
      handle: "aoi",
      mcp: [{ server: "Playwright", tool: "browser_click", action: "allow" }],
    });
    expect(p?.ops.map((o) => "changes" in o && o.changes)).toEqual([
      [{ label: "設定 › ツール", before: "許可しない", after: "許可" }],
      [{ label: "MCP", before: "なし", after: "Playwright", authority: true }],
      [{ label: "MCP「Playwright」の browser_click", before: "なし", after: "許可" }],
    ]);
    const before = t.employee("aoi").capabilities;
    t.run(p);
    expect(JSON.parse(settingsOf(t.db).values["access.claudeTools"] as string)).toEqual(["mcp:Playwright"]);
    expect(t.employee("aoi").capabilities).toEqual([...before, "mcp:Playwright"]);
    expect(t.employee("ren").capabilities).not.toContain("mcp:Playwright");
    expect((await t.propose({ kind: "allow_mcp", mcp: "Playwright" })).text).toMatch(/すでに許可しています/);

    // 権限を書き直しても、MCP は残る
    const caps = await t.propose({ kind: "edit_employee", handle: "aoi", capabilities: ["web"] });
    expect(caps.p?.pcOnly).toBe(false);
    t.run(caps.p);
    expect(t.employee("aoi").capabilities).toEqual(["web", "mcp:Playwright"]);
    const off = await t.propose({ kind: "edit_employee", handle: "aoi", tools_remove: ["mcp:Playwright"] });
    expect(off.p?.pcOnly).toBe(false);
    t.run(off.p);
    expect(t.employee("aoi").capabilities).toEqual(["web"]);
  });

  it("スキルとプラグインは外す・戻す。役割の変更は、その役割の社員に効く", async () => {
    const t = setup();
    setCompanyTools(t.ctx, { allowed: ["mcp:Linear"], version: settingsOf(t.db).version });
    const off = await t.propose({
      kind: "edit_employee",
      handle: "aoi",
      tools_remove: ["skill:xlsx", "plugin:design"],
    });
    expect(off.p?.ops[0]).toMatchObject({
      changes: [
        { label: "スキル「xlsx」", before: "許可", after: "許可しない" },
        { label: "プラグイン「design@market」", before: "許可", after: "許可しない" },
      ],
      widens: false,
    });
    t.run(off.p);
    expect(t.employee("aoi").toolsOff).toEqual(["plugin:design@market", "skill:xlsx"]);
    const back = await t.propose({ kind: "edit_employee", handle: "aoi", tools_add: ["skill:xlsx"] });
    expect(back.p?.pcOnly).toBe(true);
    t.run(back.p);
    expect(t.employee("aoi").toolsOff).toEqual(["plugin:design@market"]);

    const role = queries.roles(t.db).find((r) => r.id === t.employee("aoi").roleId);
    const r = await t.propose({
      kind: "edit_role",
      role: role?.name,
      tools_add: ["mcp:Linear"],
      tools_remove: ["skill:xlsx"],
    });
    expect(notesOf(r.p)).toMatch(/この役割の社員1人に効きます/);
    t.run(r.p);
    expect(queries.roles(t.db).find((x) => x.id === role?.id)).toMatchObject({
      tools: ["mcp:Linear"],
      toolsOff: ["skill:xlsx"],
    });
    // 役割から付いた MCP を、社員1人だけ外す。役割で外したスキルは、社員では戻せない
    const one = await t.propose({ kind: "edit_employee", handle: "aoi", tools_remove: ["mcp:Linear"] });
    expect(one.p?.ops[0]).toMatchObject({ changes: [{ label: "MCP", before: "Linear", after: "なし" }] });
    t.run(one.p);
    expect(t.employee("aoi").effective.map((c) => c.capability)).not.toContain("mcp:Linear");
    expect((await t.propose({ kind: "edit_employee", handle: "aoi", tools_add: ["skill:xlsx"] })).text).toMatch(
      /この社員の役割で外しています/,
    );
    expect((await t.propose({ kind: "edit_role", role: "CEO補佐", tools_add: ["mcp:Linear"] })).text).toMatch(
      /編集できません/,
    );
    expect((await t.propose({ kind: "edit_employee", handle: "aoi", tools_add: ["mcp:なし"] })).text).toMatch(
      /見つかりません.*いまあるもの：Linear、Playwright/,
    );
  });

  it("プロジェクトの権限モード・サンドボックス・標準で試すを変える。サンドボックスなしは、確かめてから実行する", async () => {
    const t = setup();
    const of = () => queries.project(t.db, t.projectId);
    // 依頼中でも変えられる
    t.db.prepare("UPDATE projects SET status = 'requested' WHERE id = ?").run(t.projectId);
    const { p } = await t.propose({
      kind: "edit_project_settings",
      project: "タスク管理",
      permission_mode: "ask",
      sandbox: "none",
      trials_add: ["browser"],
    });
    expect(p?.ops[0]).toMatchObject({
      changes: [
        { label: "権限モード", before: "会社全体の既定（Auto）", after: "Manual" },
        { label: "サンドボックス", before: "会社全体の既定（標準）", after: "サンドボックスなし" },
        { label: "標準で試す", before: "すべて AIDC の道具", after: "ブラウザでの確認" },
      ],
      widens: true,
    });
    expect(() => t.run(p)).toThrow(/守られなくなるものを確認してください/);
    t.run(p, { confirmed: true });
    expect(of()).toMatchObject({ permissionMode: "ask", fence: "none", standardTrials: ["browser"] });
    // 狭めるだけの案は、広げない
    const less = await t.propose({ kind: "edit_project_settings", project: "タスク管理", sandbox: "standard" });
    expect(less.p?.pcOnly).toBe(false);
    // 案のあとで CEO が変えていれば、実行しない
    t.db.prepare("UPDATE projects SET fence = 'wide' WHERE id = ?").run(t.projectId);
    expect(() => t.run(less.p)).toThrow(/設定が変更されたため、実行できません/);
    expect(of()?.fence).toBe("wide");
    expect((await t.propose({ kind: "edit_project_settings", project: "タスク管理", sandbox: "wide" })).text).toMatch(
      /いまと違う値がありません/,
    );
  });

  it("いまの設定を読める（会社全体・社員・役割・プロジェクト）", async () => {
    const t = setup();
    const role = t.employee("aoi").roleName;
    const [company, aoi, project, r, bad] = await t.ask(
      { tool: "get_permissions", input: {} },
      { tool: "get_permissions", input: { handle: "@aoi" } },
      { tool: "get_permissions", input: { project: "タスク管理" } },
      { tool: "get_permissions", input: { role } },
      { tool: "get_permissions", input: { handle: "aoi", project: "タスク管理" } },
    );
    expect(company).toMatch(/mcp:Linear（許可しない）.*mcp:Playwright（許可しない）/);
    expect(company).toContain("skill:xlsx（許可）");
    expect(aoi).toMatch(/この社員の許可ルール：なし/);
    expect(aoi).toContain("git push *");
    expect(project).toContain("権限モード：会社全体の既定（Auto）");
    expect(r).toContain("付けている MCP：なし");
    expect(bad).toMatch(/どれか1つだけ/);
  });
});

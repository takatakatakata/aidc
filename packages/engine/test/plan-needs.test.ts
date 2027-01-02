import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NeedAnswer } from "@aidc/shared";
import { openStore } from "@aidc/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createProject,
  decide,
  Engine,
  permissionRules,
  queries,
  requestProject,
  savePermissionRules,
  searchHistory,
  setCompanyTools,
  settingsOf,
  updateSettings,
} from "../src/index.ts";
import { applicationsIn } from "../src/library.ts";
import { capabilitiesOf } from "../src/permissions.ts";
import { startRound } from "../src/schedule.ts";
import { type Action, type Turn, TurnConnector } from "./turns.ts";

// 計画のときの権限の確認（要件 Q138、M28 段階D）

const PUSH = "git push *";
// この Mac に実際に入っているスキルではなく、試験用のフォルダを読む
beforeEach(() => {
  const home = mkdtempSync(join(tmpdir(), "aidc-needs-home-"));
  mkdirSync(join(home, ".claude", "skills", "xlsx"), { recursive: true });
  writeFileSync(join(home, ".claude", "skills", "xlsx", "SKILL.md"), "---\nname: xlsx\ndescription: 表\n---\n本文\n");
  vi.stubEnv("AIDC_CLAUDE_HOME", home);
});
afterEach(() => void vi.unstubAllEnvs());
type Need = Record<string, unknown>;

function setup() {
  const store = openStore(":memory:");
  const turns: Record<string, Turn> = {};
  const agent = new TurnConnector(turns);
  const engine = new Engine({
    seed: "sample",
    store,
    agent,
    dataDir: mkdtempSync(join(tmpdir(), "aidc-needs-")),
    replayScenario: "t",
    manual: true,
    retryDelayMs: 0,
  });
  const { db } = store;
  const ctx = engine.ctx;
  for (const [kind, name] of [
    ["mcp", "Playwright"],
    ["mcp", "Linear"],
    ["skill", "xlsx"],
  ] as const)
    db.prepare("INSERT INTO claude_tools (kind, name, present, last_seen) VALUES (?, ?, 1, '')").run(kind, name);
  const dept = queries.org(db).departments[0];
  if (!dept) throw new Error("部署がありません");
  const people = queries.org(db).employees.filter((e) => e.departmentId === dept.id && e.position === "member");
  const [a, b] = people;
  const boss = queries.org(db).employees.find((e) => e.id === dept.managerId);
  if (!a || !b || !boss) throw new Error("社員がいません");
  db.prepare("UPDATE employees SET capabilities = '[\"command\"]' WHERE position = 'member'").run();
  const pid = createProject(ctx, { title: "公開", body: "作る", goal: "動く", completionApproval: false });
  const step = (assignee: string, needs?: Need[]) => ({
    title: "作る",
    detail: "作る",
    assignee: `@${assignee}`,
    deliverable: "r.md",
    check_method: "見る",
    ...(needs && { needs }),
  });
  let n = 0;
  /** 部長に道具を呼ばせ、返ってきた文を得る */
  const boss1 = async (...actions: Action[]) => {
    const key = `${boss.handle}-${String(++n).padStart(2, "0")}`;
    turns[`t/${key}`] = { actions };
    turns[key] = { actions };
    if (n === 1) requestProject(ctx, pid, dept.id, 1);
    await engine.step();
    return agent.results[`t/${key}`] ?? agent.results[key] ?? [];
  };
  const submit = (...steps: unknown[]) => boss1({ tool: "submit_plan", input: { summary: "作ります。", steps } });
  const run = () => {
    const r = queries.project(db, pid)?.run;
    if (!r) throw new Error("回がありません");
    return r;
  };
  const shortages = () => (run().proposedPlan ?? run().plan)?.shortages ?? [];
  const approve = (needs?: Record<string, NeedAnswer>, device?: string) => {
    const q = queries.requests(db).find((r) => r.kind === "plan_review" && r.status === "open");
    if (!q) throw new Error("計画書の確認がありません");
    return decide(device ? { ...ctx, device } : ctx, q.id, {
      decision: "approve",
      version: q.version,
      ...(needs && { needs }),
    });
  };
  const can = (id: string, runId: string | null = run().id) => capabilitiesOf(db, { employeeId: id, runId });
  const rules = (scope: "company" | "project" | "employee", id: string) => permissionRules(db, { scope, id });
  const setRules = (scope: "company" | "project" | "employee", id: string, list: unknown[]) =>
    savePermissionRules(ctx, { scope, id }, { rules: list, version: rules(scope, id).version }, { desktop: true });
  return { db, ctx, a, b, pid, dept, step, submit, boss1, run, shortages, approve, can, rules, setRules, agent };
}

describe("計画のときの権限の確認", () => {
  it("担当が持っていないものだけを並べ、承認と一緒に、選んだとおりに使えるようにする", async () => {
    const t = setup();
    const [r] = await t.submit(
      t.step(t.a.handle, [
        { capability: "command", why: "組み立てる" },
        { capability: "web", why: "指針を読む", recommend: "always", recommend_why: "どの仕事でも使うため" },
      ]),
      t.step(t.a.handle, [{ capability: "web", why: "料金を調べる" }]),
      t.step(t.b.handle, [{ run: PUSH, why: "確認用のブランチに送る" }]),
      t.step(t.b.handle, []),
    );
    expect(r).toMatch(/^OK/);
    const list = t.shortages();
    expect(list).toMatchObject([
      {
        kind: "capability",
        label: "WebSearch・WebFetch",
        employeeIds: [t.a.id],
        steps: [1, 2],
        why: ["指針を読む", "料金を調べる"],
        options: ["project", "always", "no"],
        recommend: "always",
      },
      {
        kind: "command",
        label: PUSH,
        employeeIds: [t.b.id],
        steps: [3],
        options: ["ask", "allow", "no"],
        pcOnly: ["allow"],
      },
    ]);
    expect(list[1]?.notes.join()).toMatch(/サンドボックスの外.*取り消せない/);
    expect(t.run().plan?.steps.map((s) => s.needs?.map((n) => n.missing))).toEqual([[false, true], [true], [true], []]);

    // 答えのないもの・許可しないものがあれば、何も変えずに断る
    expect(() => t.approve()).toThrow(/足りない権限が変わりました/);
    const [web, push] = list.map((s) => s.key) as [string, string];
    expect(() => t.approve({ [web]: "project", [push]: "no" })).toThrow(/承認できません/);
    expect(t.can(t.a.id)).not.toContain("web");
    expect(t.run().phase).toBe("plan_review");

    t.approve({ [web]: "project", [push]: "ask" });
    expect(t.run().phase).toBe("running");
    expect(t.can(t.a.id)).toContain("web");
    expect(t.can(t.a.id, null)).not.toContain("web");
    expect(t.can(t.b.id)).not.toContain("web");
    expect(t.rules("project", t.pid).rules).toEqual([{ pattern: PUSH, action: "ask", outside: true }]);
    // 決めたあとの計画書には、足りないものを示さない。部長と部屋には、足したものを伝える
    expect(t.shortages()).toEqual([]);
    const said = queries.messages(t.db, t.dept.id).at(-1)?.body;
    expect(said).toContain(
      `あわせて使えるようにした権限：@${t.a.handle} のWebSearch・WebFetch（このプロジェクトの間だけ）`,
    );
    expect(said).toContain("git push *（毎回確認）");
    expect(searchHistory(t.db, { q: "計画書の承認と一緒に" }).items).toHaveLength(1);
  });

  it("「常に」は社員の権限に、「許可」は確認なしのルールになる。「許可」はPCでだけ選べる", async () => {
    const t = setup();
    await t.submit(
      t.step(t.a.handle, [
        { capability: "web", why: "読む" },
        { run: PUSH, why: "送る" },
      ]),
    );
    const [web, push] = t.shortages().map((s) => s.key) as [string, string];
    expect(() => t.approve({ [web]: "always", [push]: "allow" }, "スマホ（iPhone）")).toThrow(/PCで行います/);
    t.approve({ [web]: "always", [push]: "allow" });
    expect(t.can(t.a.id, null)).toContain("web");
    expect(t.rules("project", t.pid).rules).toEqual([{ pattern: PUSH, action: "allow", outside: true }]);
  });

  it("スマホからは、権限と「毎回確認」で答えられる", async () => {
    const t = setup();
    await t.submit(
      t.step(t.a.handle, [
        { capability: "web", why: "読む" },
        { run: PUSH, why: "送る" },
      ]),
    );
    const [web, push] = t.shortages().map((s) => s.key) as [string, string];
    t.approve({ [web]: "project", [push]: "ask" }, "スマホ（iPhone）");
    expect(t.can(t.a.id)).toContain("web");
    expect(t.rules("project", t.pid).rules).toHaveLength(1);
  });

  it("会社全体で許可していない MCP は、そのことを示して聞き、PCで承認すると会社全体の一覧にも入る", async () => {
    const t = setup();
    await t.submit(t.step(t.a.handle, [{ capability: "mcp:playwright", why: "画面を確かめる" }]));
    const [s] = t.shortages();
    expect(s).toMatchObject({ label: "MCP「Playwright」", pcOnly: ["project", "always"] });
    expect(s?.notes.join()).toContain("会社全体でもまだ許可していない");
    expect(() => t.approve({ [s?.key ?? ""]: "project" }, "スマホ（iPhone）")).toThrow(/PCで行います/);
    t.approve({ [s?.key ?? ""]: "project" });
    expect(t.can(t.a.id)).toContain("mcp:Playwright");
    expect(t.can(t.b.id)).not.toContain("mcp:Playwright");
    expect(t.can(t.a.id)).not.toContain("mcp:Linear");
  });

  it("使えないもの・ない名前・広すぎるコマンドは、計画書を受け付けずに部長に返す", async () => {
    const t = setup();
    t.setRules("company", "", [{ pattern: "git push *", action: "deny", outside: false }]);
    updateSettings(t.ctx, { values: { "access.capabilities": "command,browser" }, version: settingsOf(t.db).version });
    const bad: [Need, RegExp][] = [
      [{ run: PUSH, why: "送る" }, /許可ルールで禁止/],
      [{ capability: "web", why: "読む" }, /アプリ全体で止めている/],
      [{ capability: "mcp:Nope", why: "使う" }, /見つかりません.*Playwright/],
      [{ capability: "fly", why: "飛ぶ" }, /権限の名前ではありません/],
      [{ run: "npx *", why: "動かす" }, /広すぎます/],
      [{ run: "bash -c *", why: "動かす" }, /広すぎます/],
      [{ run: "rm -rf *", why: "消す" }, /広すぎます/],
      [{ run: "cd a && gh pr create", why: "送る" }, /1つのコマンド/],
      [{ capability: "ios", why: "見る" }, /権限の名前ではありません/],
      [{ capability: "web" }, /why/],
      [{ capability: "web", run: PUSH, why: "両方" }, /どちらか1つ/],
      [{ run: "gh pr create *", why: "送る", recommend: "always" }, /ask か allow/],
    ];
    const got = await t.boss1(
      ...bad.map(([need]) => ({
        tool: "submit_plan",
        input: { summary: "作ります。", steps: [t.step(t.a.handle, [need])] },
      })),
    );
    bad.forEach(([need, want], i) => {
      expect(got[i], JSON.stringify(need)).toMatch(want);
      expect(got[i]).toContain("ステップ1の needs の1件目");
    });
    expect(t.run().phase).toBe("planning");
  });

  it("Bash のない担当がコマンドを使うなら Bash も聞く。もう決まっているコマンドと、ほかの所の「確認」は二重に聞かない", async () => {
    const t = setup();
    t.db.prepare("UPDATE employees SET capabilities = '[]' WHERE id = ?").run(t.a.id);
    t.setRules("project", t.pid, [{ pattern: "gh *", action: "ask", outside: true }]);
    t.setRules("company", "", [{ pattern: "git *", action: "ask", outside: false }]);
    await t.submit(
      t.step(t.a.handle, [
        { run: "gh pr create *", why: "PR を作る" },
        { run: PUSH, why: "送る", recommend: "allow" },
      ]),
    );
    const list = t.shortages();
    expect(list.map((s) => s.label)).toEqual([PUSH, "Bash"]);
    expect(list[0]?.options).toEqual(["ask", "no"]);
    expect(list[0]?.recommend).toBeUndefined();
    expect(list[0]?.notes.join()).toContain("会社全体の許可ルール「git *」が「確認」");
  });

  it("確認を待つ間に、ほかの画面で足した権限は、もう聞かない", async () => {
    const t = setup();
    await t.submit(t.step(t.a.handle, [{ capability: "mcp:Playwright", why: "確かめる" }]));
    expect(t.shortages()).toHaveLength(1);
    setCompanyTools(t.ctx, { allowed: ["mcp:Playwright"], version: settingsOf(t.db).version });
    expect(t.shortages()[0]).toMatchObject({ pcOnly: [], notes: [] });
    t.db.prepare('UPDATE employees SET capabilities = \'["command","mcp:Playwright"]\' WHERE id = ?').run(t.a.id);
    expect(t.shortages()).toEqual([]);
    t.approve();
    expect(t.run().phase).toBe("running");
  });

  it("社員で外したスキルは「常に」で戻せる。役割で外したスキルは、このプロジェクトの間だけ使わせられる", async () => {
    const t = setup();
    t.db.prepare("UPDATE employees SET tools_off = '[\"skill:xlsx\"]' WHERE id = ?").run(t.a.id);
    t.db
      .prepare(
        "UPDATE roles SET tools_off = '[\"skill:xlsx\"]' WHERE id = (SELECT role_id FROM employees WHERE id = ?)",
      )
      .run(t.b.id);
    const need = [{ capability: "skill:xlsx", why: "表を作る" }];
    await t.submit(t.step(t.a.handle, need), t.step(t.b.handle, need));
    const [mine, role] = t.shortages();
    expect(mine?.options).toEqual(["project", "always", "no"]);
    expect(role?.options).toEqual(["project", "no"]);
    t.approve({ [mine?.key ?? ""]: "always", [role?.key ?? ""]: "project" });
    const has = (id: string, run?: null) => t.can(id, run).some((c) => c === "skill:xlsx" || c === "skill:*");
    expect(has(t.a.id, null)).toBe(true);
    expect(has(t.b.id)).toBe(true);
    expect(has(t.b.id, null)).toBe(false);
  });

  it("要る権限が書かれていない計画書は、これまでどおり承認できる。計画の変更でも確かめる", async () => {
    const t = setup();
    await t.submit(t.step(t.a.handle));
    expect(t.run().plan?.steps[0]?.needs).toBeNull();
    t.approve();
    await t.submit(t.step(t.a.handle, [{ capability: "web", why: "読む" }]));
    expect(t.run().proposedPlan?.shortages).toHaveLength(1);
    t.approve({ [t.shortages()[0]?.key ?? ""]: "project" });
    expect(t.can(t.a.id)).toContain("web");
  });

  it("定期プロジェクトの次の回は、計画で足した権限を引き継ぐ（計画書の確認をしないため）", async () => {
    const t = setup();
    await t.submit(t.step(t.a.handle, [{ capability: "web", why: "読む" }]));
    t.approve({ [t.shortages()[0]?.key ?? ""]: "project" });
    t.db.prepare("UPDATE project_runs SET phase = 'completed' WHERE id = ?").run(t.run().id);
    const next = startRound(t.ctx, t.pid, t.dept.id, null);
    expect(t.can(t.a.id, next)).toContain("web");
    expect(t.can(t.b.id, next)).not.toContain("web");
  });

  it("部長に、許可ルールと、まだ許可していない MCP を伝える", async () => {
    const t = setup();
    t.setRules("company", "", [{ pattern: "gh *", action: "ask", outside: true }]);
    t.setRules("employee", t.a.id, [{ pattern: "npm publish *", action: "deny", outside: false }]);
    await t.submit(t.step(t.a.handle, []));
    const prompt = t.agent.requests[0]?.prompt ?? "";
    expect(prompt).toContain("- 会社全体：`gh *`（毎回CEOに確認・サンドボックスの外で動かす）");
    expect(prompt).toContain(`- @${t.a.handle}：\`npm publish *\`（禁止）`);
    expect(prompt).toMatch(/まだ許可していないものは .*Playwright/);
  });

  it("CEOの準備は、どこで何をするかを示して依頼し、「済ませた」で部長に伝わる", async () => {
    const t = setup();
    const [bad, ok] = await t.boss1(
      {
        tool: "submit_application",
        input: { type: "prepare", service: "GitHub へのログイン", purpose: "ステップ4で使う" },
      },
      {
        tool: "submit_application",
        input: {
          type: "prepare",
          service: "GitHub へのログイン",
          purpose: "ステップ4で使う",
          how: "ターミナルで gh auth login を実行する",
        },
      },
    );
    expect(bad).toContain("how");
    expect(ok).toMatch(/^OK/);
    const q = queries.requests(t.db).find((r) => r.kind === "application");
    expect(q).toMatchObject({ title: "CEOの準備：GitHub へのログイン", application: { type: "prepare" } });
    decide(t.ctx, q?.id ?? "", { decision: "approve", version: q?.version ?? 0 });
    const ev = t.db.prepare("SELECT body FROM manager_events ORDER BY rowid DESC LIMIT 1").get() as { body: string };
    expect(ev.body).toContain("準備「GitHub へのログイン」を済ませました");
    expect(applicationsIn(t.db, t.dept.id)).toEqual([]);
  });
});

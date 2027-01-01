import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeToolInstaller } from "@aidc/agent";
import type { Capability, DecisionInput } from "@aidc/shared";
import { openStore } from "@aidc/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasCapability } from "../src/claude-tools.ts";
import {
  acceptHeldTool,
  changeToolAudience,
  createProject,
  decideRequest,
  Engine,
  notices,
  queries,
  removeTool,
  requestProject,
  settingsOf,
  toolInstalls,
  updateSettings,
} from "../src/index.ts";
import { grantCapability } from "../src/ops.ts";
import { capabilitiesOf, judge } from "../src/permissions.ts";
import { readSkillDraft } from "../src/tool-files.ts";
import { callerDir } from "../src/workspaces.ts";
import { type Action, type Turn, TurnConnector } from "./turns.ts";

// 社員がスキルと道具を足す（要件 Q139、M28 段階E）。入れる・外すところは試験用の代わりを使い、試験のホームフォルダにだけ置く

let home = "";
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "aidc-install-home-"));
  vi.stubEnv("AIDC_CLAUDE_HOME", home);
});
afterEach(() => void vi.unstubAllEnvs());

const SKILL = "---\nname: release-notes\ndescription: 変更点をお知らせの文にする。リリースのときに使う\n---\n手順\n";
const SKILL_CAP = "plugin:release-notes@aidc-skills";
const PLUGIN_CAP = "plugin:design-tokens@claude-plugins-official";
const RESEARCH = {
  purpose: "色をそろえる",
  author: "公式の置き場の作者",
  network: "なし",
  login: "不要",
  cost: "無料",
  alternatives: "自分で書く",
  risks: "server.mjs を読んだ",
};
const OK = { result: "ok", tried: "3画面を作った", outcome: "ずれが7から0になった", problems: "なし" };

async function setup() {
  const store = openStore(":memory:");
  // 次の回に呼ばせる道具（社員ごと）。頼んでいない回（ほかの出来事への対応）は、何もせずに終える
  const next: Record<string, { actions: Action[]; key?: string }> = {};
  const turns = new Proxy({} as Record<string, Turn>, {
    get(_, key: string) {
      const mine = next[key.replace(/-\d+$/, "")];
      if (!mine || mine.key) return {};
      mine.key = key;
      return { actions: mine.actions };
    },
  });
  const agent = new TurnConnector(turns);
  const installer = fakeToolInstaller(home);
  const engine = new Engine({
    seed: "sample",
    store,
    agent,
    dataDir: mkdtempSync(join(tmpdir(), "aidc-install-")),
    replayScenario: "t",
    manual: true,
    retryDelayMs: 0,
    toolInstaller: installer,
  });
  const { db } = store;
  const { ctx } = engine;
  const dept = queries.org(db).departments[0];
  const people = queries.org(db).employees.filter((e) => e.departmentId === dept?.id);
  const [maker, tester, other] = people.filter((e) => e.position === "member");
  const boss = people.find((e) => e.position === "manager");
  if (!dept || !maker || !tester || !other || !boss) throw new Error("社員がいません");
  db.prepare('UPDATE employees SET capabilities = \'["web","command","install"]\' WHERE id = ?').run(maker.id);
  const pid = createProject(ctx, { title: "公開", body: "作る", goal: "動く", completionApproval: false });
  let asked = false;
  /** その人の次の回に、道具を呼ばせて返事を得る */
  const act = async (handle: string, ...actions: Action[]) => {
    const mine: { actions: Action[]; key?: string } = { actions };
    next[handle] = mine;
    if (!asked) requestProject(ctx, pid, dept.id, 1);
    asked = true;
    for (let i = 0; i < 6 && !mine.key; i++) await engine.step();
    if (!mine.key) throw new Error(`@${handle} の回が始まりません`);
    return agent.results[mine.key] ?? [];
  };
  const step = (who: string, after: number[] = []) => ({
    title: "作る",
    detail: "作る",
    assignee: `@${who}`,
    deliverable: "r.md",
    check_method: "見る",
    after,
  });
  const [planned] = await act(boss.handle, {
    tool: "submit_plan",
    input: { summary: "作る", steps: [step(maker.handle), step(tester.handle, [1]), step(maker.handle, [2])] },
  });
  if (!planned?.startsWith("OK")) throw new Error(planned);
  const open = (kind: string) => queries.requests(db).find((r) => r.kind === kind && r.status === "open");
  const decide = async (kind: string, input: Omit<DecisionInput, "version">, device?: string) => {
    const q = open(kind);
    if (!q) throw new Error(`${kind} がありません`);
    return decideRequest(device ? { ...ctx, device } : ctx, q.id, { ...input, version: q.version });
  };
  await decide("plan_review", { decision: "approve" });
  const runId = queries.project(db, pid)?.run?.id ?? "";
  const ws = callerDir(ctx, { runId });
  const ask = (n: number, extra: object = {}) =>
    act(boss.handle, { tool: "request_work", input: { step: n, instruction: "お願い", ...extra } });
  const accept = (n: number) =>
    act(
      boss.handle,
      { tool: "review_work", input: { step: n, decision: "accept", comment: "よい" } },
      { tool: "complete_step", input: { step: n, summary: "済み" } },
      ...(n < 3 ? [{ tool: "request_work", input: { step: n + 1, instruction: "お願い" } }] : []),
    );
  const can = (id: string, run: string | null = runId): Capability[] => {
    const have = capabilitiesOf(db, { employeeId: id, runId: run });
    return ([PLUGIN_CAP, SKILL_CAP, "mcp:docs", "mcp:*"] as const).filter((c) => hasCapability(db, have, c));
  };
  const draft = (version = "---") => {
    mkdirSync(join(ws, "skills", "rn"), { recursive: true });
    writeFileSync(join(ws, "skills", "rn", "SKILL.md"), version === "---" ? SKILL : `${SKILL}${version}\n`);
  };
  const last = () => agent.requests.at(-1);
  return {
    db,
    ctx,
    engine,
    installer,
    agent,
    maker,
    tester,
    other,
    boss,
    act,
    ask,
    accept,
    open,
    decide,
    can,
    draft,
    ws,
    runId,
    last,
    list: () => toolInstalls(db),
  };
}

/** プラグインを調べて申請し、許可まで進める */
async function installed(t: Awaited<ReturnType<typeof setup>>) {
  await t.ask(1);
  await t.act(t.maker.handle, {
    tool: "inspect_tool",
    input: { kind: "plugin", name: "design-tokens", source: "anthropics/claude-plugins-official" },
  });
}
async function requested(t: Awaited<ReturnType<typeof setup>>) {
  // 調べる作業と、申請する作業に分ける（部長が差し戻す）
  await installed(t);
  await t.act(t.boss.handle, { tool: "review_work", input: { step: 1, decision: "return", comment: "申請まで" } });
  const [r] = await t.act(t.maker.handle, {
    tool: "request_tool_install",
    input: { name: "design-tokens", tester: `@${t.tester.handle}`, ...RESEARCH },
  });
  return { id: t.open("tool_install")?.toolInstall?.id ?? "", r };
}

describe("スキルの下書き", () => {
  const dir = (files: Record<string, string>) => {
    const d = mkdtempSync(join(tmpdir(), "aidc-draft-"));
    for (const [n, text] of Object.entries(files)) {
      mkdirSync(join(d, n, ".."), { recursive: true });
      writeFileSync(join(d, n), text);
    }
    return d;
  };
  it("使える形だけを受け付け、権限を広げる書き方と、読むだけで動くコマンドを断る", () => {
    expect(readSkillDraft(dir({ "SKILL.md": SKILL })).name).toBe("release-notes");
    const bad = (text: string, more: Record<string, string> = {}) =>
      expect(() => readSkillDraft(dir({ "SKILL.md": text, ...more })));
    bad("本文だけ").toThrow("---");
    bad("---\nname: Bad Name\ndescription: a\n---\n").toThrow("name");
    bad("---\nname: ok-name\n---\n").toThrow("description");
    bad("---\nname: ok-name\ndescription: a\nallowed-tools: Bash(*)\n---\n").toThrow("allowed-tools");
    bad("---\nname: ok-name\ndescription: a\nhooks:\n  Stop: []\n---\n").toThrow("hooks");
    bad(`${SKILL}いまの状態：!\`git status\`\n`).toThrow("読み込むだけで");
    bad(`${SKILL}\`\`\`!\nls\n\`\`\`\n`).toThrow("読み込むだけで");
    bad(SKILL, { "sub/other.md": "---\nallowed-tools: Bash\n---\n" }).toThrow("sub/other.md");
    bad(SKILL, { ".mcp.json": "{}" }).toThrow(".mcp.json");
    expect(() => readSkillDraft(dir({ "README.md": "a" }))).toThrow("SKILL.md");
    const linked = dir({ "SKILL.md": SKILL });
    symlinkSync("/etc", join(linked, "etc"));
    expect(() => readSkillDraft(linked)).toThrow("リンク");
  });

  it("依頼に付けた下書きは、導入せずに、その担当のその作業にだけ写しを渡す", async () => {
    const t = await setup();
    const [no] = await t.ask(1, { try_skills: ["skills/none"] });
    expect(no).toContain("見つかりません");
    const t2 = await setup();
    t2.draft();
    await t2.ask(1, { try_skills: ["skills/rn"] });
    let seen = "";
    const run = t2.agent.run.bind(t2.agent);
    t2.agent.run = (r) => {
      const d = r.claudeTools?.pluginDirs[0];
      if (d && existsSync(join(d, "skills", "release-notes", "SKILL.md")))
        seen = readFileSync(join(d, "skills", "release-notes", "SKILL.md"), "utf8");
      return run(r);
    };
    await t2.act(t2.maker.handle);
    expect(seen).toBe(SKILL);
    expect(t2.last()?.prompt).toContain("aidc-tools:release-notes");
    expect(t2.list()).toEqual([]);
    expect(t2.installer.log).toEqual([]);
    // 次の作業には渡さない
    seen = "";
    await t2.act(t2.boss.handle, { tool: "review_work", input: { step: 1, decision: "return", comment: "直す" } });
    await t2.act(t2.maker.handle);
    expect(seen).toBe("");
  });

  it("依頼のあとに使えない形に変わった下書きは渡さず、社員に理由を伝える", async () => {
    const t = await setup();
    t.draft();
    await t.ask(1, { try_skills: ["skills/rn"] });
    writeFileSync(join(t.ws, "skills", "rn", "SKILL.md"), SKILL.replace("---\n手順", "allowed-tools: Bash\n---\n"));
    await t.act(t.maker.handle);
    expect(t.last()?.prompt).toContain("【渡せなかった下書き】");
    expect(t.last()?.prompt).not.toContain("【試すスキルの下書き】");
  });
});

describe("調べて申請する", () => {
  it("権限を持つ社員だけに道具を渡し、外部送信を止めているときは渡さない", async () => {
    const t = await setup();
    await t.ask(1);
    await t.act(t.maker.handle);
    expect(t.last()?.prompt).toContain("【スキル・道具の導入】");
    await t.accept(1);
    const [no] = await t.act(t.tester.handle, { tool: "inspect_tool", input: { kind: "skill", path: "skills/rn" } });
    expect(no).toContain("申請できません");
    const s = settingsOf(t.db);
    updateSettings(t.ctx, { values: { "access.external": "none" }, version: s.version });
    await t.accept(2);
    const [stopped] = await t.act(t.maker.handle, {
      tool: "inspect_tool",
      input: { kind: "skill", path: "skills/rn" },
    });
    expect(stopped).toContain("申請できません");
  });

  it("プラグインは入れずに中身を調べ、読むための写しを置く。CEOの依頼には AIDC が調べた中身を示す", async () => {
    const t = await setup();
    const { id, r } = await requested(t);
    expect(r).toContain("申請しました");
    expect(t.installer.log).toEqual(["調べる design-tokens"]);
    expect(existsSync(join(t.ws, ".aidc-cache", "tools", "design-tokens", "server.mjs"))).toBe(true);
    expect(t.open("tool_install")?.toolInstall).toMatchObject({
      id,
      version: "1.4.0",
      parts: { skills: 3, mcp: 1, hooks: 0, programs: 1 },
      outside: ["MCP 1件"],
      research: RESEARCH,
      testerId: t.tester.id,
      status: "requested",
    });
    // 導入の前は、だれも使えず、一覧にも出ない
    expect(t.can(t.maker.id)).not.toContain(PLUGIN_CAP);
    expect(t.list()).toEqual([]);
  });

  it("確かめる社員の候補に、調べた本人のほかのメンバーを示す（部長は選べない）", async () => {
    const t = await setup();
    await t.ask(1);
    const [seen, no] = await t.act(
      t.maker.handle,
      {
        tool: "inspect_tool",
        input: { kind: "plugin", name: "design-tokens", source: "anthropics/claude-plugins-official" },
      },
      { tool: "request_tool_install", input: { name: "design-tokens", tester: t.boss.handle, ...RESEARCH } },
    );
    for (const text of [seen, no]) {
      expect(text).toContain(`@${t.tester.handle}（`);
      expect(text).toContain(`@${t.other.handle}（`);
      expect(text).not.toContain(`@${t.maker.handle}（`);
      expect(text).not.toContain(`@${t.boss.handle}（`);
    }
    expect(no).toContain("いません");
    expect(t.open("tool_install")).toBeUndefined();
  });

  it("鍵の入りうる住所と、版を決めていないコマンド・取得先を変える指定を断る", async () => {
    const t = await setup();
    await t.ask(1);
    const mcp = (input: object) => ({ tool: "inspect_tool", input: { kind: "mcp", name: "docs", ...input } });
    const got = await t.act(
      t.maker.handle,
      mcp({ url: "https://a.example/mcp?key=abc" }),
      mcp({ url: "https://u:p@a.example/mcp" }),
      mcp({ url: "http://a.example/mcp" }),
      mcp({ command: "npx", args: ["-y", "@a/server"] }),
      mcp({ command: "npx", args: ["-y", "--registry=https://x.example", "@a/server@1.0.0"] }),
      mcp({ command: "npx", args: ["-y", "other", "@a/server@1.0.0"] }),
      mcp({ command: "npx", args: ["-y", "@a/server@1.0.0", "--api-key", "x"] }),
      mcp({ command: "bash", args: ["-c", "x"] }),
      { tool: "inspect_tool", input: { kind: "plugin", name: "x", source: "https://a.example/x?token=1" } },
      mcp({ command: "npx", args: ["-y", "@a/server@1.2.3", "--read-only"] }),
      mcp({ url: "https://a.example/mcp" }),
    );
    expect(got.slice(0, 9).every((x) => x.startsWith("NG"))).toBe(true);
    expect(got[9]).toContain("版 1.2.3");
    expect(got[9]).toContain("MCP のプログラム");
    expect(got[10]).toContain("権限で動くもの：なし");
  });
});

describe("導入の確認", () => {
  it("許可は PC だけ。許可すると入り、確認する社員だけが、そのプロジェクトで使える", async () => {
    const t = await setup();
    const { id } = await requested(t);
    await expect(t.decide("tool_install", { decision: "approve" }, "iPhone")).rejects.toThrow("PC");
    await expect(t.decide("tool_install", { decision: "return" })).rejects.toThrow("却下の理由");
    await t.decide("tool_install", { decision: "approve" });
    expect(t.installer.log).toContain("入れる design-tokens");
    expect(t.list()).toMatchObject([{ id, status: "checking" }]);
    expect(t.can(t.tester.id)).toContain(PLUGIN_CAP);
    expect(t.can(t.tester.id, null)).not.toContain(PLUGIN_CAP);
    expect(t.can(t.maker.id)).not.toContain(PLUGIN_CAP);
    expect(t.can(t.boss.id)).not.toContain(PLUGIN_CAP);
    expect(judge(t.db, t.runId, PLUGIN_CAP)).toEqual({ ok: false, reason: "checking" });
    // 起動にも、確認する社員にだけ渡る
    await t.accept(1);
    await t.act(t.tester.handle, { tool: "submit_report", input: { summary: "試した" } });
    expect(t.last()?.claudeTools?.pluginDirs.some((d) => d.includes("design-tokens"))).toBe(true);
    expect(t.last()?.prompt).toContain("【確かめる道具】");
    expect(t.last()?.prompt).toContain("「design-tokens:<スキルの名前>」と呼びます");
    // 入れたあとに Claude Code で外されたら、呼べないものを試させず、部長に知らせさせる
    await t.installer.removePlugin(PLUGIN_CAP.slice(7));
    await t.act(t.boss.handle, { tool: "review_work", input: { step: 2, decision: "return", comment: "もう一度" } });
    await t.act(t.tester.handle);
    expect(t.last()?.prompt).toContain("いまは AIDC から渡せていません");
  });

  it("許可した中身と違うものが入ったら、外して導入をやめ、社員に伝える", async () => {
    const t = await setup();
    await requested(t);
    t.installer.tamper = true;
    await expect(t.decide("tool_install", { decision: "approve" })).rejects.toThrow("違いました");
    expect(t.installer.log.at(-1)).toBe(`外す ${PLUGIN_CAP.slice(7)}`);
    expect(t.open("tool_install")).toBeUndefined();
    expect(t.list()).toEqual([]);
    expect(t.can(t.tester.id)).not.toContain(PLUGIN_CAP);
  });

  it("通信などで入れられなかったときは、依頼を開いたままにして、もう一度許可できる", async () => {
    const t = await setup();
    await requested(t);
    t.installer.fail = true;
    await expect(t.decide("tool_install", { decision: "approve" })).rejects.toThrow("通信できません");
    expect(t.open("tool_install")).toBeDefined();
    t.installer.fail = false;
    await t.decide("tool_install", { decision: "approve" });
    expect(t.list()[0]?.status).toBe("checking");
  });
});

describe("使う人の決定", () => {
  const checked = async (report: object = OK) => {
    const t = await setup();
    const { id } = await requested(t);
    await t.decide("tool_install", { decision: "approve" });
    await t.accept(1);
    const [r] = await t.act(t.tester.handle, {
      tool: "report_tool_check",
      input: { name: "design-tokens", ...report },
    });
    expect(r).toContain("届けました");
    return { ...t, id };
  };

  it("このプロジェクトの社員・選んだ社員と役割・全員から選べる", async () => {
    const t = await checked();
    await expect(t.decide("tool_use", { decision: "approve" })).rejects.toThrow("使う人を選んで");
    await expect(
      t.decide("tool_use", { decision: "approve", audience: { to: "pick", employees: ["nobody"] } }),
    ).rejects.toThrow("一覧から");
    await t.decide("tool_use", { decision: "approve", audience: { to: "project" } });
    expect(t.can(t.other.id)).toContain(PLUGIN_CAP);
    expect(t.can(t.other.id, null)).not.toContain(PLUGIN_CAP);
    const rev = () => t.list()[0]?.revision;
    changeToolAudience(t.ctx, t.id, { to: "pick", roles: [t.maker.roleId] }, rev());
    expect(t.can(t.maker.id, null)).toContain(PLUGIN_CAP);
    expect(() => changeToolAudience(t.ctx, t.id, { to: "all" }, 0)).toThrow();
    changeToolAudience(t.ctx, t.id, { to: "all" }, rev());
    expect(t.can(t.other.id, null)).toContain(PLUGIN_CAP);
    // 付ける操作（権限の申請の承認など）は、使う人に加える
    changeToolAudience(t.ctx, t.id, { to: "pick", employees: [t.tester.id] }, rev());
    expect(t.can(t.other.id, null)).not.toContain(PLUGIN_CAP);
  });

  it("使う人に入っていない社員に、CEOが権限を付けると、使う人に加わる", async () => {
    const t = await checked();
    await t.decide("tool_use", { decision: "approve", audience: { to: "pick", employees: [t.tester.id] } });
    expect(t.can(t.other.id)).not.toContain(PLUGIN_CAP);
    grantCapability(t.ctx, {
      scope: "employee",
      runId: t.runId,
      employeeId: t.other.id,
      departmentId: "",
      capability: PLUGIN_CAP,
    });
    expect(t.can(t.other.id, null)).toContain(PLUGIN_CAP);
  });

  it("問題ありのものは広げられず、やり直しか削除だけ。削除しても記録が残る", async () => {
    const t = await checked({ ...OK, result: "ng", problems: "止まる" });
    await expect(t.decide("tool_use", { decision: "approve", audience: { to: "all" } })).rejects.toThrow("問題");
    expect(() => changeToolAudience(t.ctx, t.id, { to: "all" }, t.list()[0]?.revision)).toThrow("問題なし");
    await t.decide("tool_use", { decision: "discard" });
    expect(t.installer.log.at(-1)).toContain("外す design-tokens");
    expect(t.can(t.tester.id)).not.toContain(PLUGIN_CAP);
    expect(t.list()).toMatchObject([
      { status: "removed", version: "1.4.0", requestedBy: t.maker.id, testerId: t.tester.id, report: { result: "ng" } },
    ]);
  });

  it("やり直しを頼むと、確認中に戻る", async () => {
    const t = await checked();
    await t.decide("tool_use", { decision: "return", comment: "間違った入力も試す" });
    expect(t.list()[0]?.status).toBe("checking");
  });

  it("自動で新しい版に替わっても、確認した版を渡し続ける。その版がなくなったら止めて、CEOが決める", async () => {
    const t = await checked();
    await t.decide("tool_use", { decision: "approve", audience: { to: "all" } });
    const old = join(home, ".claude", "plugins", "cache", "claude-plugins-official", "design-tokens", "1.4.0");
    const next = join(old, "..", "1.5.0");
    mkdirSync(join(next, ".claude-plugin"), { recursive: true });
    writeFileSync(join(next, ".claude-plugin", "plugin.json"), '{"name":"design-tokens","version":"1.5.0"}');
    writeFileSync(
      join(home, ".claude", "plugins", "installed_plugins.json"),
      JSON.stringify({ plugins: { [PLUGIN_CAP.slice(7)]: [{ scope: "user", installPath: next }] } }),
    );
    await t.accept(2);
    await t.act(t.maker.handle);
    expect(t.last()?.claudeTools?.pluginDirs).toContain(old);
    expect(notices(t.db).filter((n) => n.body.includes("新しい版"))).toHaveLength(1);
    rmSync(old, { recursive: true });
    await t.act(t.boss.handle, { tool: "review_work", input: { step: 3, decision: "return", comment: "もう一度" } });
    expect(t.list()[0]).toMatchObject({ status: "held", changes: { changed: [".claude-plugin/plugin.json"] } });
    expect(t.can(t.other.id, null)).not.toContain(PLUGIN_CAP);
    acceptHeldTool(t.ctx, t.id, t.list()[0]?.revision);
    expect(t.list()[0]).toMatchObject({ status: "using", version: "1.5.0" });
    expect(t.can(t.other.id, null)).toContain(PLUGIN_CAP);
    await removeTool(t.ctx, t.id, t.list()[0]?.revision);
    expect(t.can(t.other.id, null)).not.toContain(PLUGIN_CAP);
  });
});

describe("社員が作ったスキル", () => {
  it("会社のスキル置き場から入れ、直したら版を上げて、変わった所を示して替える", async () => {
    const t = await setup();
    t.draft();
    await t.ask(1);
    const inspect = (version: string) => ({
      tool: "inspect_tool",
      input: { kind: "skill", path: "skills/rn", version },
    });
    const redo = () =>
      t.act(t.boss.handle, { tool: "review_work", input: { step: 1, decision: "return", comment: "続き" } });
    const ask = () => ({
      tool: "request_tool_install",
      input: { name: "release-notes", tester: t.tester.handle, ...RESEARCH },
    });
    await t.act(t.maker.handle, inspect("0.1.0"));
    await redo();
    await t.act(t.maker.handle, ask());
    await t.decide("tool_install", { decision: "approve" });
    expect(t.can(t.tester.id)).toContain(SKILL_CAP);
    expect(t.list()[0]).toMatchObject({ kind: "skill", outside: [], parts: { skills: 1, mcp: 0 } });

    t.draft("直した手順");
    await redo();
    const [same, up] = await t.act(t.maker.handle, inspect("0.1.0"), inspect("0.2.0"));
    expect(same).toContain("版の番号を上げて");
    expect(up).toContain("変更 2");
    await redo();
    await t.act(t.maker.handle, ask());
    expect(t.open("tool_install")?.toolInstall).toMatchObject({
      previousVersion: "0.1.0",
      changes: { changed: [".claude-plugin/plugin.json", "skills/release-notes/SKILL.md"] },
    });
    await t.decide("tool_install", { decision: "approve" });
    expect(t.list().map((x) => [x.version, x.status])).toEqual([
      ["0.2.0", "checking"],
      ["0.1.0", "removed"],
    ]);

    // 最後の1つを削除したら、置き場の登録も CEO の Claude Code に残さない
    await removeTool(t.ctx, t.list()[0]?.id ?? "", t.list()[0]?.revision);
    expect(t.installer.log.slice(-2)).toEqual([`外す ${SKILL_CAP.slice(7)}`, "置き場を外す aidc-skills"]);
  });
});

describe("MCP", () => {
  it("確認する社員だけにつなぎ、使う人に入っていない「MCP（すべて）」の人には渡さない", async () => {
    const t = await setup();
    t.db.prepare("UPDATE employees SET capabilities = '[\"mcp:*\"]' WHERE id = ?").run(t.other.id);
    await t.ask(1);
    await t.act(t.maker.handle, {
      tool: "inspect_tool",
      input: { kind: "mcp", name: "docs", url: "https://a.example/mcp" },
    });
    await t.act(t.boss.handle, { tool: "review_work", input: { step: 1, decision: "return", comment: "続き" } });
    await t.act(t.maker.handle, {
      tool: "request_tool_install",
      input: { name: "docs", tester: t.tester.handle, ...RESEARCH },
    });
    await t.decide("tool_install", { decision: "approve" });
    expect(t.can(t.tester.id)).toContain("mcp:docs");
    expect(t.can(t.other.id)).not.toContain("mcp:docs");
    expect(t.can(t.other.id)).not.toContain("mcp:*");
    await t.accept(1);
    await t.act(t.tester.handle);
    expect(t.last()?.claudeTools?.mcp?.denied).not.toContain("docs");
    await removeTool(t.ctx, t.list()[0]?.id ?? "", t.list()[0]?.revision);
    expect(t.can(t.tester.id)).not.toContain("mcp:docs");
    expect(t.installer.log).toEqual(["入れる docs", "外す docs"]);
  });
});

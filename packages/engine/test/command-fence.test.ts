import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { buildArgs } from "@aidc/agent";
import { openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
import {
  CREDENTIAL_DIRS,
  fenceOf,
  fenceOfProject,
  fencePlan,
  setProjectFence,
  WIDE_DENY_WRITE,
} from "../src/command-fence.ts";
import { createProject, decide, Engine, queries, requestProject, updateSettings } from "../src/index.ts";
import { macTempDir, ownTmp, ownTmpDir } from "../src/temp.ts";
import { all, one } from "../src/util.ts";
import { TurnConnector } from "./turns.ts";

// サンドボックスの選択（Q124）：「作業フォルダだけ」・サンドボックス「広い」・サンドボックスなしで、コマンドに渡す書ける場所・書けない場所・読めない場所・通信先が変わる。

const home = homedir();

/** データ領域の形を作る（合言葉・保存データ・ほかの回の作業フォルダ・自分の作業フォルダ） */
function dataArea() {
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "aidc-fence-data-")));
  for (const d of ["run", "vault", "backups", "advisor", "workspaces/r1", "workspaces/r2"])
    mkdirSync(join(dataDir, d), { recursive: true });
  writeFileSync(join(dataDir, "aidc.sqlite"), "");
  return { dataDir, cwd: join(dataDir, "workspaces", "r1") };
}

describe("サンドボックスごとの渡し方", () => {
  it("サンドボックス「作業フォルダだけ」：書ける場所も通信先も足さない（通信先は確認で足す）。保存データ・ログイン情報・他のプロジェクトは読ませない", () => {
    const { dataDir, cwd } = dataArea();
    const other = realpathSync(mkdtempSync(join(tmpdir(), "aidc-fence-other-")));
    const p = fencePlan({
      fence: "standard",
      external: "all",
      home,
      dataDir,
      cwd,
      workspace: cwd,
      otherFolders: [other],
    });
    expect(p).toMatchObject({ sandbox: true, allowWrite: [], denyWrite: [], askDomains: true });
    expect(p.network).toBeUndefined();
    expect(p.denyRead).toEqual(expect.arrayContaining([dataDir, other, ...CREDENTIAL_DIRS.map((d) => join(home, d))]));
    expect(p.allowRead).toEqual([cwd]);
  });

  it("サンドボックス「広い」：ホームフォルダなどに書け、すべての通信先に通信できる。保存データは自分の作業フォルダの外を1つずつ止める", () => {
    const { dataDir, cwd } = dataArea();
    const other = realpathSync(mkdtempSync(join(tmpdir(), "aidc-fence-other-")));
    const p = fencePlan({ fence: "wide", external: "all", home, dataDir, cwd, workspace: cwd, otherFolders: [other] });
    expect(p.sandbox).toBe(true);
    expect(p.allowWrite).toContain(home);
    expect(p.network).toEqual({ allowedDomains: ["*"], allowLocalBinding: true });
    expect(p.askDomains).toBe(false);
    // 自分の作業フォルダは止めず、ほかの回の作業フォルダ・合言葉・保存データは止める（書けない場所が優先するため。技術検証 M18 t3 W2）
    expect(p.denyWrite).not.toContain(cwd);
    expect(p.denyWrite).not.toContain(dataDir);
    expect(p.denyWrite).not.toContain(join(dataDir, "workspaces"));
    expect(p.denyWrite).toEqual(
      expect.arrayContaining(
        ["run", "vault", "backups", "advisor", "aidc.sqlite", "workspaces/r2"].map((d) => join(dataDir, d)),
      ),
    );
    expect(p.denyWrite).toEqual(
      expect.arrayContaining([
        other,
        "/Applications/AIDC.app",
        ...[...CREDENTIAL_DIRS, ...WIDE_DENY_WRITE].map((d) => join(home, d)),
      ]),
    );
    expect(p.denyRead).toEqual(expect.arrayContaining([dataDir, other, join(home, ".ssh")]));
  });

  it("サンドボックス「広い」だけ、Mac の一時フォルダに書け、AIDC 自身の一時ファイルのフォルダには書けない（v0.113）", () => {
    const { dataDir, cwd } = dataArea();
    const macTmp = "/private/var/folders/xx/T";
    const ownTmp = "/private/var/folders/xx/T/aidc-own";
    const wide = fencePlan({ fence: "wide", external: "all", home, dataDir, cwd, otherFolders: [], macTmp, ownTmp });
    expect(wide.allowWrite).toContain(macTmp);
    expect(wide.denyWrite).toContain(ownTmp);
    const standard = fencePlan({
      fence: "standard",
      external: "all",
      home,
      dataDir,
      cwd,
      otherFolders: [],
      macTmp,
      ownTmp,
    });
    expect(standard.allowWrite).toEqual([]);
  });

  it("AIDC 自身の一時ファイルは、一時フォルダの中の専用のフォルダに置く", () => {
    const d = ownTmpDir();
    expect(d).toBe(join(realpathSync(tmpdir()), "aidc-own"));
    const t = ownTmp("aidc-test-");
    expect(t.startsWith(`${d}/aidc-test-`)).toBe(true);
    rmSync(t, { recursive: true, force: true });
    expect(macTempDir()).not.toMatch(/\/$/);
  });

  it("サンドボックス「広い」：専用フォルダで動くときはデータ領域ごと止め、作業フォルダを含む他のプロジェクトのフォルダは止めない", () => {
    const { dataDir } = dataArea();
    const parent = realpathSync(mkdtempSync(join(tmpdir(), "aidc-fence-place-")));
    const cwd = join(parent, "app");
    mkdirSync(cwd);
    const p = fencePlan({
      fence: "wide",
      external: "all",
      home,
      dataDir,
      cwd,
      workspace: join(dataDir, "workspaces", "r1"),
      otherFolders: [parent],
    });
    expect(p.denyRead).not.toContain(parent);
    expect(p.denyWrite).not.toContain(parent);
    expect(p.denyWrite).not.toContain(join(dataDir, "workspaces", "r1"));
    expect(p.denyWrite).toContain(join(dataDir, "run"));
  });

  it("外部への送信を「権限のとおり」にしていないとき、サンドボックス「広い」は外へ通信させず、この Mac の中の待ち受けだけ許す", () => {
    const { dataDir, cwd } = dataArea();
    for (const external of ["read", "none"]) {
      const p = fencePlan({ fence: "wide", external, home, dataDir, cwd, otherFolders: [] });
      expect(p.network).toEqual({ allowedDomains: [], allowLocalBinding: true });
      expect(p.askDomains).toBe(true);
      expect(p.allowWrite).toContain(home);
    }
  });

  it("サンドボックスなし：コマンドを sandbox で動かさない", () => {
    const { dataDir, cwd } = dataArea();
    expect(fencePlan({ fence: "none", external: "all", home, dataDir, cwd, otherFolders: [] })).toMatchObject({
      sandbox: false,
      allowWrite: [],
      denyRead: [],
    });
  });

  it("起動の引数：書ける場所を足し、サンドボックス「広い」では許可するドメインの追加を確認に回さない", () => {
    const base = { prompt: "", cwd: "/w", tools: ["Bash"], sandbox: true, permissionPromptTool: "mcp__aidc__p" };
    const wide = buildArgs({ ...base, askUnsandboxed: true, askDomains: false, allowWrite: [home] });
    const settings = JSON.parse(wide[wide.indexOf("--settings") + 1] ?? "{}");
    expect(settings.sandbox.filesystem.allowWrite).toEqual([home]);
    const hook = settings.hooks.PreToolUse[0].hooks[0].command as string;
    expect(hook).toContain("dangerouslyDisableSandbox");
    expect(hook).not.toContain("allowed_domains");
    const std = buildArgs({ ...base, askUnsandboxed: true });
    expect(JSON.parse(std[std.indexOf("--settings") + 1] ?? "{}").hooks.PreToolUse[0].hooks[0].command).toContain(
      "allowed_domains",
    );
    // サンドボックスなし：Bash は渡すが、sandbox もまとめての許可もない（コマンドのたびに権限モードを通る）
    const none = buildArgs({ ...base, sandbox: undefined });
    expect(none[none.indexOf("--tools") + 1]).toBe("Bash");
    expect(none).not.toContain("--allowedTools");
    expect(none.join(" ")).not.toContain('"sandbox"');
  });
});

async function setup() {
  const agent = new TurnConnector({
    "misaki-01": {
      actions: [
        {
          tool: "submit_plan",
          input: {
            summary: "作ります。",
            steps: [{ title: "実装", detail: "作る", assignee: "@ren", deliverable: "a.js", check_method: "動かす" }],
          },
        },
      ],
    },
    "misaki-02": { actions: [{ tool: "request_work", input: { step: 1, instruction: "a.js を作る" } }] },
  });
  const store = openStore(":memory:");
  const engine = new Engine({
    seed: "sample",
    store,
    agent,
    dataDir: mkdtempSync(join(tmpdir(), "aidc-fence-")),
    replayScenario: "t",
    manual: true,
  });
  const db = store.db;
  const ctx = engine.ctx;
  updateSettings(ctx, { values: { "access.capabilities": "web,command,browser,ios" }, version: 0 });
  const dept = queries.org(db).departments[0];
  if (!dept) throw new Error("部署がありません");
  db.prepare("UPDATE employees SET capabilities = ? WHERE department_id = ?").run('["command"]', dept.id);
  const pid = createProject(ctx, { title: "道具", body: "作る", goal: "動く", completionApproval: false });
  const start = async () => {
    requestProject(ctx, pid, dept.id, 1);
    await engine.step();
    const plan = queries.requests(db).find((r) => r.kind === "plan_review" && r.status === "open");
    if (plan) decide(ctx, plan.id, { decision: "approve", version: plan.version });
    await engine.step();
    await engine.step();
    return agent.requests.find((r) => r.replayKey === "t/ren-01");
  };
  const runId = () => one<{ id: string }>(db, "SELECT id FROM project_runs WHERE project_id = ?", pid)?.id ?? "";
  return { db, ctx, pid, start, runId, engine };
}

describe("サンドボックスの選択（会社全体の既定とプロジェクトの上書き）", () => {
  it("既定はサンドボックス「広い」。会社全体でサンドボックス「作業フォルダだけ」にでき、プロジェクトで上書きでき、変更は業務履歴に残る", async () => {
    const t = await setup();
    expect(fenceOfProject(t.db, t.pid)).toBe("wide");
    expect(queries.projects(t.db).find((p) => p.id === t.pid)?.fenceEffective).toBe("wide");
    updateSettings(t.ctx, { values: { "access.fence": "standard" }, version: 1 });
    expect(fenceOfProject(t.db, t.pid)).toBe("standard");
    setProjectFence(t.ctx, t.pid, "none");
    expect(queries.project(t.db, t.pid)).toMatchObject({ fence: "none", fenceEffective: "none" });
    expect(
      all<{ kind: string; summary: string }>(
        t.ctx.db,
        "SELECT kind, summary FROM history WHERE kind = 'project_fence'",
      ),
    ).toEqual([{ kind: "project_fence", summary: "「道具」のサンドボックスをサンドボックスなしにした" }]);
    // 外部への送信を「権限のとおり」にしていないときは、サンドボックスなしを「広い」として動かす
    updateSettings(t.ctx, { values: { "access.external": "read" }, version: 2 });
    expect(fenceOfProject(t.db, t.pid)).toBe("wide");
    setProjectFence(t.ctx, t.pid, "");
    expect(queries.project(t.db, t.pid)?.fence).toBe("");
    expect(() => setProjectFence(t.ctx, t.pid, "open")).toThrow("サンドボックスを選んでください");
  });

  it("スマホからは会社全体のサンドボックスを「作業フォルダだけ」に狭められるが、広げられない", async () => {
    const t = await setup();
    const phone = { ...t.ctx, device: "スマホ" };
    updateSettings(phone, { values: { "access.fence": "standard" }, version: 1 });
    expect(() => updateSettings(phone, { values: { "access.fence": "wide" }, version: 2 })).toThrow("PCで行います");
  });

  it("サンドボックス「広い」の社員には、ホームフォルダへの書き込みとすべての通信先、手元のサーバーを渡し、指示文で伝える", async () => {
    const t = await setup();
    const run = await t.start();
    expect(fenceOf(t.db, t.runId())).toBe("wide");
    expect(run?.sandbox).toBe(true);
    expect(run?.allowWrite).toContain(home);
    expect(run?.network).toEqual({ allowedDomains: ["*"], allowLocalBinding: true });
    expect(run?.askDomains).toBe(false);
    expect(Number(run?.env?.PORT)).toBeGreaterThan(0);
    expect(run?.denyRead).toEqual(expect.arrayContaining([join(home, ".ssh")]));
    expect(run?.prompt).toContain("【サンドボックス：「広い」】");
    expect(run?.prompt).not.toContain("ライブラリの置き場だけです");
  });

  it("サンドボックスなしの社員のコマンドは sandbox の外で動き、まとめて許さない", async () => {
    const t = await setup();
    setProjectFence(t.ctx, t.pid, "none");
    const run = await t.start();
    expect(run?.sandbox).toBeUndefined();
    expect(run?.tools).toContain("Bash");
    expect(run?.allowedTools).not.toContain("Bash");
    expect(run?.network).toBeUndefined();
    expect(run?.denyRead).toBeUndefined();
    expect(run?.prompt).toContain("【サンドボックス：サンドボックスなし】");
  });

  it("サンドボックス「作業フォルダだけ」の社員は、これまでどおり作業フォルダにだけ書け、許可するドメインの追加を確認に回す", async () => {
    const t = await setup();
    setProjectFence(t.ctx, t.pid, "standard");
    const run = await t.start();
    expect(run?.sandbox).toBe(true);
    expect(run?.allowWrite).toBeUndefined();
    expect(run?.network).toBeUndefined();
    expect(run?.askDomains).toBe(true);
    expect(run?.env?.PORT).toBeUndefined();
  });
});

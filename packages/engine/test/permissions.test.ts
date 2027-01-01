import { mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { AgentRunRequest } from "@aidc/agent";
import type { Capability } from "@aidc/shared";
import { migrate, migrations, openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
import { createProject, decide, Engine, hire, queries, requestProject } from "../src/index.ts";
import { capabilityLabel, defaultCapabilities, judge, parseCapability, toolsFor } from "../src/permissions.ts";
import { settingValue } from "../src/setting-values.ts";
import { updateSettings } from "../src/settings.ts";
import { type Turn, TurnConnector } from "./turns.ts";

// 権限と申請（M3③・M12、T2）。実行に渡す道具が社員とプロジェクトの権限どおりになること、
// 申請が部長に届き、要るものは部長が持たせる先の選択肢つきでCEOに依頼し、CEOの選んだ先に持たせることを、台本の接続先で確かめる。

const PLAN = {
  tool: "submit_plan",
  input: {
    summary: "調べてまとめます。",
    steps: [{ title: "調査", detail: "調べる", assignee: "@ren", deliverable: "r.md", check_method: "見る" }],
  },
};
const req = (grant?: string[]) => ({
  tool: "request_work",
  input: { step: 1, instruction: "調べて r.md に", ...(grant && { grant }) },
});
const REPORT = [
  { write: "r.md", content: "# 調査\n一行目\n\n二段落目\n" },
  { tool: "submit_report", input: { summary: "まとめました", files: ["r.md"] } },
];

/** caps：部長とメンバー全員の社員の権限を変える（既定は Web・コマンド・ブラウザでの確認の3つ） */
async function setup(turns: Record<string, Turn>, o: { caps?: string[] } = {}) {
  const store = openStore(":memory:");
  const agent = new TurnConnector(turns);
  const engine = new Engine({
    seed: "sample",
    store,
    agent,
    dataDir: mkdtempSync(join(tmpdir(), "aidc-perm-")),
    replayScenario: "t",
    manual: true,
  });
  const db = store.db;
  const ctx = engine.ctx;
  // ここではサンドボックス「強化」の渡し方を確かめる（サンドボックス「標準」・サンドボックスなしは command-fence.test.ts。Q124）
  db.prepare("INSERT INTO settings (key, value) VALUES ('access.fence', 'standard')").run();
  const first = queries.org(db).departments[0];
  if (!first) throw new Error("部署がありません");
  if (o.caps)
    db.prepare("UPDATE employees SET capabilities = ? WHERE department_id = ?").run(JSON.stringify(o.caps), first.id);
  const dept = queries.org(db).departments[0] ?? first;
  const pid = createProject(ctx, { title: "調査", body: "調べる", goal: "まとまる", completionApproval: false });
  requestProject(ctx, pid, dept.id, 1);
  await engine.step();
  const plan = queries.requests(db).find((r) => r.kind === "plan_review");
  if (plan) decide(ctx, plan.id, { decision: "approve", version: plan.version });
  const open = (kind: string) => queries.requests(db).find((r) => r.kind === kind && r.status === "open");
  const task = () => queries.project(db, pid)?.run?.tasks.at(-1);
  const last = (key: string) => agent.requests.find((r) => r.replayKey === `t/${key}`);
  const empId = (handle: string) => queries.org(db).employees.find((e) => e.handle === handle)?.id ?? "";
  const detail = (handle: string) => queries.employeeDetail(db, empId(handle));
  return { store, agent, engine, db, ctx, dept, pid, open, task, last, empId, detail };
}

describe("権限の持ち方と、実行に渡す道具", () => {
  it("部長もメンバーも1人ずつ持つ。部長もコマンドを使えるが、ファイルを書く道具は持たず、依頼ごとに権限を渡すこともない", async () => {
    const t = await setup({
      "misaki-01": { actions: [PLAN] },
      "misaki-02": { actions: [req(["command"])] },
      "ren-01": { actions: REPORT },
    });
    const m = t.last("misaki-01");
    expect(m?.tools).toEqual(expect.arrayContaining(["Read", "Glob", "Grep", "WebSearch", "WebFetch", "Bash"]));
    expect(m?.tools).not.toContain("Write");
    expect(m?.tools).not.toContain("Edit");
    expect(m?.sandbox).toBe(true);
    expect(m?.prompt).not.toContain("部署の権限");
    expect(m?.prompt).toMatch(
      /あなたが使える道具：作業フォルダの読み取り、WebSearch・WebFetch、Bash、ブラウザでの確認\n/,
    );
    expect(m?.prompt).toContain("【あなたが自分で確かめるとき】");
    // サンドボックス「強化」ではサーバーを立てられないため、2人での確認は案内しない（Q109、v0.139）
    expect(m?.prompt).not.toContain("people: 2");
    expect(m?.prompt).toMatch(/@ren が使える権限：WebSearch・WebFetch、Bash、ブラウザでの確認/);
    await t.engine.step();
    expect(t.agent.results["misaki-02"]?.[0]).toMatch(
      /^OK .*@ren が使える権限：WebSearch・WebFetch、Bash、ブラウザでの確認。権限は社員の権限で決まるため、grant は使いません/,
    );
    await t.engine.step();
    const run = t.last("ren-01");
    expect(run?.tools).toEqual(expect.arrayContaining(["Write", "WebSearch", "WebFetch", "Bash"]));
    expect(run?.sandbox).toBe(true);
    expect(run?.network).toBeUndefined();
    expect(run?.prompt).not.toContain("【ライブラリの取得とローカルサーバー】");
    expect(run?.prompt).toMatch(
      /【使える権限】\n作業フォルダのファイルの読み書き、WebSearch・WebFetch、Bash、ブラウザでの確認/,
    );
    const rec = t.db
      .prepare("SELECT permissions FROM agent_runs WHERE employee_id = (SELECT id FROM employees WHERE handle = 'ren')")
      .get();
    expect(rec).toEqual({ permissions: '["web","command","browser"]' });
  });

  it("社員の権限はその社員だけが持ち、社員の詳細に出どころとともに示す", async () => {
    const t = await setup({ "misaki-01": { actions: [PLAN] } }, { caps: ["web"] });
    t.db.prepare("UPDATE employees SET capabilities = ? WHERE handle = 'ren'").run('["command","web"]');
    expect(t.detail("ren")?.capabilities).toEqual(["command", "web"]);
    expect(t.detail("ren")?.effective).toEqual([
      { capability: "command", from: ["employee"] },
      { capability: "web", from: ["employee"] },
    ]);
    expect(t.detail("aoi")?.effective).toEqual([{ capability: "web", from: ["employee"] }]);
    // 部長も同じ。役職による例外はない
    t.db.prepare("UPDATE employees SET capabilities = ? WHERE handle = 'misaki'").run('["command"]');
    expect(t.detail("misaki")?.effective).toEqual([{ capability: "command", from: ["employee"] }]);
    // 組織の一覧（部署の権限の一覧）にも同じものを示す
    const aoi = queries.org(t.db).employees.find((e) => e.handle === "aoi");
    expect(aoi).toMatchObject({ capabilities: ["web"], effective: [{ capability: "web", from: ["employee"] }] });
  });

  it("部長のコマンドには、いまある成果のファイルを書かせない。ライブラリと一時ファイルの場所は書ける（Q120）", async () => {
    const t = await setup({
      "misaki-01": { actions: [PLAN] },
      "misaki-02": { actions: [req()] },
      "ren-01": {
        actions: [{ write: "package.json", content: "{}" }, { write: "src/app.js", content: "1" }, ...REPORT],
      },
      "misaki-03": { actions: [] },
    });
    await t.engine.step();
    await t.engine.step();
    const cwd = t.last("ren-01")?.cwd ?? "";
    mkdirSync(join(cwd, "node_modules", "x"), { recursive: true });
    expect(t.last("ren-01")?.denyWrite).toBeUndefined();
    await t.engine.step();
    const m = t.last("misaki-03");
    expect(m?.sandbox).toBe(true);
    expect(m?.denyWrite?.map((p) => relative(cwd, p)).sort()).toEqual(["package.json", "r.md", "src"]);
    // コマンドを持たない部長には sandbox を使わない
    t.db.prepare("UPDATE employees SET capabilities = '[]' WHERE handle = 'misaki'").run();
    expect(t.detail("misaki")?.effective).toEqual([]);
  });
});

describe("サンドボックスとローカルサーバー（Q117・Q124）", () => {
  const setCaps = (db: DatabaseSync, caps: string, extra: Record<string, string> = {}) => {
    for (const [k, v] of Object.entries({ "access.capabilities": caps, ...extra }))
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(k, v);
  };

  it("自分で確かめる部長には、サーバーを立てられてブラウザでの確認を持つときだけ、2人での確認を伝える（Q109、v0.139）", async () => {
    const prompt = async (caps: string[]) => {
      const t = await setup({ "misaki-01": { actions: [PLAN] }, "misaki-02": { actions: [req()] } }, { caps });
      setCaps(t.db, "web,command,browser", { "access.fence": "wide" });
      await t.engine.step();
      return t.last("misaki-02")?.prompt;
    };
    expect(await prompt(["command", "browser"])).toContain("people: 2 で2人分の画面");
    expect(await prompt(["command"])).not.toContain("people: 2");
  });

  it("「サーバーを止める」を標準で試すときだけ、Claude Code の TaskStop を、サーバーを立てられる社員に渡す（Q137）", async () => {
    const tools = async (caps: string[], trials: string, fence = "wide") => {
      const t = await setup(
        { "misaki-01": { actions: [PLAN] }, "misaki-02": { actions: [req()] }, "ren-01": { actions: REPORT } },
        { caps },
      );
      setCaps(t.db, "web,command", { "access.fence": fence });
      t.db.prepare("UPDATE projects SET standard_trials = ?").run(trials);
      await t.engine.step();
      await t.engine.step();
      return t.last("ren-01")?.tools ?? [];
    };
    expect(await tools(["command"], "server")).toContain("TaskStop");
    expect(await tools(["command"], "count")).not.toContain("TaskStop");
    expect(await tools([], "server")).not.toContain("TaskStop");
    expect(await tools(["command"], "server", "standard")).not.toContain("TaskStop");
  });

  it("iOS での確認（Q119）は、作り方と確認方法を、ローカルサーバーを立てられる社員（サンドボックス「標準」かサンドボックスなし）にだけ伝える", async () => {
    const turns = () => ({
      "misaki-01": { actions: [PLAN] },
      "misaki-02": { actions: [req()] },
      "ren-01": { actions: REPORT },
    });
    let timeout: number | undefined;
    let manager: AgentRunRequest | undefined;
    const prompt = async (caps: string[], fence = "wide") => {
      const t = await setup(turns(), { caps });
      setCaps(t.db, "web,command,browser,ios", { "access.fence": fence });
      await t.engine.step();
      await t.engine.step();
      timeout = t.agent.toolTimeout;
      manager = t.last("misaki-02");
      return t.last("ren-01");
    };
    const run = await prompt(["command", "ios"]);
    expect(run?.prompt).toContain("iOS での確認");
    expect(run?.prompt).toContain("blank-typescript@sdk-58");
    expect(run?.prompt).toContain("CI=1 npx expo start --localhost --port $PORT");
    expect(run?.allowedTools).toEqual(expect.arrayContaining(["mcp__aidc__check_on_ios", "mcp__aidc__stop_server"]));
    expect(run?.env).toMatchObject({ EXPO_OFFLINE: "1", EXPO_NO_TELEMETRY: "1" });
    // 書かないと Claude Code が60秒で打ち切る。順番待ち（90秒）と確認（180秒）より長くする
    expect(timeout).toBeGreaterThan(270_000);
    expect(run?.env?.__UNSAFE_EXPO_HOME_DIRECTORY).toBe(join(run?.cwd ?? "", ".aidc-cache", "expo"));
    // 部長も同じ権限を持てば、自分で起動して開ける（作り方ではなく、確かめ方を伝える）
    expect(manager?.allowedTools).toEqual(
      expect.arrayContaining(["mcp__aidc__check_on_ios", "mcp__aidc__stop_server"]),
    );
    expect(manager?.prompt).toContain("CI=1 npx expo start --localhost --port $PORT");
    expect(manager?.prompt).not.toContain("create-expo-app");
    expect(manager?.network?.allowLocalBinding).toBe(true);
    expect(Number(manager?.env?.PORT)).toBeGreaterThan(0);
    // Bash が無いとき、サンドボックス「強化」のときは使えない
    const alone = (await prompt(["ios"]))?.prompt ?? "";
    expect(alone).toContain("Bash と合わせて持つときだけ使えます");
    expect(alone).not.toContain("create-expo-app");
    const standard = await prompt(["command", "ios"], "standard");
    expect(standard?.prompt).toContain("サンドボックス（「強化」）ではサーバーを立てられないため、使えません");
    expect(standard?.prompt).not.toContain("create-expo-app");
    expect(manager?.prompt).toContain("プロジェクトのサンドボックスを「標準」にするよう");
    expect((await prompt(["command"]))?.prompt).not.toContain("create-expo-app");
  });

  it("サンドボックス「強化」では、コマンドに通信も待ち受けもさせず、通信先はCEOの確認で足す。道具の一時ファイルの置き場は渡す", async () => {
    const t = await setup(
      { "misaki-01": { actions: [PLAN] }, "misaki-02": { actions: [req()] }, "ren-01": { actions: REPORT } },
      { caps: ["web", "command"] },
    );
    await t.engine.step();
    await t.engine.step();
    const run = t.last("ren-01");
    expect(run?.sandbox).toBe(true);
    expect(run?.network).toBeUndefined();
    expect(run?.env?.PORT).toBeUndefined();
    const cache = join(run?.cwd ?? "", ".aidc-cache");
    expect(run?.env).toMatchObject({ npm_config_cache: join(cache, "npm"), PIP_USE_DEPRECATED: "legacy-certs" });
    expect(run?.prompt).toContain("【サンドボックス：「強化」】");
    expect(run?.prompt).toContain("allowed_domains");
    expect(run?.prompt).not.toContain("ライブラリの取得");
    expect(readFileSync(join(cache, ".gitignore"), "utf8")).toBe("*\n");
    // AIDC の合言葉と保存データは、ファイルの道具にもコマンドにも読ませない
    const dataDir = realpathSync(t.engine.ctx.dataDir);
    expect(run?.denyReadFiles).toEqual(expect.arrayContaining([join(dataDir, "run"), join(dataDir, "aidc.sqlite")]));
    // ログイン情報の置き場（~/.ssh など）も読ませない（Q124）
    expect(run?.denyRead).toEqual(
      expect.arrayContaining([
        dataDir,
        join(homedir(), ".expo"),
        join(homedir(), ".ssh"),
        join(homedir(), "Library/Keychains"),
      ]),
    );
    expect(run?.allowRead).toEqual(expect.arrayContaining([realpathSync(run?.cwd ?? "")]));
    // 部長への状況にもサンドボックスが出る
    expect(t.last("misaki-02")?.prompt).toContain("サンドボックス：「強化」");
    // 外部への送信を止めると、通信を頼まないよう伝える
    setCaps(t.db, "web,command,browser", { "access.external": "none" });
    expect(judge(t.db, "", "command")).toEqual({ ok: true });
  });

  it("サンドボックスと外部への送信で、コマンドの通信と待ち受けが変わる（v0.108）", async () => {
    const t = await setup({ "misaki-01": { actions: [PLAN] } });
    const runId = queries.project(t.db, t.pid)?.run?.id ?? "";
    expect(toolsFor(t.db, ["command"])).toMatchObject({ sandbox: true, ios: false });
    expect(toolsFor(t.db, ["web"]).sandbox).toBe(false);
    // 除いた権限（ライブラリの取得・外部サービスの閲覧）は受け付けない
    expect(judge(t.db, runId, "packages" as Capability)).toMatchObject({ ok: false });
    expect(judge(t.db, runId, "service:地図" as Capability)).toMatchObject({ ok: false });
    expect(() => updateSettings(t.ctx, { values: { "access.capabilities": "web,packages" }, version: 99 })).toThrow();
    expect(settingValue(t.db, "access.capabilities")).not.toContain("packages");
  });
});

describe("権限が足りないとき", () => {
  const flow = (choice: number) =>
    setup(
      {
        "misaki-01": { actions: [PLAN] },
        "misaki-02": { actions: [req()] },
        "ren-01": {
          actions: [{ tool: "request_permission", input: { capability: "web", reason: "最新の例を調べたい" } }],
        },
        "misaki-03": {
          actions: [
            { tool: "decide_permission", input: { step: 1, decision: "approve", comment: "使ってください" } },
            {
              tool: "request_decision",
              input: {
                title: "Web検索の追加",
                situation: "例を調べるのに要る",
                recommendation: "このプロジェクトの間だけ",
                step: 1,
              },
            },
          ],
        },
        "misaki-04": { actions: [] },
        "ren-02": { actions: REPORT },
      },
      { caps: [] },
    ).then(async (t) => {
      await t.engine.step();
      await t.engine.step();
      expect(t.task()).toMatchObject({ status: "queued", state: "確認待ち", stateOwner: "部長" });
      expect(t.task()?.stateReason).toMatch(/申請：WebSearch・WebFetch（部長の確認待ち）/);
      await t.engine.step();
      expect(t.last("misaki-03")?.prompt).toMatch(/要るなら request_decision（step: 1）でCEOに権限の追加を依頼し/);
      const out = t.agent.results["misaki-03"] ?? [];
      expect(out[0]).toMatch(/^NG .*部長は権限を渡せません/);
      expect(out[1]).toMatch(/^OK request_decision: CEOに決裁を依頼しました/);
      const d = t.open("decision");
      if (!d) throw new Error("決裁依頼がありません");
      expect(d.fromId).toBe(t.dept.managerId);
      expect(d.options.map((o) => o.label)).toEqual([
        "このプロジェクトの間だけ持たせる",
        "この社員に常に持たせる",
        "現在の部署の全員に常に持たせる",
        "許可しない",
      ]);
      expect(t.task()).toMatchObject({ state: "確認待ち", stateOwner: "CEO" });
      decide(t.ctx, d.id, { decision: "choose", choice, comment: "公開情報に限って", version: d.version });
      await t.engine.step();
      await t.engine.step();
      return t;
    });

  it("このプロジェクトの間だけ：プロジェクトの権限として持たせ、同じ会話の続きで再開する", async () => {
    const t = await flow(0);
    const again = t.last("ren-02");
    expect(again?.sessionId).toBe(t.last("ren-01")?.newSessionId);
    expect(again?.prompt).toMatch(
      /^【申請の結果】CEOが「WebSearch・WebFetch」をこのプロジェクトの間使えるようにしました/,
    );
    expect(again?.tools).toContain("WebSearch");
    expect(t.task()?.status).toBe("reported");
    expect(t.detail("ren")?.effective).toEqual([{ capability: "web", from: ["project"] }]);
    expect(t.detail("ren")?.capabilities).toEqual([]);
    const perm = t.db.prepare("SELECT status, scope FROM permission_requests").get();
    expect(perm).toEqual({ status: "approved", scope: "run" });
  });

  it("この社員に常に：社員の権限に足す", async () => {
    const t = await flow(1);
    expect(t.last("ren-02")?.prompt).toMatch(/社員の権限として常に使えるようにしました/);
    expect(t.detail("ren")?.capabilities).toEqual(["web"]);
    expect(t.detail("aoi")?.effective).toEqual([]);
  });

  it("現在の部署の全員に常に：承認した時点の部長とメンバーの1人ずつに持たせ、後から入る社員には持たせない", async () => {
    const t = await flow(2);
    expect(t.last("ren-02")?.prompt).toMatch(/現在の部署の全員の社員の権限として常に使えるようにしました/);
    for (const h of ["misaki", "ren", "aoi", "yamato"]) expect(t.detail(h)?.capabilities).toEqual(["web"]);
    const later = hire(t.ctx, {
      departmentId: null,
      name: "後藤 新",
      handle: "arata",
      position: "member",
      roleId: "role_research",
      model: null,
      effort: null,
      skill: "",
      appearance: queries.org(t.db).employees.find((e) => e.handle === "ren")?.appearance ?? null,
      capabilities: [],
    });
    expect(queries.employeeDetail(t.db, later)?.capabilities).toEqual([]);
  });

  it("許可しない：道具は増えず、却下の理由を伝えて再開する", async () => {
    const t = await flow(3);
    const run = t.last("ren-02");
    expect(run?.prompt).toMatch(/CEOが「WebSearch・WebFetch」の利用を却下しました。理由：公開情報に限って/);
    expect(run?.tools).not.toContain("WebSearch");
    expect(t.detail("ren")?.effective).toEqual([]);
  });

  it("部長自身に要る権限も、メンバーと同じ項目から依頼できる。止めている権限は依頼を受け付けない", async () => {
    const t = await setup(
      {
        "misaki-01": { actions: [PLAN] },
        "misaki-02": {
          actions: [
            {
              tool: "request_decision",
              input: { title: "iOS", situation: "s", recommendation: "r", capability: "ios" },
            },
            {
              tool: "request_decision",
              input: { title: "Web", situation: "調べたい", recommendation: "常に", capability: "web" },
            },
          ],
        },
        "misaki-03": { actions: [] },
      },
      { caps: [] },
    );
    await t.engine.step();
    const out = t.agent.results["misaki-02"] ?? [];
    expect(out[0]).toMatch(/^NG .*アプリ全体で止めている操作/);
    expect(out[1]).toMatch(/^OK/);
    const d = t.open("decision");
    if (!d) throw new Error("決裁依頼がありません");
    expect(d.options[1]?.label).toBe("部長に常に持たせる");
    decide(t.ctx, d.id, { decision: "choose", choice: 1, version: d.version });
    expect(t.detail("misaki")?.capabilities).toEqual(["web"]);
    await t.engine.step();
    expect(t.last("misaki-03")?.prompt).toMatch(
      /「WebSearch・WebFetch」が使えるようになりました（社員の権限として常に）/,
    );
    expect(t.last("misaki-03")?.tools).toContain("WebSearch");

    // アプリ全体で止めている権限は、部長が依頼してもCEOに届かない
    const t2 = await setup(
      {
        "misaki-01": { actions: [PLAN] },
        "misaki-02": {
          actions: [
            {
              tool: "request_decision",
              input: { title: "b", situation: "s", recommendation: "r", capability: "browser" },
            },
          ],
        },
      },
      { caps: [] },
    );
    t2.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('access.capabilities', 'web')").run();
    await t2.engine.step();
    expect(t2.agent.results["misaki-02"]?.[0]).toMatch(/^NG .*アプリ全体で止めている操作/);
  });

  it("CEOの判断が要ることは、選択肢と影響を添えて決裁を依頼できる", async () => {
    const t = await setup({
      "misaki-01": { actions: [PLAN] },
      "misaki-02": {
        actions: [
          {
            tool: "request_decision",
            input: { title: "公開先", situation: "公開先を決めたい", recommendation: "社内" },
          },
          {
            tool: "request_decision",
            input: {
              title: "公開先",
              situation: "公開先を決めたい",
              recommendation: "社内が安全",
              options: [
                { label: "社内だけ", impact: "外部に出ない" },
                { label: "外部にも", impact: "反応が得られるが確認が要る" },
              ],
            },
          },
        ],
      },
      "misaki-03": { actions: [] },
    });
    await t.engine.step();
    expect(t.agent.results["misaki-02"]?.[0]).toMatch(/^NG .*options（選択肢を2つ以上）/);
    const d = t.open("decision");
    if (!d) throw new Error("決裁依頼がありません");
    expect(d.body).toMatch(/【部長の推奨】社内が安全/);
    decide(t.ctx, d.id, { decision: "choose", choice: 0, version: d.version });
    await t.engine.step();
    expect(t.last("misaki-03")?.prompt).toMatch(/「社内だけ」を選びました（影響：外部に出ない）/);
  });
});

describe("UltraCode の権限（Q127）", () => {
  const setApp = (db: DatabaseSync, caps: string) =>
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('access.capabilities', ?)").run(caps);

  it("名前と読み取り。アプリ全体の既定は off で、雇用のときに初めから選ぶ権限にも入らない", async () => {
    const t = await setup({ "misaki-01": { actions: [PLAN] } });
    expect(capabilityLabel("ultracode")).toBe("UltraCode");
    expect(parseCapability(" ultracode ")).toBe("ultracode");
    expect(settingValue(t.db, "access.capabilities")).toBe("web,command,browser,install");
    expect(defaultCapabilities(t.db)).not.toContain("ultracode");
    setApp(t.db, "web,command,browser,ultracode");
    expect(defaultCapabilities(t.db)).toEqual(["web", "command", "browser"]);
  });

  it("アプリ全体で有効にしたときだけ workflow を返す。Claude Code の道具の名前はここでは足さない", async () => {
    const t = await setup({ "misaki-01": { actions: [PLAN] } });
    expect(toolsFor(t.db, ["ultracode"])).toEqual({
      tools: [],
      allowed: [],
      sandbox: false,
      browser: false,
      ios: false,
      workflow: false,
    });
    expect(toolsFor(t.db, ["web"]).workflow).toBe(false);
    setApp(t.db, "web,ultracode");
    expect(toolsFor(t.db, ["ultracode"]).workflow).toBe(true);
    expect(toolsFor(t.db, ["web"]).workflow).toBe(false);
    // 外部への送信を止めても使える（サブエージェントの道具は社員の道具の中に収まるため）
    t.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('access.external', 'none')").run();
    expect(toolsFor(t.db, ["web", "ultracode"])).toMatchObject({ tools: [], workflow: true });
  });

  it("社員の権限に付けても、アプリ全体で止めていれば実際に使える権限に入らない", async () => {
    const t = await setup({ "misaki-01": { actions: [PLAN] } }, { caps: ["web", "ultracode"] });
    expect(t.detail("ren")?.capabilities).toEqual(["web", "ultracode"]);
    expect(t.detail("ren")?.effective).toEqual([{ capability: "web", from: ["employee"] }]);
    setApp(t.db, "web,command,browser,ultracode");
    expect(t.detail("ren")?.effective).toEqual([
      { capability: "web", from: ["employee"] },
      { capability: "ultracode", from: ["employee"] },
    ]);
  });

  it("申請（メンバー→部長→CEO）で UltraCode を持たせられる。止めているあいだは依頼を受け付けない", async () => {
    const turns = () => ({
      "misaki-01": { actions: [PLAN] },
      "misaki-02": { actions: [req()] },
      "ren-01": {
        actions: [{ tool: "request_permission", input: { capability: "ultracode", reason: "網羅的に調べたい" } }],
      },
      "misaki-03": {
        actions: [
          {
            tool: "request_decision",
            input: { title: "UltraCode", situation: "網羅的に調べる", recommendation: "この社員に常に", step: 1 },
          },
        ],
      },
      "misaki-04": { actions: [] },
      "ren-02": { actions: REPORT },
    });
    // アプリ全体で止めているとき：申請は部長に届くが、CEOには依頼できない
    const off = await setup(turns(), { caps: [] });
    await off.engine.step();
    await off.engine.step();
    expect(off.task()?.stateReason).toMatch(/申請：UltraCode（部長の確認待ち）/);
    expect(judge(off.db, "", "ultracode")).toEqual({ ok: false, reason: "app" });
    await off.engine.step();
    expect(off.last("misaki-03")?.prompt).toMatch(/「UltraCode」（ultracode）を使う申請/);
    expect(off.agent.results["misaki-03"]?.[0]).toMatch(/^NG .*アプリ全体で止めている操作/);

    // 有効にしているとき：CEOが選んだ先に持たせる
    const t = await setup(turns(), { caps: [] });
    setApp(t.db, "web,command,browser,ultracode");
    expect(judge(t.db, "", "ultracode")).toEqual({ ok: true });
    await t.engine.step();
    await t.engine.step();
    await t.engine.step();
    expect(t.agent.results["misaki-03"]?.[0]).toMatch(/^OK request_decision/);
    const d = t.open("decision");
    if (!d) throw new Error("決裁依頼がありません");
    decide(t.ctx, d.id, { decision: "choose", choice: 1, version: d.version });
    expect(t.detail("ren")?.capabilities).toEqual(["ultracode"]);
    expect(t.detail("ren")?.effective).toEqual([{ capability: "ultracode", from: ["employee"] }]);
    const perm = t.db.prepare("SELECT capability, status, scope FROM permission_requests").get();
    expect(perm).toEqual({ capability: "ultracode", status: "approved", scope: "employee" });
  });
});

describe("分量を数える道具", () => {
  it("作業フォルダのファイルの文字数・行数・段落を返す", async () => {
    const t = await setup({
      "misaki-01": { actions: [PLAN] },
      "misaki-02": { actions: [req()] },
      "ren-01": {
        actions: [
          { write: "r.md", content: "# 見出し\n本文です。\n\n次の段落\n" },
          { tool: "count_text", input: { file: "r.md" } },
          { tool: "count_text", input: { file: "../x.md" } },
        ],
      },
    });
    await t.engine.step();
    await t.engine.step();
    const out = t.agent.results["ren-01"] ?? [];
    expect(out[0]).toBe("OK count_text: r.md：文字数 14（空白・改行を除くと 13）、行数 4（空行を除くと 3）、段落 2");
    expect(out[1]).toMatch(/^NG/);
  });
});

describe("保存データの移行（版20）", () => {
  it("外部への送信の「利用申請で承認したものだけ」は「権限に従う」になり、社員の権限とプロジェクトの権限の置き場ができる", () => {
    const store = openStore(
      ":memory:",
      migrations.filter((m) => m.version <= 19),
    );
    store.db.prepare("INSERT INTO settings (key, value) VALUES ('access.external', 'approved')").run();
    migrate(store.db, migrations);
    expect(store.db.prepare("SELECT value FROM settings WHERE key = 'access.external'").get()).toEqual({
      value: "all",
    });
    expect(store.db.prepare("SELECT count(*) AS n FROM run_grants").get()).toEqual({ n: 0 });
    const cols = store.db.prepare("SELECT name FROM pragma_table_info('employees')").all() as { name: string }[];
    expect(cols.map((c) => c.name)).toContain("capabilities");
  });
});

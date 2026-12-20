import { mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { AgentRunRequest } from "@aidc/agent";
import { migrate, migrations, openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
import { createProject, decide, Engine, hire, queries, requestProject } from "../src/index.ts";
import { judge, toolsFor } from "../src/permissions.ts";
import { settingValue } from "../src/setting-values.ts";
import { updateSettings } from "../src/settings.ts";
import { type Turn, TurnConnector } from "./turns.ts";

// 権限と申請・利用申請（M3③・M12、T2）。実行に渡す道具が社員とプロジェクトの権限どおりになること、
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
  // ここではいまの柵の渡し方を確かめる（広い柵・柵なしは command-fence.test.ts。Q124）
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
      /あなたが使える道具：作業フォルダの読み取り、Web検索・閲覧、コマンド実行（sandbox の中）、ブラウザでの確認\n/,
    );
    expect(m?.prompt).toContain("【あなたが自分で確かめるとき】");
    expect(m?.prompt).toMatch(/@ren が使える権限：Web検索・閲覧、コマンド実行（sandbox の中）、ブラウザでの確認/);
    await t.engine.step();
    expect(t.agent.results["misaki-02"]?.[0]).toMatch(
      /^OK .*@ren が使える権限：Web検索・閲覧、コマンド実行（sandbox の中）、ブラウザでの確認。権限は社員の権限で決まるため、grant は使いません/,
    );
    await t.engine.step();
    const run = t.last("ren-01");
    expect(run?.tools).toEqual(expect.arrayContaining(["Write", "WebSearch", "WebFetch", "Bash"]));
    expect(run?.sandbox).toBe(true);
    expect(run?.network).toBeUndefined();
    expect(run?.prompt).not.toContain("【ライブラリの取得と手元のサーバー】");
    expect(run?.prompt).toMatch(
      /【使える権限】\n作業フォルダのファイルの読み書き、Web検索・閲覧、コマンド実行（sandbox の中）、ブラウザでの確認/,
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

describe("ライブラリの取得（Q117）", () => {
  const setCaps = (db: DatabaseSync, caps: string, extra: Record<string, string> = {}) => {
    for (const [k, v] of Object.entries({ "access.capabilities": caps, ...extra }))
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(k, v);
  };

  it("iOS での確認（Q119）は、作り方と確かめ方を、手元のサーバーを許した社員にだけ伝える", async () => {
    const turns = () => ({
      "misaki-01": { actions: [PLAN] },
      "misaki-02": { actions: [req()] },
      "ren-01": { actions: REPORT },
    });
    let timeout: number | undefined;
    let manager: AgentRunRequest | undefined;
    const prompt = async (caps: string[]) => {
      const t = await setup(turns(), { caps });
      setCaps(t.db, "web,command,browser,packages,ios");
      await t.engine.step();
      await t.engine.step();
      timeout = t.agent.toolTimeout;
      manager = t.last("misaki-02");
      return t.last("ren-01");
    };
    const run = await prompt(["command", "packages", "ios"]);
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
    const alone = (await prompt(["command", "ios"]))?.prompt ?? "";
    expect(alone).toContain("コマンド実行とライブラリの取得と合わせて持つときだけ使えます");
    expect(alone).not.toContain("create-expo-app");
    expect((await prompt(["command", "packages"]))?.prompt).not.toContain("create-expo-app");
  });

  it("コマンド実行と合わせて持つと、選んだ言語の置き場だけを通信先にし、手元のサーバーと道具の一時ファイルの置き場を渡す", async () => {
    const t = await setup(
      { "misaki-01": { actions: [PLAN] }, "misaki-02": { actions: [req()] }, "ren-01": { actions: REPORT } },
      { caps: ["web", "command", "packages"] },
    );
    setCaps(t.db, "web,command,browser,packages");
    await t.engine.step();
    await t.engine.step();
    const run = t.last("ren-01");
    expect(run?.sandbox).toBe(true);
    expect(run?.network).toEqual({
      allowedDomains: [
        "registry.npmjs.org",
        "registry.yarnpkg.com",
        "repo.yarnpkg.com",
        "pypi.org",
        "files.pythonhosted.org",
      ],
      allowLocalBinding: true,
    });
    const cache = join(run?.cwd ?? "", ".aidc-cache");
    expect(run?.env).toMatchObject({ npm_config_cache: join(cache, "npm"), PIP_USE_DEPRECATED: "legacy-certs" });
    expect(Number(run?.env?.PORT)).toBeGreaterThan(0);
    expect(run?.prompt).toMatch(
      /【ライブラリの取得と手元のサーバー】\n- コマンドから通信できるのは、次の言語のライブラリの置き場だけです：JavaScript（npm・yarn・pnpm・bun）、Python（pip・uv・poetry）/,
    );
    expect(run?.prompt).toContain("127.0.0.1");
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
    expect(t.last("misaki-02")?.network).toEqual(run?.network);
    expect(t.detail("ren")?.effective.map((c) => c.capability)).toContain("packages");
  });

  it("言語の選び方・アプリ全体の上限・外部への送信で、通信先が変わる", async () => {
    const t = await setup({ "misaki-01": { actions: [PLAN] } });
    const runId = queries.project(t.db, t.pid)?.run?.id ?? "";
    setCaps(t.db, "web,command,packages", { "access.packages": "go,rust" });
    expect(toolsFor(t.db, runId, ["command", "packages"]).network?.allowedDomains).toEqual([
      "proxy.golang.org",
      "sum.golang.org",
      "crates.io",
      "index.crates.io",
      "static.crates.io",
    ]);
    // コマンド実行がなければ通信先は渡さない
    expect(toolsFor(t.db, runId, ["packages"]).network).toBeUndefined();
    // 「読むだけにする」では使え、「すべて止める」では使わない
    setCaps(t.db, "web,command,packages", { "access.external": "read" });
    expect(toolsFor(t.db, runId, ["command", "packages"]).network).toBeDefined();
    setCaps(t.db, "web,command,packages", { "access.external": "none" });
    expect(toolsFor(t.db, runId, ["command", "packages"]).network).toBeUndefined();
    expect(judge(t.db, runId, "packages")).toEqual({ ok: false, reason: "external" });
    // アプリ全体で外すと使わない
    setCaps(t.db, "web,command", { "access.external": "all" });
    expect(toolsFor(t.db, runId, ["command", "packages"]).network).toBeUndefined();
    expect(judge(t.db, runId, "packages")).toEqual({ ok: false, reason: "app" });
    // 設定の値：初めは JavaScript と Python。知らない言語は断る
    expect(settingValue(t.db, "access.packages")).toBe("go,rust");
    expect(() => updateSettings(t.ctx, { values: { "access.packages": "js,cobol" }, version: 99 })).toThrow(
      /ライブラリの取得で通す言語/,
    );
    expect(() => updateSettings(t.ctx, { values: { "access.capabilities": "web,packages" }, version: 99 })).not.toThrow(
      /実行できる操作/,
    );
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
      expect(t.task()?.stateReason).toMatch(/申請：Web検索・閲覧（部長の確認待ち）/);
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
        "いまの部署の全員に常に持たせる",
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
    expect(again?.prompt).toMatch(/^【申請の結果】CEOが「Web検索・閲覧」をこのプロジェクトの間使えるようにしました/);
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

  it("いまの部署の全員に常に：承認した時点の部長とメンバーの1人ずつに持たせ、後から入る社員には持たせない", async () => {
    const t = await flow(2);
    expect(t.last("ren-02")?.prompt).toMatch(/いまの部署の全員の社員の権限として常に使えるようにしました/);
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
    expect(run?.prompt).toMatch(/CEOが「Web検索・閲覧」の利用を却下しました。理由：公開情報に限って/);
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
              input: { title: "コマンド", situation: "s", recommendation: "r", capability: "packages" },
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
    expect(t.last("misaki-03")?.prompt).toMatch(/「Web検索・閲覧」が使えるようになりました（社員の権限として常に）/);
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

describe("利用申請", () => {
  it("CEOが承認範囲を決めて承認すると、申請書を資料室に保管し、そのプロジェクトの間、その場所に限って使える", async () => {
    const app = {
      tool: "submit_application",
      input: {
        service: "統計API",
        purpose: "ステップ1で人口の統計を取る",
        usage: "10回程度",
        period: "このプロジェクトの間",
        paid: false,
        domains: ["https://api.stat.example.jp/v1"],
      },
    };
    const t = await setup(
      {
        "misaki-01": { actions: [PLAN, app] },
        "misaki-02": { actions: [app, req()] },
        "misaki-03": { actions: [] },
        "ren-01": { actions: REPORT },
      },
      { caps: [] },
    );
    const a = t.open("application");
    if (!a) throw new Error("利用申請がありません");
    expect(a.application).toMatchObject({ service: "統計API", paid: false, domains: ["api.stat.example.jp"] });
    expect(() => decide(t.ctx, a.id, { decision: "approve", version: a.version })).toThrow(/承認範囲/);
    decide(t.ctx, a.id, { decision: "approve", comment: "人口の統計の取得に限り、20回まで", version: a.version });
    const doc = queries.project(t.db, t.pid)?.run?.documents.find((d) => d.kind === "application");
    expect(doc?.title).toBe("利用申請書：統計API");
    const path = t.db.prepare("SELECT path FROM document_versions WHERE document_id = ?").get(doc?.id ?? "") as {
      path: string;
    };
    expect(readFileSync(path.path, "utf8")).toMatch(/## 承認範囲（CEO）\n人口の統計の取得に限り、20回まで/);

    await t.engine.step();
    const out = t.agent.results["misaki-02"] ?? [];
    expect(out[0]).toMatch(/^NG .*すでに出しています/);
    expect(out[1]).toMatch(/^OK .*外部サービス「統計API」の閲覧/);
    expect(t.last("misaki-02")?.prompt).toMatch(
      /承認済みの利用申請（外部サービスの閲覧）：統計API（service:統計API、承認範囲：人口の統計/,
    );
    await t.engine.step();
    expect(t.last("misaki-03")?.prompt).toMatch(/利用申請「統計API」を承認しました/);
    await t.engine.step();
    const run = t.last("ren-01");
    expect(run?.tools).toContain("WebFetch");
    expect(run?.tools).not.toContain("WebSearch");
    expect(run?.allowedTools).toContain("WebFetch(domain:api.stat.example.jp)");
    expect(run?.allowedTools).not.toContain("WebFetch");
  });

  it("有料のものは無料の代案を添えさせ、CEOが代案の採用・プロジェクトの変更・破棄から選ぶ", async () => {
    const paid = (alt?: string) => ({
      tool: "submit_application",
      input: {
        service: "動画生成サービス",
        purpose: "動画を作る",
        usage: "1本",
        period: "1週間",
        paid: true,
        ...(alt && { free_alternative: alt }),
      },
    });
    const t = await setup({
      "misaki-01": { actions: [PLAN, paid(), paid("静止画と字幕で作る")] },
      "misaki-02": { actions: [] },
      "misaki-03": { actions: [] },
    });
    expect(t.agent.results["misaki-01"]?.[1]).toMatch(/^NG .*free_alternative（無料の代案）/);
    const a = t.open("application");
    if (!a) throw new Error("利用申請がありません");
    expect(a.title).toBe("利用申請：動画生成サービス（有料）");
    expect(() => decide(t.ctx, a.id, { decision: "approve", comment: "x", version: a.version })).toThrow(/代案の採用/);
    expect(() => decide(t.ctx, a.id, { decision: "change_project", version: a.version })).toThrow(/どう変えるか/);
    decide(t.ctx, a.id, { decision: "adopt_alternative", version: a.version });
    await t.engine.step();
    await t.engine.step();
    expect(t.last("misaki-03")?.prompt).toMatch(/無料の代案（静止画と字幕で作る）で進める/);
    expect(queries.requests(t.db, { id: a.id })[0]).toMatchObject({ status: "decided", choice: 0 });
  });

  it("有料のものを破棄すると、プロジェクトは中止になる", async () => {
    const t = await setup({
      "misaki-01": {
        actions: [
          PLAN,
          {
            tool: "submit_application",
            input: { service: "有料X", purpose: "p", usage: "u", period: "p", paid: true, free_alternative: "なし" },
          },
        ],
      },
      "misaki-02": { actions: [{ tool: "report_cancellation", input: { record: "# 破棄しました" } }] },
    });
    const a = t.open("application");
    if (!a) throw new Error("利用申請がありません");
    decide(t.ctx, a.id, { decision: "discard", version: a.version });
    await t.engine.step();
    expect(queries.project(t.db, t.pid)?.status).toBe("cancelled");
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
  it("外部への送信の「利用申請で承認したものだけ」は「権限のとおり」になり、社員の権限とプロジェクトの権限の置き場ができる", () => {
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

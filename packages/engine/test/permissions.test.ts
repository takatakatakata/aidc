import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
import { createProject, decide, Engine, queries, requestProject } from "../src/index.ts";
import { type Turn, TurnConnector } from "./turns.ts";

// 権限と決裁・利用申請（M3③、T2）。実行に渡す道具が権限どおりになること、
// 申請が部長に届き、決裁範囲の中は部長が、外はCEOが決めることを、台本の接続先で確かめる。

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

async function setup(turns: Record<string, Turn>) {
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
  const dept = queries.org(db).departments[0];
  if (!dept) throw new Error("部署がありません");
  const pid = createProject(ctx, { title: "調査", body: "調べる", goal: "まとまる", completionApproval: false });
  requestProject(ctx, pid, dept.id, 1);
  await engine.step();
  const plan = queries.requests(db).find((r) => r.kind === "plan_review");
  if (plan) decide(ctx, plan.id, { decision: "approve", version: plan.version });
  const open = (kind: string) => queries.requests(db).find((r) => r.kind === kind && r.status === "open");
  const task = () => queries.project(db, pid)?.run?.tasks.at(-1);
  const last = (key: string) => agent.requests.find((r) => r.replayKey === `t/${key}`);
  return { store, agent, engine, db, ctx, dept, pid, open, task, last };
}

describe("権限の委任と、実行に渡す道具", () => {
  it("既定では部署の許可範囲は Web・コマンド・ブラウザでの確認、部長の決裁範囲は Web とブラウザでの確認。部長は Web を使え、コマンドは渡されない", async () => {
    const t = await setup({ "misaki-01": { actions: [PLAN] } });
    expect(t.dept).toMatchObject({ allowed: ["web", "command", "browser"], decisionRange: ["web", "browser"] });
    const m = t.last("misaki-01");
    expect(m?.tools).toEqual(expect.arrayContaining(["Read", "Glob", "Grep", "WebSearch", "WebFetch"]));
    expect(m?.tools).not.toContain("Bash");
    expect(m?.tools).not.toContain("Write");
    expect(m?.prompt).toMatch(/あなたの決裁範囲：Web検索・閲覧/);
  });

  it("メンバーは委任されたものだけを使える。決裁範囲の外や承認のない外部サービスは委任できない", async () => {
    const t = await setup({
      "misaki-01": { actions: [PLAN] },
      "misaki-02": { actions: [req(["command"]), req(["service:地図API"]), req(["mail"]), req(["web"])] },
      "ren-01": { actions: REPORT },
    });
    await t.engine.step();
    const out = t.agent.results["misaki-02"] ?? [];
    expect(out[0]).toMatch(/^NG .*コマンド実行.*部長の決裁範囲の外/);
    expect(out[1]).toMatch(/^NG .*利用申請が承認されていません/);
    expect(out[2]).toMatch(/^NG .*権限ではありません/);
    expect(out[3]).toMatch(/^OK .*使わせる権限：Web検索・閲覧/);
    expect(t.task()?.grants).toEqual(["web"]);
    await t.engine.step();
    const run = t.last("ren-01");
    expect(run?.tools).toEqual(expect.arrayContaining(["Write", "WebSearch", "WebFetch"]));
    expect(run?.tools).not.toContain("Bash");
    expect(run?.allowedTools).toEqual(expect.arrayContaining(["WebSearch", "WebFetch", "mcp__aidc__submit_report"]));
    expect(run?.prompt).toMatch(/【使える権限】\n作業フォルダのファイルの読み書き、Web検索・閲覧/);
    const rec = t.db
      .prepare("SELECT permissions FROM agent_runs WHERE employee_id = (SELECT id FROM employees WHERE handle = 'ren')")
      .get();
    expect(rec).toEqual({ permissions: '["web"]' });
  });
});

describe("申請と決裁", () => {
  it("メンバーの申請は部長に届き、決裁範囲の中なら部長が承認して、同じ会話の続きで再開する", async () => {
    const t = await setup({
      "misaki-01": { actions: [PLAN] },
      "misaki-02": { actions: [req()] },
      "ren-01": {
        actions: [{ tool: "request_permission", input: { capability: "web", reason: "最新の例を調べたい" } }],
      },
      "misaki-03": {
        actions: [
          {
            tool: "decide_permission",
            input: { step: 1, decision: "approve", comment: "公開情報に限って使ってください" },
          },
        ],
      },
      "ren-02": { actions: REPORT },
    });
    await t.engine.step();
    await t.engine.step();
    expect(t.task()).toMatchObject({ status: "queued", state: "確認待ち", stateOwner: "部長" });
    expect(t.task()?.stateReason).toMatch(/申請：Web検索・閲覧（部長の決裁待ち）/);
    expect(queries.org(t.db).employees.find((e) => e.handle === "ren")?.state).toBe("確認待ち");

    // 部長に申請が届く（決裁範囲の中であることも伝わる）
    await t.engine.step();
    expect(t.last("misaki-03")?.prompt).toMatch(/あなたの決裁範囲の中です/);
    expect(t.agent.results["misaki-03"]?.[0]).toMatch(/^OK decide_permission: 申請を承認しました/);
    expect(t.task()?.grants).toEqual(["web"]);

    await t.engine.step();
    const again = t.last("ren-02");
    expect(again?.sessionId).toBe(t.last("ren-01")?.newSessionId);
    expect(again?.prompt).toMatch(/^【申請の結果】部長が「Web検索・閲覧」の利用を承認しました/);
    expect(again?.tools).toContain("WebSearch");
    expect(t.task()?.status).toBe("reported");
  });

  it("決裁範囲の外は部長だけでは承認できず、CEOに決裁依頼が届く。連絡元は部長で、CEOが許可するとコマンドを sandbox の中で使える", async () => {
    const t = await setup({
      "misaki-01": { actions: [PLAN] },
      "misaki-02": { actions: [req()] },
      "ren-01": {
        actions: [{ tool: "request_permission", input: { capability: "command", reason: "表を計算したい" } }],
      },
      "misaki-03": {
        actions: [
          { tool: "decide_permission", input: { step: 1, decision: "approve", comment: "使ってください" } },
          {
            tool: "request_decision",
            input: { title: "コマンド実行の許可", situation: "集計に要る", recommendation: "許可を推奨", step: 1 },
          },
        ],
      },
      "misaki-04": { actions: [] },
      "ren-02": { actions: REPORT },
    });
    await t.engine.step();
    await t.engine.step();
    await t.engine.step();
    expect(t.last("misaki-03")?.prompt).toMatch(/部長の決裁範囲の外です/);
    const out = t.agent.results["misaki-03"] ?? [];
    expect(out[0]).toMatch(/^NG .*承認できません：部長の決裁範囲の外/);
    expect(out[1]).toMatch(/^OK request_decision: CEOに決裁を依頼しました/);

    const d = t.open("decision");
    expect(d?.fromId).toBe(t.dept.managerId);
    expect(d?.options.map((o) => o.label)).toEqual(["許可する", "許可しない"]);
    expect(t.task()).toMatchObject({ state: "確認待ち", stateOwner: "CEO" });
    if (!d) throw new Error("決裁依頼がありません");
    expect(() => decide(t.ctx, d.id, { decision: "choose", version: d.version })).toThrow(/選択肢を選んで/);
    decide(t.ctx, d.id, { decision: "choose", choice: 0, comment: "作業フォルダの中で", version: d.version });
    expect(queries.requests(t.db, { id: d.id })[0]).toMatchObject({ status: "decided", choice: 0 });
    expect(t.task()?.grants).toEqual(["command"]);

    // 部長への知らせと、メンバーの再開
    await t.engine.step();
    expect(t.last("misaki-04")?.prompt).toMatch(/「許可する」を選びました/);
    await t.engine.step();
    const run = t.last("ren-02");
    expect(run?.prompt).toMatch(/CEOが「コマンド実行（sandbox の中）」の利用を承認しました/);
    expect(run?.tools).toContain("Bash");
    expect(run?.sandbox).toBe(true);
  });

  it("CEOが許可しなければ、道具は増えず、却下の理由を伝えて再開する", async () => {
    const t = await setup({
      "misaki-01": { actions: [PLAN] },
      "misaki-02": { actions: [req()] },
      "ren-01": { actions: [{ tool: "request_permission", input: { capability: "command", reason: "計算" } }] },
      "misaki-03": {
        actions: [
          {
            tool: "request_decision",
            input: { title: "許可", situation: "要る", recommendation: "任せます", step: 1 },
          },
        ],
      },
      "misaki-04": { actions: [] },
      "ren-02": { actions: REPORT },
    });
    for (let i = 0; i < 3; i++) await t.engine.step();
    const d = t.open("decision");
    if (!d) throw new Error("決裁依頼がありません");
    decide(t.ctx, d.id, { decision: "choose", choice: 1, comment: "手で数えてください", version: d.version });
    await t.engine.step();
    await t.engine.step();
    const run = t.last("ren-02");
    expect(run?.prompt).toMatch(/CEOが「コマンド実行（sandbox の中）」の利用を却下しました。理由：手で数えてください/);
    expect(run?.tools).not.toContain("Bash");
    expect(t.task()?.grants).toEqual([]);
  });

  it("部長の決裁範囲を越える判断は、選択肢と影響を添えてCEOに決裁を依頼できる", async () => {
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
  it("CEOが承認範囲を決めて承認すると、申請書を資料室に保管し、その場所に限ってメンバーに使わせられる", async () => {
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
    const t = await setup({
      "misaki-01": { actions: [PLAN, app] },
      "misaki-02": { actions: [app, req(["service:統計API"])] },
      "misaki-03": { actions: [] },
      "ren-01": { actions: REPORT },
    });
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
    expect(out[1]).toMatch(/^OK .*外部サービス「統計API」/);
    expect(t.last("misaki-02")?.prompt).toMatch(/承認済みの利用申請：統計API（service:統計API、承認範囲：人口の統計/);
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

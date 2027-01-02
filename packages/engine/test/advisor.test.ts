import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ReplayConnector } from "@aidc/agent";
import { type EditOp, generateLook, MAX_MEMBERS } from "@aidc/shared";
import { openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
import {
  createProject,
  createThread,
  deleteThread,
  Engine,
  executeProposal,
  hire,
  postToAdvisor,
  queries,
  retryThread,
  searchHistory,
  threadDetail,
  threads,
  updateDepartment,
  withdrawProposal,
} from "../src/index.ts";
import { type Turn, TurnConnector } from "./turns.ts";

// 相談役の部屋（M4⑦）：スレッドごとの相談、読み取りの道具、操作の案の確認と実行、スレッドの削除。

function setup(turns: Record<string, Turn> = {}, seed: "empty" | "sample" = "sample") {
  const store = openStore(":memory:");
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-adv-"));
  const agent = new TurnConnector(turns);
  const engine = new Engine({ seed, store, agent, dataDir, manual: true, retryDelayMs: 0 });
  return { db: store.db, engine, ctx: engine.ctx, agent };
}

const firstThread = (db: Parameters<typeof threads>[0]) => {
  const t = threads(db)[0];
  if (!t) throw new Error("スレッドがありません");
  return t.id;
};
const detail = (db: Parameters<typeof threads>[0], id: string) => {
  const d = threadDetail(db, id);
  if (!d) throw new Error("スレッドがありません");
  return d;
};

/** 海外SNS部を作り、部長とメンバーを雇い、未依頼のプロジェクトを作る案 */
const SNS_PLAN = {
  title: "海外SNS部の立ち上げ",
  summary: "部署を作り、部長と翻訳担当を雇います。翻訳の役割は新しく作ります。",
  operations: [
    { kind: "create_department", name: "海外SNS部", domain: "英語圏向けSNSの運用" },
    {
      kind: "create_role",
      name: "翻訳",
      skill: "# 翻訳\n日本語の原稿を自然な英語に直す。",
      model: "sonnet",
      effort: "low",
    },
    {
      kind: "hire",
      name: "森 健太",
      kana: "もり けんた",
      handle: "kenta",
      position: "manager",
      department: "海外SNS部",
      profile: "SNS運用の進行管理",
      look: { gender: "男性", glasses: "あり" },
      capabilities: ["web", "command", "ultracode"],
    },
    {
      kind: "hire",
      name: "白石 エマ",
      kana: "しらいし えま",
      handle: "emma",
      role: "翻訳",
      department: "海外SNS部",
      skill: "英語圏の若年層向けの言い回しに強い。",
      look: { gender: "女性", hairColor: "金" },
    },
    {
      kind: "project_draft",
      title: "英語版アカウントの開設準備",
      body: "英語圏向けアカウントの投稿方針と最初の10本の案を作る",
      goal: "投稿方針と10本の案がそろっている",
    },
  ],
};

describe("相談役の部屋", () => {
  it("最初からスレッドが1つある。相談を送ると題名が付き、相談役が読み取りの道具で答える", async () => {
    const { db, ctx, engine, agent } = setup({
      "advisor-01": {
        actions: [
          { tool: "get_organization", input: {} },
          { tool: "get_employee", input: { handle: "misaki" } },
          { tool: "get_role", input: { name: "調査" } },
          { tool: "list_projects", input: {} },
          { tool: "search_history", input: { keyword: "企画部" } },
          { tool: "request_work", input: { step: 1 } },
        ],
        result: "企画部は部長1人とメンバー3人です。",
      },
    });
    const th = firstThread(db);
    expect(threads(db)).toHaveLength(1);
    postToAdvisor(ctx, th, "いまの組織を教えて\n詳しく");
    expect(detail(db, th)).toMatchObject({ title: "いまの組織を教えて", state: "queued" });
    await engine.step();
    const out = agent.results["advisor-01"] ?? [];
    expect(out[0]).toMatch(/^OK get_organization: .*### 企画部/s);
    expect(out[0]).toMatch(/役割（人事 › 役割）/);
    expect(out[1]).toMatch(/^OK get_employee: 高橋 美咲（@misaki/);
    expect(out[2]).toMatch(/^OK get_role: 役割「調査」/);
    expect(out[3]).toMatch(/^OK list_projects/);
    expect(out[4]).toMatch(/^OK search_history/);
    // 部長の道具は使えない
    expect(out[5]).toMatch(/^NG request_work: この道具は使えません/);
    const d = detail(db, th);
    expect(d.state).toBe("idle");
    expect(d.messages.map((m) => m.kind)).toEqual(["text", "text"]);
    expect(d.messages[1]?.body).toBe("企画部は部長1人とメンバー3人です。");
    const req = agent.requests[0];
    expect(req?.replayKey).toBe("advisor/advisor-01");
    expect(req?.tools).toEqual([]);
    expect(req?.allowedTools).toContain("mcp__aidc__propose_operations");
    expect(req?.prompt).toMatch(/【CEOからの相談】\nいまの組織を教えて/);
    expect(req?.appendSystemPrompt).toMatch(/役割「CEO補佐」の共通スキル/);
    // 利用量は相談役に数える
    const run = db.prepare("SELECT purpose, advisor_thread_id, run_id FROM agent_runs").get() as Record<
      string,
      unknown
    >;
    expect(run).toEqual({ purpose: "advisor", advisor_thread_id: th, run_id: null });
  });

  it("操作の案は、確かめてから部屋に出す（まだ実行しない）。CEOが実行すると上から順に行う", async () => {
    const { db, ctx, engine, agent } = setup({
      "advisor-01": { actions: [{ tool: "propose_operations", input: SNS_PLAN }], result: "案を用意しました。" },
      "advisor-02": { result: "実行を確かめました。" },
    });
    const th = firstThread(db);
    postToAdvisor(ctx, th, "海外SNS部を作って");
    await engine.step();
    expect(agent.results["advisor-01"]?.[0]).toMatch(/^OK propose_operations: 操作の案「海外SNS部の立ち上げ」/);
    const d = detail(db, th);
    expect(d.messages.map((m) => m.kind)).toEqual(["text", "proposal", "text"]);
    const p = d.proposals[0];
    if (!p) throw new Error("案がありません");
    expect(p.status).toBe("open");
    expect(p.ops.map((o) => o.kind)).toEqual(["create_department", "create_role", "hire", "hire", "project_draft"]);
    // 推奨値と見た目は案の時点で決める（画面で確認できるように）
    expect(p.ops[3]).toMatchObject({ model: "sonnet", effort: "low", position: "member", role: "翻訳" });
    expect(p.ops[2]).toMatchObject({ position: "manager", role: "マネジメント" });
    const hireOp = p.ops[3];
    expect(hireOp?.kind === "hire" && hireOp.appearance.parts.hair).toBe("#d8b05e");
    expect(d.openProposals).toBe(1);
    // 確かめただけで、まだ何も作っていない
    const o = queries.org(db);
    expect(o.departments.map((x) => x.name)).toEqual(["企画部"]);
    expect(queries.roles(db).some((r) => r.name === "翻訳")).toBe(false);
    // CEOの対応待ちに数える
    expect(o.employees.find((e) => e.position === "ceo")?.state).toBe("対応待ち");

    const done = executeProposal(ctx, p.id, p.version);
    expect(done.status).toBe("executed");
    expect(done.results.map((r) => r.label)).toEqual([
      "部署「海外SNS部」",
      "役割「翻訳」",
      "森 健太を雇用",
      "白石 エマを雇用",
      "プロジェクト「英語版アカウントの開設準備」を作成（未依頼）",
    ]);
    const sns = queries.org(db).departments.find((x) => x.name === "海外SNS部");
    // 権限は1人ずつ持つ。案に書かれていなければ、初めから選んでおく3つ
    const caps = (h: string) => queries.org(db).employees.find((e) => e.handle === h)?.capabilities;
    expect(caps("kenta")).toEqual(["web", "command", "ultracode"]);
    expect(caps("emma")).toEqual(["web", "command", "browser"]);
    const kenta = queries.org(db).employees.find((e) => e.handle === "kenta");
    expect(sns?.managerId).toBe(kenta?.id);
    expect(sns?.memberIds).toHaveLength(1);
    expect(queries.projects(db).find((x) => x.title === "英語版アカウントの開設準備")?.status).toBe("draft");
    expect(() => executeProposal(ctx, p.id, p.version)).toThrow("すでに対応済み");
    expect(detail(db, th).messages.at(-1)).toMatchObject({ kind: "system" });
    expect(searchHistory(db, { q: "海外SNS部の立ち上げ" }).items[0]).toMatchObject({ category: "approval" });

    // 次の相談では、案の結果が分かる。会話はスレッドごとに続ける
    postToAdvisor(ctx, th, "できた？");
    await engine.step();
    expect(agent.requests[1]?.prompt).toMatch(/「海外SNS部の立ち上げ」：CEOが実行済み/);
    expect(agent.requests[1]?.sessionId).toBe(agent.requests[0]?.newSessionId);
  });

  it("実行できない案は理由を返して出させない。実行の時点でできなくなっていれば、何も行わない", async () => {
    const { db, ctx, engine, agent } = setup({
      "advisor-01": {
        actions: [
          {
            tool: "propose_operations",
            input: {
              title: "雇用",
              summary: "x",
              operations: [{ kind: "hire", name: "a", handle: "ren", role: "調査" }],
            },
          },
          {
            tool: "propose_operations",
            input: {
              title: "雇用",
              summary: "x",
              operations: [{ kind: "hire", name: "a", handle: "aa", role: "占い" }],
            },
          },
          { tool: "propose_operations", input: { title: "設定", summary: "x", operations: [{ kind: "settings" }] } },
          {
            tool: "propose_operations",
            input: { title: "部署", summary: "x", operations: [{ kind: "create_department" }] },
          },
          {
            tool: "propose_operations",
            input: {
              title: "配属",
              summary: "企画部に入れる",
              operations: [{ kind: "hire", name: "佐藤 結衣", handle: "yui", role: "調査", department: "企画部" }],
            },
          },
        ],
      },
    });
    const th = firstThread(db);
    postToAdvisor(ctx, th, "雇って");
    await engine.step();
    const out = agent.results["advisor-01"] ?? [];
    expect(out[0]).toMatch(/^NG propose_operations: 1番目の操作（a（@ren）を.*ができません：.*@ren/);
    expect(out[1]).toMatch(/^NG propose_operations: 1番目の操作.*役割「占い」がありません/);
    expect(out[2]).toMatch(/^NG propose_operations: 1番目の操作の kind が使えません：settings/);
    expect(out[3]).toMatch(/^NG propose_operations: 1番目の操作（create_department）に name/);
    expect(out[4]).toMatch(/^OK/);
    const p = detail(db, th).proposals;
    expect(p).toHaveLength(1);
    // 案を出したあとに、部署の空きがなくなった
    const dept = queries.org(db).departments[0];
    const free = MAX_MEMBERS - (dept?.memberIds.filter((m) => m !== dept.managerId).length ?? 0);
    for (const [i, h] of Array.from({ length: free }, (_, k) => `a${k + 1}`).entries()) {
      hire(ctx, {
        departmentId: dept?.id ?? null,
        name: `社員 ${i}`,
        handle: h,
        position: "member",
        roleId: "role_research",
        model: null,
        effort: null,
        skill: "",
        appearance: generateLook({ gender: "女性" }, i),
      });
    }
    const q = p[0];
    if (!q) throw new Error("案がありません");
    expect(() => executeProposal(ctx, q.id, q.version)).toThrow(/1番目の操作.*ができません/);
    expect(queries.org(db).employees.some((e) => e.handle === "yui")).toBe(false);
    expect(detail(db, th).proposals[0]?.status).toBe("open");
    withdrawProposal(ctx, q.id, q.version);
    expect(detail(db, th).proposals[0]?.status).toBe("withdrawn");
  });

  it("スレッドを削除すると、確認待ちの案は取り下げ、実行した操作は残す。最後のスレッドなら空のスレッドを用意する", async () => {
    const plan = (title: string, name: string) => ({
      title,
      summary: "x",
      operations: [{ kind: "create_department", name, domain: "テスト" }],
    });
    const { db, ctx, engine, agent } = setup({
      "advisor-01": { actions: [{ tool: "propose_operations", input: plan("A", "総務部") }] },
      "advisor-02": { actions: [{ tool: "propose_operations", input: plan("B", "経理部") }] },
      "advisor-03": { result: "別のスレッドです。" },
    });
    const th = firstThread(db);
    postToAdvisor(ctx, th, "総務部を作って");
    await engine.step();
    const a = detail(db, th).proposals[0];
    if (!a) throw new Error("案がありません");
    executeProposal(ctx, a.id, a.version);
    postToAdvisor(ctx, th, "経理部も");
    await engine.step();
    // 別のスレッドは、別の会話
    const other = createThread(ctx);
    expect(createThread(ctx)).toBe(other);
    postToAdvisor(ctx, other, "別の話");
    await engine.step();
    expect(agent.requests[2]?.newSessionId).toBeTruthy();
    expect(agent.requests[2]?.newSessionId).not.toBe(agent.requests[0]?.newSessionId);
    expect(threads(db)).toHaveLength(2);

    const { threadId } = deleteThread(ctx, th);
    expect(threadId).toBe(other);
    expect(threadDetail(db, th)).toBeUndefined();
    const statuses = db.prepare("SELECT title, status FROM proposals ORDER BY created_at").all();
    expect(statuses).toEqual([
      { title: "A", status: "executed" },
      { title: "B", status: "withdrawn" },
    ]);
    expect(queries.org(db).departments.map((d) => d.name)).toContain("総務部");
    expect(searchHistory(db, { q: "スレッド" }).items[0]?.summary).toMatch(
      /スレッド「総務部を作って」を削除（やり取り\d+件、確認待ちの操作の案1件を取り下げ）/,
    );
    const last = deleteThread(ctx, other);
    expect(threads(db)).toEqual([expect.objectContaining({ id: last.threadId, title: "新しい相談", messageCount: 0 })]);
  });

  it("失敗はやり直し、続けて失敗したら止める。「もう一度試す」でやり直す", async () => {
    const { db, ctx, engine } = setup({
      "advisor-01": { fail: "error" },
      "advisor-02": { fail: "error" },
      "advisor-03": { fail: "error" },
      "advisor-04": { result: "答えます。" },
    });
    const th = firstThread(db);
    postToAdvisor(ctx, th, "相談です");
    await engine.step();
    expect(detail(db, th).state).toBe("queued");
    await engine.step();
    await engine.step();
    expect(await engine.step()).toBe(false);
    const d = detail(db, th);
    expect(d.state).toBe("failed");
    expect(d.messages.at(-1)?.body).toMatch(/3回続けて失敗したため止めました/);
    retryThread(ctx, th);
    await engine.step();
    expect(detail(db, th).messages.at(-1)?.body).toBe("答えます。");
    expect(() => retryThread(ctx, th)).toThrow("すでに対応済み");
  });

  it("未配属の社員を配属する案も出せる", async () => {
    const { db, ctx, engine } = setup({
      "advisor-01": {
        actions: [
          {
            tool: "propose_operations",
            input: {
              title: "配属",
              summary: "x",
              operations: [{ kind: "assign", handle: "@sora", department: "企画部" }],
            },
          },
        ],
      },
    });
    hire(ctx, {
      departmentId: null,
      name: "青木 空",
      handle: "sora",
      position: "member",
      roleId: "role_review",
      model: null,
      effort: null,
      skill: "",
      appearance: generateLook({ gender: "男性" }, 3),
    });
    const th = firstThread(db);
    postToAdvisor(ctx, th, "空さんを企画部へ");
    await engine.step();
    const p = detail(db, th).proposals[0];
    if (!p) throw new Error("案がありません");
    expect(p.ops[0]).toMatchObject({ kind: "assign", handle: "sora", name: "青木 空" });
    executeProposal(ctx, p.id, p.version);
    expect(queries.org(db).employees.find((e) => e.handle === "sora")?.departmentId).toBe(
      queries.org(db).departments[0]?.id,
    );
  });
});

// 実際のAIで記録した相談（spikes/m4/advisor.mjs）を再生し、相談への回答と、操作の案の作成・実行を実際の状態で確かめる
describe("記録した応答での相談役の部屋", () => {
  it("組織を読んで答え、頼まれた部署の作成と雇用を案にし、CEOが実行する", async () => {
    const store = openStore(":memory:");
    const engine = new Engine({
      seed: "sample",
      store,
      agent: new ReplayConnector(fileURLToPath(new URL("../../agent/fixtures", import.meta.url))),
      dataDir: mkdtempSync(join(tmpdir(), "aidc-adv-replay-")),
      manual: true,
    });
    const db = store.db;
    const ctx = engine.ctx;
    const th = firstThread(db);
    postToAdvisor(ctx, th, "海外向けにSNSを運用する部署を作りたい。どんなメンバーを用意すべき？");
    await engine.step();
    expect(detail(db, th).messages.at(-1)?.body).toMatch(/部長1人とメンバー3人/);
    postToAdvisor(ctx, th, "その構成で作って。");
    await engine.step();
    const p = detail(db, th).proposals[0];
    if (!p) throw new Error("案がありません");
    expect(p.ops.map((o) => o.kind)).toEqual(["create_department", "hire", "hire", "hire", "hire"]);
    executeProposal(ctx, p.id, p.version);
    const sns = queries.org(db).departments.find((d) => d.name === "海外SNS部");
    expect(sns?.managerId).toBeTruthy();
    expect(sns?.memberIds).toHaveLength(3);
  });
});

// 相談役の編集の案（要件「相談役が行える操作」v0.81）
describe("相談役の編集の案", () => {
  const propose = (operations: unknown[], title = "編集") => ({
    tool: "propose_operations",
    input: { title, summary: "x", operations },
  });
  const sora = (ctx: ReturnType<typeof setup>["ctx"]) =>
    hire(ctx, {
      departmentId: null,
      name: "青木 空",
      handle: "sora",
      position: "member",
      roleId: "role_review",
      model: null,
      effort: null,
      skill: "細部の表記に気づく。",
      appearance: generateLook({ gender: "男性", style: "短髪" }, 3),
    });

  it("変わる項目だけを変更前と変更後で示し、CEOが実行すると今の値に重ねて直す", async () => {
    const { db, ctx, engine, agent } = setup({
      "advisor-01": {
        actions: [
          propose([
            {
              kind: "edit_department",
              department: "企画部",
              name: "企画部",
              domain: "社内向けの資料の調査・作成",
            },
            {
              kind: "edit_role",
              role: "調査",
              model: "sonnet",
              skill: "# 調査\n一次情報を先に当たる。",
            },
            { kind: "edit_project", project: "週報の型", goal: "3部署で使える", completion_approval: false },
            {
              kind: "edit_employee",
              handle: "@sora",
              role: "調査",
              skill: "数字の裏取りに強い。",
              look: { hairColor: "金" },
            },
            { kind: "edit_employee", handle: "misaki", capabilities: ["web", "command"] },
          ]),
        ],
      },
    });
    const dept = queries.org(db).departments[0];
    if (!dept) throw new Error("部署がありません");
    const prj = createProject(ctx, {
      title: "週報の型",
      body: "週報の型を作る",
      goal: "1部署で使える",
      completionApproval: true,
    });
    const soraId = sora(ctx);
    const before = queries.employeeDetail(db, soraId);
    const th = firstThread(db);
    postToAdvisor(ctx, th, "まとめて直して");
    await engine.step();
    expect(agent.results["advisor-01"]?.[0]).toMatch(/^OK/);
    const p = detail(db, th).proposals[0];
    if (!p) throw new Error("案がありません");
    const ops = (p.ops as EditOp[]).map((o) => ({ kind: o.kind, name: o.name, changes: o.changes }));
    expect(ops[0]).toEqual({
      kind: "edit_department",
      name: "企画部",
      changes: [
        {
          label: "担当領域",
          before: "社内向けの資料や企画書の調査・作成・レビュー",
          after: "社内向けの資料の調査・作成",
        },
      ],
    });
    expect(ops[1]?.changes.map((c) => c.label)).toEqual(["推奨モデル", "共通スキル"]);
    expect(ops[1]?.changes[1]).toMatchObject({ long: true, after: "# 調査\n一次情報を先に当たる。" });
    expect(ops[2]?.changes).toEqual([
      { label: "目標・合格条件", before: "1部署で使える", after: "3部署で使える", long: true },
      { label: "完了承認", before: "必要", after: "不要" },
    ]);
    expect(ops[3]).toMatchObject({ name: "青木 空（@sora）" });
    expect(ops[3]?.changes.map((c) => c.label)).toEqual(["役割", "個別スキル", "見た目"]);
    expect(ops[4]?.changes).toEqual([
      {
        label: "社員の権限",
        before: "WebSearch・WebFetch、Bash、ブラウザでの確認",
        after: "WebSearch・WebFetch、Bash",
        authority: true,
      },
    ]);
    // 見た目は髪の色だけを替え、ほかのパーツは今のまま
    const lookOp = p.ops[3];
    if (!lookOp || !("look" in lookOp) || !lookOp.look) throw new Error("見た目の変更がありません");
    expect(lookOp.look.after.parts.style).toBe("短髪");
    expect(lookOp.look.after.parts.hair).toBe("#d8b05e");
    expect(lookOp.look.after.parts.outfit).toBe(before?.appearance?.parts.outfit);
    // まだ何も変えていない
    expect(queries.org(db).departments[0]?.domain).toBe("社内向けの資料や企画書の調査・作成・レビュー");

    const done = executeProposal(ctx, p.id, p.version);
    expect(done.results.map((r) => r.label)).toEqual([
      "部署「企画部」を編集",
      "役割「調査」を編集",
      "プロジェクト「週報の型」を編集",
      "青木 空を編集",
      "高橋 美咲を編集",
    ]);
    const d = queries.org(db).departments[0];
    expect(d).toMatchObject({ name: "企画部", domain: "社内向けの資料の調査・作成", policy: dept.policy });
    const role = db.prepare("SELECT model, effort, skill_version FROM roles WHERE id = 'role_research'").get();
    expect(role).toMatchObject({ model: "sonnet", effort: "low", skill_version: 2 });
    const pj = queries.project(db, prj);
    expect(pj).toMatchObject({
      title: "週報の型",
      body: "週報の型を作る",
      goal: "3部署で使える",
      completionApproval: false,
    });
    const e = queries.employeeDetail(db, soraId);
    expect(e).toMatchObject({ roleId: "role_research", skill: "数字の裏取りに強い。", name: "青木 空" });
    expect(e?.appearance?.parts.hair).toBe("#d8b05e");
    const misaki = queries.org(db).employees.find((x) => x.handle === "misaki");
    expect(queries.employeeDetail(db, misaki?.id ?? "")?.capabilities).toEqual(["web", "command"]);
    expect(searchHistory(db, { q: "部署「企画部」を変更" }).items).toHaveLength(1);
  });

  it("編集できない対象と、変わる項目がない編集は、理由を返して出させない", async () => {
    const { db, ctx, engine, agent } = setup({
      "advisor-01": {
        actions: [
          propose([{ kind: "edit_employee", handle: "advisor", skill: "なんでも決める" }]),
          propose([{ kind: "edit_role", role: "CEO補佐", skill: "なんでも決める" }]),
          propose([{ kind: "edit_employee", handle: "ren", skill: "x" }]),
          propose([{ kind: "edit_employee", handle: "ceo", model: "opus" }]),
          propose([{ kind: "edit_department", department: "企画部", name: "企画部" }]),
          propose([
            { kind: "edit_department", department: "企画部", domain: "a" },
            { kind: "edit_department", department: "企画部", policy: "b" },
          ]),
          propose([{ kind: "edit_project", project: "ない計画", goal: "x" }]),
          propose([{ kind: "edit_role", role: "調査", skill: "x".repeat(20_001) }]),
          propose([{ kind: "edit_department", department: "企画部", allowed: ["web"] }]),
        ],
      },
    });
    const th = firstThread(db);
    postToAdvisor(ctx, th, "直して");
    await engine.step();
    const out = agent.results["advisor-01"] ?? [];
    expect(out[0]).toMatch(/^NG .*相談役自身は、相談役からは編集できません/);
    expect(out[1]).toMatch(/^NG .*役割「CEO補佐」は相談役自身の役割/);
    expect(out[2]).toMatch(/^NG .*配属中は権限だけ変更できます/);
    expect(out[3]).toMatch(/^NG .*CEOは名前・ID・見た目だけ/);
    expect(out[4]).toMatch(/^NG .*いまと違う値がありません/);
    expect(out[5]).toMatch(/^NG .*同じ対象の編集は、1つの操作にまとめて/);
    expect(out[6]).toMatch(/^NG .*プロジェクト「ない計画」はありません/);
    expect(out[7]).toMatch(/^NG .*長すぎます（20000文字まで/);
    expect(out[8]).toMatch(/^NG .*部署は権限を持ちません.*edit_employee の capabilities/);
    expect(detail(db, th).proposals).toHaveLength(0);
  });

  it("長い文章は一部だけを替えて送れる。対象の名前は name に書いてもよい", async () => {
    const { db, ctx, engine, agent } = setup({
      "advisor-01": {
        actions: [
          propose([
            {
              kind: "edit_role",
              name: "調査",
              skill_edits: [
                { find: "## できること\n", replace: "## できること\n一次情報を先に当たる。\n" },
                { find: "## 成果の確かめ方", replace: "## 成果の確かめ方（提出前）" },
              ],
            },
            { kind: "edit_department", name: "企画部", new_name: "企画室" },
          ]),
          propose([{ kind: "edit_role", role: "調査", skill_edits: [{ find: "存在しない文", replace: "x" }] }]),
          propose([{ kind: "edit_role", role: "調査", skill_edits: [{ find: "## ", replace: "" }] }]),
          propose([{ kind: "edit_role", role: "調査", skill: "x", skill_edits: [{ find: "#", replace: "" }] }]),
          propose([{ kind: "edit_role", role: "調査", skill_edits: [{ find: "## できること" }] }]),
        ],
      },
    });
    const before = db.prepare("SELECT body FROM role_skills WHERE role_id = 'role_research'").get() as { body: string };
    const th = firstThread(db);
    postToAdvisor(ctx, th, "直して");
    await engine.step();
    const out = agent.results["advisor-01"] ?? [];
    expect(out[0]).toMatch(/^OK/);
    expect(out[1]).toMatch(/^NG .*skill_edits の1番目の find が、いまの共通スキルに見つかりません/);
    expect(out[2]).toMatch(/^NG .*find が、いまの共通スキルに\d+か所あります/);
    expect(out[3]).toMatch(/^NG .*skill と skill_edits は、どちらか一方だけ/);
    expect(out[4]).toMatch(/^NG .*replace（替えた後の文。消すときは空の文字）がありません/);
    const p = detail(db, th).proposals[0];
    if (!p) throw new Error("案がありません");
    const [role, dept] = p.ops as EditOp[];
    expect(role).toMatchObject({ kind: "edit_role", name: "調査" });
    // 案には替えた後の全文を残す（確認の画面で行ごとの違いを示す）
    const after = before.body
      .replace("## できること\n", "## できること\n一次情報を先に当たる。\n")
      .replace("## 成果の確かめ方", "## 成果の確かめ方（提出前）");
    expect(role?.changes).toEqual([{ label: "共通スキル", before: before.body, after, long: true }]);
    expect(dept?.changes).toEqual([{ label: "部署名", before: "企画部", after: "企画室" }]);
    executeProposal(ctx, p.id, p.version);
    expect(queries.org(db).departments[0]?.name).toBe("企画室");
    const now = db
      .prepare("SELECT body FROM role_skills WHERE role_id = 'role_research' ORDER BY version DESC LIMIT 1")
      .get() as { body: string };
    expect(now.body).toBe(after.trim());
  });

  it("役割の見本の名前から役割を作り、「スキル・道具の導入」を付けて雇う（Q139 (1)）", async () => {
    const hire = (name: string, handle: string, role: string, capabilities: string[]) => ({
      kind: "hire",
      name,
      kana: "もり",
      handle,
      position: "member",
      role,
      department: "企画部",
      profile: "スキルを作る",
      capabilities,
    });
    const { db, ctx, engine, agent } = setup({
      "advisor-01": {
        actions: [
          propose([{ kind: "create_role", name: "作る人", sample: "ない見本" }]),
          propose([
            { kind: "create_role", name: "スキルの作成", sample: "スキルの作成" },
            hire("森 ゆい", "mori", "スキルの作成", ["web", "command", "install"]),
          ]),
        ],
      },
    });
    const th = firstThread(db);
    postToAdvisor(ctx, th, "スキルを作る人を雇いたい");
    await engine.step();
    expect(agent.results["advisor-01"]?.[0]).toMatch(/^NG .*見本：スキルの作成、道具の調査と導入、導入の確認/);
    const p = detail(db, th).proposals[0];
    if (!p) throw new Error(agent.results["advisor-01"]?.[1]);
    executeProposal(ctx, p.id, p.version);
    const role = queries.roles(db).find((r) => r.name === "スキルの作成");
    expect(role?.employeeIds).toHaveLength(1);
    expect(queries.org(db).employees.find((e) => e.handle === "mori")?.capabilities).toContain("install");
  });

  it("案を出した後に対象が変わっていれば、古い内容で上書きしないよう何も実行しない", async () => {
    const { db, ctx, engine } = setup({
      "advisor-01": {
        actions: [
          propose([
            { kind: "create_role", name: "翻訳", skill: "# 翻訳" },
            { kind: "edit_department", department: "企画部", domain: "資料の作成" },
          ]),
        ],
      },
    });
    const th = firstThread(db);
    postToAdvisor(ctx, th, "直して");
    await engine.step();
    const p = detail(db, th).proposals[0];
    if (!p) throw new Error("案がありません");
    // その間にCEOが方針を直した
    const d = queries.org(db).departments[0];
    if (!d) throw new Error("部署がありません");
    updateDepartment(ctx, d.id, { name: d.name, domain: d.domain, policy: "CEOが直した方針", version: d.version });
    expect(() => executeProposal(ctx, p.id, p.version)).toThrow(
      /案を出した後に部署「企画部」が変更されたため、実行できません/,
    );
    expect(queries.roles(db).some((r) => r.name === "翻訳")).toBe(false);
    expect(queries.org(db).departments[0]).toMatchObject({ domain: d.domain, policy: "CEOが直した方針" });
    expect(detail(db, th).proposals[0]?.status).toBe("open");
  });
});

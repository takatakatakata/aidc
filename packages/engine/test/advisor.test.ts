import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ReplayConnector } from "@aidc/agent";
import { generateLook } from "@aidc/shared";
import { openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
import {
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
    { kind: "create_department", name: "海外SNS部", domain: "英語圏向けSNSの運用", allowed: ["web"] },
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
      decision_range: ["web", "command"],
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
    expect(out[0]).toMatch(/役割（役割管理）/);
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
    expect(p.ops[2]).toMatchObject({ position: "manager", role: "マネジメント", decisionRange: ["web", "command"] });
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
    expect(sns?.allowed).toEqual(["web"]);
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
    for (const [i, h] of ["a1", "a2", "a3", "a4", "a5", "a6"].entries()) {
      hire(ctx, {
        departmentId: queries.org(db).departments[0]?.id ?? null,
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

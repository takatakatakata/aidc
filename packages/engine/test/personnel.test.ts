import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Capability, generateLook, type HireInput } from "@aidc/shared";
import { openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
import {
  assign,
  checkHandle,
  createDepartment,
  createProject,
  createRole,
  decide,
  deleteProject,
  deleteRole,
  dismiss,
  dissolveDepartment,
  Engine,
  editEmployee,
  hire,
  postCeoMessage,
  queries,
  requestProject,
  searchHistory,
  setDepartmentCapabilities,
  unassign,
  updateCompany,
  updateRole,
  updateSettings,
} from "../src/index.ts";
import { createCeoRequest } from "../src/ops.ts";
import { managerSystem, memberSystem } from "../src/prompts.ts";
import { syncBuiltinSkills } from "../src/seed.ts";
import { type Turn, TurnConnector } from "./turns.ts";

// 組織と人事（M4①）：雇用・編集・配置・解雇とIDの再利用、進行中の人員変更の制限、部署の解体、役割、会社情報。

const look = generateLook({ gender: "女性" }, 42);

function setup(seed: "empty" | "sample" = "empty", turns: Record<string, Turn> = {}) {
  const store = openStore(":memory:");
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-hr-"));
  const engine = new Engine({
    seed,
    store,
    agent: new TurnConnector(turns),
    dataDir,
    replayScenario: "t",
    manual: true,
  });
  return { db: store.db, engine, ctx: engine.ctx };
}

const member = (over: Partial<HireInput> = {}): HireInput => ({
  departmentId: null,
  name: "佐藤 結衣",
  kana: "さとう ゆい",
  handle: "yui",
  position: "member",
  roleId: "role_research",
  model: "haiku",
  effort: "low",
  skill: "一次情報を探すのが得意。",
  appearance: look,
  ...over,
});

const org = (db: Parameters<typeof queries.org>[0]) => queries.org(db);
const dept = (db: Parameters<typeof queries.org>[0], id: string) => {
  const d = org(db).departments.find((x) => x.id === id);
  if (!d) throw new Error("部署がありません");
  return d;
};
const emp = (db: Parameters<typeof queries.org>[0], id: string) => {
  const e = queries.employeeDetail(db, id);
  if (!e) throw new Error("社員がいません");
  return e;
};

describe("初期データ", () => {
  it("ふだんはCEOと相談役と役割の一覧だけで始める。社員には見た目がある", () => {
    const { db } = setup();
    const o = org(db);
    expect(o.departments).toEqual([]);
    expect(o.employees.map((e) => e.position)).toEqual(["ceo", "advisor"]);
    expect(o.employees.every((e) => e.appearance)).toBe(true);
    expect(queries.roles(db).map((r) => r.name)).toContain("マネジメント");
  });
});

describe("見た目", () => {
  it("前の版で保存した見た目も読め、触らずに編集しても見た目の変更にならない", () => {
    const { db, ctx } = setup();
    const id = hire(ctx, member());
    const old = {
      gender: "男性",
      style: "短髪",
      hairColor: "黒",
      eye: "青",
      skin: "標準",
      outfit: "シャツ",
      glasses: "あり",
      seed: 16,
      tone: { hair: "#2b2832", eye: "#3f74b8", skin: "#f2caa6" },
      spec: {},
    };
    const saved = JSON.stringify(old);
    db.prepare("UPDATE employees SET appearance = ? WHERE id = ?").run(saved, id);
    const before = emp(db, id);
    expect(before.appearance?.parts).toMatchObject({ style: "短髪", glasses: "四角", hair: "#2b2832" });
    editEmployee(ctx, id, { name: "佐藤 結", appearance: before.appearance ?? undefined, version: before.version });
    const stored = () =>
      (db.prepare("SELECT appearance FROM employees WHERE id = ?").get(id) as { appearance: string }).appearance;
    expect(stored()).toBe(saved);
    // 選び直すと、新しい形で保存する
    editEmployee(ctx, id, { appearance: look, version: emp(db, id).version });
    expect(JSON.parse(stored())).toEqual(look);
  });
});

describe("雇用と配置", () => {
  it("部署を作り、部長とメンバーを雇用して配属する。配置履歴と業務履歴に残る", () => {
    const { db, ctx } = setup();
    const d = createDepartment(ctx, { name: "宣伝部", domain: "商品の宣伝" });
    expect(queries.messages(db, d)[0]?.body).toContain("部屋ができました");
    const m = hire(
      ctx,
      member({ name: "高橋 美咲", handle: "misaki", position: "manager", departmentId: d, roleId: "" }),
    );
    expect(dept(db, d).managerId).toBe(m);
    expect(emp(db, m).roleName).toBe("マネジメント");
    const y = hire(ctx, member({ departmentId: d }));
    expect(dept(db, d).memberIds).toEqual([y]);
    expect(emp(db, y).assignments[0]).toMatchObject({ departmentName: "宣伝部", position: "member", endedAt: null });
    const h = searchHistory(db, { category: "personnel" }).items.map((i) => i.summary);
    expect(h).toContain("佐藤 結衣（@yui）を宣伝部に配属");
    expect(h).toContain("部署「宣伝部」を作成");
  });

  it("見た目のない雇用・役割の自由入力・使えないIDは断る", () => {
    const { ctx } = setup();
    expect(() => hire(ctx, member({ appearance: null }))).toThrow("見た目を作ってください");
    expect(() => hire(ctx, member({ roleId: "role_free" }))).toThrow("役割を「人事 › 役割」の一覧から選んでください");
    expect(() => hire(ctx, member({ roleId: "role_management" }))).toThrow("この役職では選べない役割です");
    expect(() => hire(ctx, member({ handle: "yui_1" }))).toThrow("「_」は使えません");
    expect(() => hire(ctx, member({ handle: "Yui" }))).toThrow("英小文字");
    expect(() => hire(ctx, member({ handle: "ceo" }))).toThrow("@ceo はCEOが使っています");
  });

  it("部長は一部署に一人。メンバーは15人まで", () => {
    const { ctx } = setup();
    const d = createDepartment(ctx, { name: "開発部", domain: "ツール" });
    hire(ctx, member({ handle: "boss", position: "manager", departmentId: d }));
    expect(() => hire(ctx, member({ handle: "boss2", position: "manager", departmentId: d }))).toThrow(
      "すでに部長がいます",
    );
    for (let i = 1; i <= 15; i++) hire(ctx, member({ handle: `m${i}`, departmentId: d }));
    expect(() => hire(ctx, member({ handle: "m16", departmentId: d }))).toThrow("メンバーは15人までです");
  });

  it("未配属の社員を部署に追加し、外すと未配属に戻る", () => {
    const { db, ctx } = setup();
    const d = createDepartment(ctx, { name: "調査部", domain: "市場" });
    const a = hire(ctx, member({ handle: "a" }));
    const b = hire(ctx, member({ handle: "b" }));
    assign(ctx, d, [a, b], dept(db, d).version);
    expect(dept(db, d).memberIds.sort()).toEqual([a, b].sort());
    expect(() => assign(ctx, d, [a], dept(db, d).version)).toThrow("すでに部署に配属されています");
    unassign(ctx, d, a, emp(db, a).version);
    expect(emp(db, a).departmentId).toBeNull();
    expect(emp(db, a).assignments[0]?.endedAt).not.toBeNull();
    // 古い版での操作は受け付けない
    expect(() => assign(ctx, d, [a], 1)).toThrow("すでに対応済みか");
  });
});

describe("プロジェクト進行中の人員変更", () => {
  it("進行中はメンバーを外せず、人員の追加依頼が対応中のときだけ追加できる", () => {
    const { db, ctx } = setup("sample");
    const d = org(db).departments[0];
    if (!d) throw new Error("部署がありません");
    const p = createProject(ctx, { title: "調査", body: "調べる", goal: "5観点", completionApproval: false });
    requestProject(ctx, p, d.id, 1);
    const ren = org(db).employees.find((e) => e.handle === "ren");
    if (!ren) throw new Error("ren がいません");
    expect(dept(db, d.id).removeBlock).toContain("進行中");
    expect(() => unassign(ctx, d.id, ren.id, ren.version)).toThrow("進行中");
    const x = hire(ctx, member({ handle: "x" }));
    expect(dept(db, d.id).addBlock).toContain("人員の追加を求められたときだけ");
    expect(() => assign(ctx, d.id, [x], dept(db, d.id).version)).toThrow("人員の追加を求められたときだけ");

    // 部長が人員の追加を依頼すると、対応中は追加できる。追加すると部長に知らせる
    const run = queries.activeRun(db, d.id);
    if (!run) throw new Error("回がありません");
    const manager = d.managerId as string;
    const req = createCeoRequest(ctx, {
      runId: run.id,
      departmentId: d.id,
      fromId: manager,
      kind: "staffing",
      title: "人員の追加：開発",
      body: "テスト担当が要ります",
      data: { role: "開発", roleId: "role_development", duties: "動作テスト", reason: "いない", steps: [3] },
    });
    // 追加する前に「追加を終える」は選べない
    const r0 = queries.requests(db, { id: req })[0];
    expect(() => decide(ctx, req, { decision: "approve", version: r0?.version ?? 0 })).toThrow(
      "まだメンバーを追加していません",
    );
    expect(dept(db, d.id).staffingOpen).toBe(true);
    assign(ctx, d.id, [x], dept(db, d.id).version);
    expect(
      db.prepare("SELECT body FROM manager_events WHERE kind = 'staff_added'").get() as { body: string },
    ).toMatchObject({ body: expect.stringContaining("@x（役割：調査）") });
    const r1 = queries.requests(db, { id: req })[0];
    decide(ctx, req, { decision: "approve", version: r1?.version ?? 0 });
    const done = queries.requests(db, { id: req })[0];
    expect(done?.status).toBe("approved");
    expect(done?.staffing?.added).toEqual([x]);
    expect(dept(db, d.id).staffingOpen).toBe(false);
    expect(dept(db, d.id).addBlock).toBeDefined();
  });

  it("雇用せずに進めるよう指示すると、部長に割り当て直しを求める", () => {
    const { db, ctx } = setup("sample");
    const d = org(db).departments[0];
    if (!d) throw new Error("部署がありません");
    const p = createProject(ctx, { title: "調査", body: "調べる", goal: "5観点", completionApproval: false });
    requestProject(ctx, p, d.id, 1);
    const run = queries.activeRun(db, d.id);
    const req = createCeoRequest(ctx, {
      runId: run?.id ?? "",
      departmentId: d.id,
      fromId: d.managerId as string,
      kind: "staffing",
      title: "人員の追加：開発",
      body: "",
      data: { role: "開発", roleId: null, duties: "実装", reason: "いない", steps: [2] },
    });
    decide(ctx, req, { decision: "proceed", comment: "葵さんに頼んでください", version: 1 });
    expect(queries.requests(db, { id: req })[0]?.status).toBe("answered");
    const ev = db.prepare("SELECT body FROM manager_events WHERE kind = 'staffing_declined'").get() as {
      body: string;
    };
    expect(ev.body).toContain("既存のメンバーに作業を割り当て直し");
  });
});

describe("人員の追加依頼（部長の道具）", () => {
  it("合う役割がいないステップは人員待ちにして依頼する。人員待ちのステップは依頼できず、重ねて依頼もできない", async () => {
    const plan = {
      summary: "テストしてまとめる。テスト担当がいないため人員の追加を依頼する",
      steps: [
        { title: "テスト", detail: "試す", assignee: "人員待ち", deliverable: "b.md", check_method: "全項目" },
        { title: "まとめ", detail: "まとめる", assignee: "@ren", deliverable: "a.md", check_method: "要点" },
      ],
    };
    const staff = { role: "レビュー", duties: "動作テストの担当", reason: "テストできる人がいない", steps: [1] };
    const { db, ctx, engine } = setup("sample", {
      "misaki-01": {
        actions: [
          { tool: "submit_plan", input: plan },
          { tool: "request_staff", input: staff },
          { tool: "request_staff", input: staff },
        ],
      },
      "misaki-02": { actions: [{ tool: "request_work", input: { step: 1, instruction: "試してください" } }] },
    });
    const d = org(db).departments[0];
    if (!d) throw new Error("部署がありません");
    const p = createProject(ctx, { title: "テスト", body: "試す", goal: "全項目", completionApproval: false });
    requestProject(ctx, p, d.id, 1);
    await engine.step();
    const results = (engine as unknown as { opts: { agent: TurnConnector } }).opts.agent.results;
    expect(results["misaki-01"]?.[0]).toMatch(/^OK submit_plan/);
    expect(results["misaki-01"]?.[1]).toMatch(/^OK request_staff/);
    expect(results["misaki-01"]?.[2]).toMatch(/^NG .*対応待ちの人員の追加依頼があります/);
    const req = queries.requests(db).find((r) => r.kind === "staffing");
    expect(req?.staffing).toMatchObject({ role: "レビュー", roleId: "role_review", steps: [1] });
    expect(req?.title).toBe("人員の追加：レビュー（ステップ1）");
    expect(dept(db, d.id).staffingOpen).toBe(true);
    const planReq = queries.requests(db).find((r) => r.kind === "plan_review");
    const steps = queries.project(db, p)?.run?.plan?.steps ?? [];
    expect(steps.map((s) => s.assigneeId === null)).toEqual([true, false]);
    // 計画を承認しても、人員待ちのステップは依頼できない
    decide(ctx, planReq?.id ?? "", { decision: "approve", version: planReq?.version ?? 0 });
    await engine.step();
    expect(results["misaki-02"]?.[0]).toMatch(/^NG .*人員待ち/);
  });
});

describe("編集と解雇、IDの再利用", () => {
  it("配属中は編集・解雇できず、未配属は編集できる。CEOと相談役は解雇できない", () => {
    const { db, ctx } = setup();
    const d = createDepartment(ctx, { name: "宣伝部", domain: "宣伝" });
    const y = hire(ctx, member({ departmentId: d }));
    expect(emp(db, y)).toMatchObject({ editable: false, dismissable: false });
    expect(() => editEmployee(ctx, y, { name: "結衣", version: emp(db, y).version })).toThrow("配属中");
    expect(() => dismiss(ctx, y, emp(db, y).version)).toThrow("配属中");
    unassign(ctx, d, y, emp(db, y).version);
    editEmployee(ctx, y, { skill: "字幕の表記に厳しい。", model: "sonnet", version: emp(db, y).version });
    expect(emp(db, y)).toMatchObject({ skill: "字幕の表記に厳しい。", skillVersion: 2, model: "sonnet" });
    editEmployee(ctx, y, { model: "fable", version: emp(db, y).version });
    expect(emp(db, y)).toMatchObject({ model: "fable" });
    expect(() => editEmployee(ctx, y, { model: "gpt", version: emp(db, y).version })).toThrow(/Fable・Opus/);
    const ceo = org(db).company.ceoId;
    expect(() => dismiss(ctx, ceo, emp(db, ceo).version)).toThrow("CEOは解雇できません");
    const adv = org(db).employees.find((e) => e.position === "advisor");
    if (!adv) throw new Error("相談役がいません");
    // 相談役は配属のまま編集できる（役割は変えられない）
    editEmployee(ctx, adv.id, { name: "久遠", version: adv.version });
    expect(emp(db, adv.id).name).toBe("久遠");
    expect(() => editEmployee(ctx, adv.id, { roleId: "role_research", version: emp(db, adv.id).version })).toThrow(
      "役割は変えられません",
    );
  });

  it("配属中の部長とメンバーでも、社員の権限だけは変えられる", () => {
    const { db, ctx } = setup();
    const d = createDepartment(ctx, { name: "宣伝部", domain: "宣伝" });
    const m = hire(ctx, member({ departmentId: d, handle: "boss", position: "manager", roleId: "role_management" }));
    editEmployee(ctx, m, { capabilities: ["web"], authorityNote: "Web検索は任せる", version: emp(db, m).version });
    expect(emp(db, m)).toMatchObject({ capabilities: ["web"], authorityNote: "Web検索は任せる" });
    const mem = hire(ctx, member({ departmentId: d, handle: "mem" }));
    editEmployee(ctx, mem, { capabilities: ["command", "x" as Capability], version: emp(db, mem).version });
    expect(emp(db, mem).capabilities).toEqual(["command"]);
    expect(() => editEmployee(ctx, m, { capabilities: [], name: "別の名前", version: emp(db, m).version })).toThrow(
      "配属中",
    );
  });

  it("解雇した社員のIDを使うと ID_n に付け替え、過去のメッセージは付け替えたIDで表示する", () => {
    const { db, ctx } = setup();
    const d = createDepartment(ctx, { name: "宣伝部", domain: "宣伝" });
    const y = hire(ctx, member({ departmentId: d }));
    postCeoMessage(ctx, d, "@yui 調べてください。");
    unassign(ctx, d, y, emp(db, y).version);
    dismiss(ctx, y, emp(db, y).version);
    expect(emp(db, y)).toMatchObject({ dismissed: true, originalHandle: "yui", editable: false });
    // 解雇済みは編集・メンションできない
    postCeoMessage(ctx, d, "@yui 聞こえますか");
    expect(queries.messages(db, d).at(-1)?.mentions).toEqual([]);

    expect(checkHandle(ctx, "yui")).toEqual({
      handle: "yui",
      reuse: { employeeId: y, name: "佐藤 結衣", newHandle: "yui_1" },
    });
    const y2 = hire(ctx, member({ name: "山田 結衣", handle: "yui" }));
    expect(emp(db, y).handle).toBe("yui_1");
    expect(emp(db, y).originalHandle).toBe("yui");
    expect(emp(db, y2).handle).toBe("yui");
    const bodies = queries.messages(db, d).map((m) => m.body);
    expect(bodies).toContain("@yui_1 調べてください。");
    // 解雇したあとに書かれた @yui は、その時点で誰も指していないので文字のまま
    expect(bodies).toContain("@yui 聞こえますか");
    // 2人目の解雇と再利用では、空いている最小の番号を使う
    dismiss(ctx, y2, emp(db, y2).version);
    hire(ctx, member({ name: "三人目", handle: "yui" }));
    expect(emp(db, y2).handle).toBe("yui_2");
    expect(searchHistory(db, { q: "yui" }).items.some((i) => i.summary.includes("付け替えました"))).toBe(true);
  });

  it("名前やIDを変えると、過去のメッセージと業務履歴の表示に反映する", () => {
    const { db, ctx } = setup();
    const d = createDepartment(ctx, { name: "宣伝部", domain: "宣伝" });
    const y = hire(ctx, member({ departmentId: d }));
    postCeoMessage(ctx, d, "@yui. 次の作業です");
    unassign(ctx, d, y, emp(db, y).version);
    editEmployee(ctx, y, { name: "佐藤 ゆい", handle: "yui-s", version: emp(db, y).version });
    expect(queries.messages(db, d).at(-1)?.body).toBe("@yui-s. 次の作業です");
    const h = searchHistory(db, { category: "personnel" }).items.map((i) => i.summary);
    expect(h).toContain("佐藤 ゆい（@yui-s）を宣伝部に配属");
    // 新しい名前でも古い名前の記録を探せる
    expect(searchHistory(db, { q: "ゆい" }).items.length).toBeGreaterThan(1);
  });

  it("会社情報でCEOの名前とIDを変える", () => {
    const { db, ctx } = setup();
    const d = createDepartment(ctx, { name: "宣伝部", domain: "宣伝" });
    postCeoMessage(ctx, d, "@ceo への連絡の例");
    updateCompany(ctx, { name: "山田商事", ceoName: "山田 太郎", ceoHandle: "yamada", version: 1 });
    expect(org(db).company).toMatchObject({ name: "山田商事", version: 2 });
    expect(emp(db, org(db).company.ceoId)).toMatchObject({ name: "山田 太郎", handle: "yamada" });
    expect(queries.messages(db, d).at(-1)?.body).toBe("@yamada への連絡の例");
    expect(() => updateCompany(ctx, { name: "x", ceoName: "y", ceoHandle: "z", version: 1 })).toThrow(
      "すでに対応済みか",
    );
  });
});

describe("部署の解体", () => {
  it("進行中のプロジェクトがあると解体できない", () => {
    const { db, ctx } = setup("sample");
    const d = org(db).departments[0];
    if (!d) throw new Error("部署がありません");
    const p = createProject(ctx, { title: "調査", body: "調べる", goal: "5観点", completionApproval: false });
    requestProject(ctx, p, d.id, 1);
    expect(dept(db, d.id).dissolveBlock).toContain("進行中");
    expect(() => dissolveDepartment(ctx, d.id, d.name, dept(db, d.id).version)).toThrow("進行中");
  });

  it("部署名を入力して解体すると、全員が未配属になり、資料は「旧〇〇部」に移り、部屋は読み取り専用で残る", () => {
    const { db, ctx } = setup("sample");
    const d = org(db).departments[0];
    if (!d) throw new Error("部署がありません");
    postCeoMessage(ctx, d.id, "@misaki 来週の予定です");
    db.prepare(
      "INSERT INTO documents (id, department_id, title, kind) VALUES ('doc_1', ?, '表現ルール', 'reference')",
    ).run(d.id);
    expect(() => dissolveDepartment(ctx, d.id, "企画", d.version)).toThrow("部署名を正しく入力してください");
    dissolveDepartment(ctx, d.id, "企画部", d.version);
    const after = dept(db, d.id);
    expect(after).toMatchObject({ dissolved: true, managerId: null, memberIds: [] });
    expect(org(db).employees.filter((e) => e.position === "member" || e.position === "manager")).toSatisfy((es) =>
      (es as { departmentId: string | null }[]).every((e) => e.departmentId === null),
    );
    expect(db.prepare("SELECT department_id, folder FROM documents WHERE id = 'doc_1'").get()).toEqual({
      department_id: null,
      folder: "旧企画部",
    });
    // 部屋は残り、送信はできない
    expect(queries.messages(db, d.id).map((m) => m.body)).toContain("@misaki 来週の予定です");
    expect(() => postCeoMessage(ctx, d.id, "こんにちは")).toThrow("読み取り専用");
    expect(searchHistory(db, { departmentId: d.id }).items[0]?.departmentName).toBe("解体した企画部");
    // 未配属になった部長は、別の部署の部長に任命できる
    const d2 = createDepartment(ctx, { name: "新企画部", domain: "企画", managerId: d.managerId });
    expect(dept(db, d2).managerId).toBe(d.managerId);
  });

  it("解体・解雇・完了したプロジェクトの削除はPCでだけ行う", () => {
    const { db, ctx } = setup("sample");
    const phone = { ...ctx, device: "スマホ" };
    const d = org(db).departments[0];
    if (!d) throw new Error("部署がありません");
    expect(() => dissolveDepartment(phone, d.id, d.name, d.version)).toThrow("PCで行います");
    const x = hire(ctx, member({ handle: "x" }));
    expect(() => dismiss(phone, x, emp(db, x).version)).toThrow("PCで行います");
  });
});

describe("プロジェクトの削除", () => {
  it("完了・中止したプロジェクトは一覧から除き、業務履歴には名前を残す。進行中は削除できない", () => {
    const { db, ctx } = setup("sample");
    const d = org(db).departments[0];
    if (!d) throw new Error("部署がありません");
    const p = createProject(ctx, { title: "月次の調査", body: "調べる", goal: "5観点", completionApproval: false });
    requestProject(ctx, p, d.id, 1);
    expect(() => deleteProject(ctx, p, queries.project(db, p)?.version)).toThrow("先に中止してください");
    db.prepare("UPDATE projects SET status = 'cancelled' WHERE id = ?").run(p);
    db.prepare("UPDATE project_runs SET phase = 'cancelled' WHERE project_id = ?").run(p);
    expect(() => deleteProject({ ...ctx, device: "スマホ" }, p, queries.project(db, p)?.version)).toThrow(
      "PCで行います",
    );
    deleteProject(ctx, p, queries.project(db, p)?.version);
    expect(queries.projects(db)).toEqual([]);
    expect(queries.project(db, p)).toBeUndefined();
    expect(searchHistory(db, { projectId: p }).items[0]?.projectTitle).toBe("月次の調査");
  });
});

describe("役割", () => {
  it("役割を作り、共通スキルを変えると版が上がる。使っている社員がいる役割と役職の役割は削除できない", () => {
    const { db, ctx } = setup();
    const r = createRole(ctx, { name: "翻訳", model: "sonnet", effort: "medium", skill: "# 翻訳\n自然な英語にする" });
    expect(queries.role(db, r)).toMatchObject({ name: "翻訳", skillVersion: 1, position: "member" });
    expect(() => createRole(ctx, { name: "翻訳", model: null, effort: null, skill: "x" })).toThrow("すでにあります");
    updateRole(ctx, r, {
      name: "翻訳",
      model: "sonnet",
      effort: "medium",
      skill: "# 翻訳\n固有名詞は表現ルールに従う",
      version: 1,
    });
    const detail = queries.role(db, r);
    expect(detail?.skillVersion).toBe(2);
    expect(detail?.versions.map((v) => v.version)).toEqual([2, 1]);
    const t = hire(ctx, member({ roleId: r, handle: "t" }));
    expect(emp(db, t).roleSkillVersion).toBe(2);
    expect(queries.roles(db).find((x) => x.id === r)?.deleteBlock).toContain("使っている社員");
    expect(() => deleteRole(ctx, r, 2)).toThrow("使っている社員");
    expect(() => deleteRole(ctx, "role_management", 1)).toThrow("役職に対応する役割");
    dismiss(ctx, t, emp(db, t).version);
    deleteRole(ctx, r, queries.role(db, r)?.version);
    expect(queries.roles(db).some((x) => x.id === r)).toBe(false);
    // 解雇済みの社員の表示には、削除した役割の名前が残る
    expect(emp(db, t).roleName).toBe("翻訳");
  });

  it("CEOが編集した組み込みの役割の共通スキルは、AIDCの更新で上書きしない", () => {
    const { db, ctx } = setup();
    const before = queries.role(db, "role_research");
    updateRole(ctx, "role_research", {
      name: "調査",
      model: "haiku",
      effort: "low",
      skill: "# 調査\n独自の進め方",
      version: before?.version ?? 0,
    });
    db.prepare("UPDATE role_skills SET body = 'old' WHERE role_id = 'role_research' AND version = 1").run();
    syncBuiltinSkills(db);
    expect(queries.role(db, "role_research")?.skill).toBe("# 調査\n独自の進め方");
  });

  it("編集していない組み込みの共通スキルは、AIDCの更新で新しい版になる", () => {
    const { db } = setup();
    // 前の版のAIDCが入れた部長の共通スキル（両立しない条件の相談がない）
    db.prepare("UPDATE role_skills SET body = '# マネジメント（旧版）' WHERE role_id = 'role_management'").run();
    const before = queries.role(db, "role_management")?.skillVersion ?? 0;
    syncBuiltinSkills(db);
    const after = queries.role(db, "role_management");
    expect(after?.skillVersion).toBe(before + 1);
    expect(after?.skill).toContain("両立しないもの");
    expect(after?.skill).toContain("完了を報告する前に");
  });

  it("組み込みの共通スキルは道具の使い方を持たず、AIDCでの動き方は共通スキルを消しても指示文で伝わる（M13 段階D）", () => {
    const { db } = setup("sample");
    const tools =
      /submit_report|report_blocker|request_permission|request_work|submit_plan|carry_over|review_work|complete_step/;
    for (const r of db.prepare("SELECT body FROM role_skills").all() as { body: string }[]) {
      expect(r.body).not.toMatch(tools);
    }
    const ids = (h: string) =>
      db.prepare("SELECT id, department_id FROM employees WHERE handle = ?").get(h) as {
        id: string;
        department_id: string;
      };
    // 共通スキルを空にしても、指示文だけで報告・申請・手詰まりの報告と、計画・依頼・確認ができる
    db.prepare("UPDATE role_skills SET body = ''").run();
    const ren = ids("ren");
    const member = memberSystem(db, ren.id, ren.department_id).text;
    for (const t of ["submit_report", "report_blocker", "request_permission", "read_document", "取り決め"]) {
      expect(member).toContain(t);
    }
    // サーバーを通して2人がつながる成果の確かめ方（Q109、v0.139）
    expect(member).toContain("people: 2");
    expect(member).toContain("2人では確かめていないことを報告に書きます");
    const misaki = ids("misaki");
    const manager = managerSystem(db, misaki.id, misaki.department_id).text;
    for (const t of [
      "submit_plan",
      "carry_over",
      "request_work",
      "review_work",
      "complete_step",
      "request_staff",
      "request_decision",
      "report_completion",
      "report_cancellation",
    ]) {
      expect(manager).toContain(t);
    }
    // 長い資料は要る節だけを読み、増えていく資料は場面・機能ごとに分ける（Q006、v0.121）
    for (const text of [member, manager]) {
      expect(text).toContain("要る節だけを行の範囲を決めて読みます");
      expect(text).toContain("場面・機能ごとのファイルに分けて作");
    }
    expect(manager).toContain("読む所（ファイルと見出し）を依頼文に書きます");
  });
});

describe("実行記録", () => {
  it("共通スキルと個別スキルの両方の版を残す", async () => {
    const { db, ctx, engine } = setup("sample", {
      "misaki-01": { result: "受け取りました" },
    });
    const d = org(db).departments[0];
    if (!d) throw new Error("部署がありません");
    const p = createProject(ctx, { title: "調査", body: "調べる", goal: "5観点", completionApproval: false });
    requestProject(ctx, p, d.id, 1);
    await engine.step();
    expect(
      db.prepare("SELECT role_skill_version AS r, personal_skill_version AS p FROM agent_runs").get(),
    ).toMatchObject({ r: expect.any(Number), p: 1 });
  });

  it("続けた会話の料金は会話の通算で届くため、前の回の分を引いて1回ごとの料金を残す", async () => {
    const { db, ctx, engine } = setup("sample", {
      "misaki-01": { result: "受け取りました", costUsd: 0.2 },
      "misaki-02": { result: "承知しました", costUsd: 0.5 },
    });
    const d = org(db).departments[0];
    if (!d) throw new Error("部署がありません");
    const p = createProject(ctx, { title: "調査", body: "調べる", goal: "5観点", completionApproval: false });
    requestProject(ctx, p, d.id, 1);
    await engine.step();
    postCeoMessage(ctx, d.id, "対象は新人向けでお願いします");
    await engine.step();
    const runs = db.prepare("SELECT session_id, cost_usd FROM agent_runs ORDER BY started_at, rowid").all() as {
      session_id: string;
      cost_usd: number;
    }[];
    expect(runs).toHaveLength(2);
    expect(runs[1]?.session_id).toBe(runs[0]?.session_id);
    expect(runs.map((r) => Math.round(r.cost_usd * 1000) / 1000)).toEqual([0.2, 0.3]);
  });
});

describe("権限の付け方（Q121）", () => {
  it("雇用のとき、書かれていなければ3つを持たせる。アプリ全体で止めているものは除く。GitHub は同じリポジトリで高いほうだけ", () => {
    const { db, ctx } = setup();
    const boss = hire(ctx, member({ handle: "boss", position: "manager", roleId: "role_management" }));
    expect(emp(db, boss).capabilities).toEqual(["web", "command", "browser"]);
    updateSettings(ctx, { values: { "access.capabilities": "web,browser" }, version: 0 });
    expect(emp(db, hire(ctx, member({ handle: "a" }))).capabilities).toEqual(["web", "browser"]);
    const b = hire(ctx, member({ handle: "b", capabilities: ["github:o/r:read", "web", "github:o/r:main"] }));
    expect(emp(db, b).capabilities).toEqual(["web", "github:o/r:main"]);
    expect(emp(db, hire(ctx, member({ handle: "c", capabilities: [] }))).capabilities).toEqual([]);
  });

  it("部署の一覧からまとめて変える。ほかの場所で先に変えられていれば、だれの分も保存しない", () => {
    const { db, ctx } = setup();
    const d = createDepartment(ctx, { name: "開発部", domain: "開発" });
    const boss = hire(ctx, member({ departmentId: d, handle: "boss", position: "manager", roleId: "role_management" }));
    const mem = hire(ctx, member({ departmentId: d, handle: "mem" }));
    const out = hire(ctx, member({ handle: "out" }));
    const all: Capability[] = ["web", "command", "browser", "ultracode"];
    const people = () => [boss, mem].map((id) => ({ id, version: emp(db, id).version, capabilities: all }));
    const old = people();
    setDepartmentCapabilities(ctx, d, { people: old });
    expect([boss, mem].map((id) => emp(db, id).capabilities)).toEqual([all, all]);
    expect(searchHistory(db, { q: "社員の権限を変更（追加 UltraCode）" }).items).toHaveLength(2);
    // 変わらなければ版も履歴も増やさない
    const same = emp(db, boss).version;
    setDepartmentCapabilities(ctx, d, { people: people() });
    expect(emp(db, boss).version).toBe(same);
    editEmployee(ctx, mem, { capabilities: ["web"], version: emp(db, mem).version });
    const mixed = [
      { id: boss, version: emp(db, boss).version, capabilities: [] },
      { id: mem, version: old[1]?.version ?? 0, capabilities: all },
    ];
    expect(() => setDepartmentCapabilities(ctx, d, { people: mixed })).toThrow();
    expect([boss, mem].map((id) => emp(db, id).capabilities)).toEqual([all, ["web"]]);
    expect(() =>
      setDepartmentCapabilities(ctx, d, { people: [{ id: out, version: emp(db, out).version, capabilities: all }] }),
    ).toThrow("この部署の社員ではありません");
  });

  it("権限は社員についていく。配属と合わせて変えられ、部長がいない部署には前の部長を示す", () => {
    const { db, ctx } = setup();
    const d = createDepartment(ctx, { name: "開発部", domain: "開発" });
    expect(dept(db, d).previousManagerId).toBeUndefined();
    const boss = hire(
      ctx,
      member({
        departmentId: d,
        handle: "boss",
        position: "manager",
        roleId: "role_management",
        capabilities: ["web", "ultracode", "command"],
      }),
    );
    const mem = hire(ctx, member({ handle: "mem", capabilities: ["web"] }));
    expect(dept(db, d).previousManagerId).toBeUndefined();
    unassign(ctx, d, boss, emp(db, boss).version);
    expect(dept(db, d).previousManagerId).toBe(boss);
    expect(emp(db, boss).capabilities).toEqual(["web", "ultracode", "command"]);
    const next = hire(ctx, member({ handle: "next", position: "manager", roleId: "role_management" }));
    assign(ctx, d, [next, mem], dept(db, d).version, { [next]: emp(db, boss).capabilities });
    expect(emp(db, next).capabilities).toEqual(["web", "ultracode", "command"]);
    expect(emp(db, mem).capabilities).toEqual(["web"]);
    expect(dept(db, d).previousManagerId).toBeUndefined();
    const other = createDepartment(ctx, {
      name: "新規部",
      domain: "新規",
      managerId: boss,
      managerCapabilities: ["web"],
    });
    expect(dept(db, other).managerId).toBe(boss);
    expect(emp(db, boss).capabilities).toEqual(["web"]);
  });
});

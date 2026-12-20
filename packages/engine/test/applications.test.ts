import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
import { createProject, decide, decideRequest, Engine, queries, requestProject } from "../src/index.ts";
import { applicationsIn } from "../src/library.ts";
import type { ToolCheck } from "../src/mac-tools.ts";
import { approvedServices, packageHosts } from "../src/permissions.ts";
import { settingValue } from "../src/setting-values.ts";
import { settingsOf, updateSettings } from "../src/settings.ts";
import { type Turn, TurnConnector } from "./turns.ts";

// この Mac への導入と、置き場の追加の申請（M15 段階B、Q118）

const PLAN = {
  tool: "submit_plan",
  input: {
    summary: "作ります。",
    steps: [{ title: "作る", detail: "作る", assignee: "@ren", deliverable: "r.md", check_method: "見る" }],
  },
};
const REQ = { tool: "request_work", input: { step: 1, instruction: "作ってください" } };
const BLOCKED = {
  tool: "report_blocker",
  input: { reason: "go が無い", impact: "作れない", options: ["入れてもらう"] },
};
const REPORT = [
  { write: "r.md", content: "# 結果\n" },
  { tool: "submit_report", input: { summary: "できました", files: ["r.md"] } },
];
const GO = {
  tool: "submit_application",
  input: {
    type: "install",
    service: "Go 1.23 以上",
    purpose: "ステップ1で使う",
    command: "go",
    how: "brew install go",
  },
};
const registry = (input: Record<string, unknown>) => ({
  tool: "submit_application",
  input: { type: "registry", purpose: "部品を取る", ...input },
});

async function setup(turns: Record<string, Turn>, o: { caps?: string; checks?: ToolCheck[] } = {}) {
  const store = openStore(":memory:");
  const agent = new TurnConnector(turns);
  const asked: string[] = [];
  const checks = [...(o.checks ?? [])];
  const engine = new Engine({
    seed: "sample",
    store,
    agent,
    dataDir: mkdtempSync(join(tmpdir(), "aidc-app-")),
    replayScenario: "t",
    manual: true,
    checkTool: async (command) => {
      asked.push(command);
      return checks.shift() ?? { found: false, problem: `「${command}」が見つかりません` };
    },
  });
  const { db } = store;
  const ctx = engine.ctx;
  // 置き場の通信先を確かめるため、いまの柵にする（広い柵ではすべての通信先に通信できる。Q124）
  updateSettings(ctx, {
    values: { "access.capabilities": o.caps ?? "web,command,browser,packages", "access.fence": "standard" },
    version: 0,
  });
  const dept = queries.org(db).departments[0];
  if (!dept) throw new Error("部署がありません");
  db.prepare("UPDATE employees SET capabilities = ? WHERE department_id = ?").run(
    JSON.stringify(["web", "command", "packages"]),
    dept.id,
  );
  const pid = createProject(ctx, { title: "道具", body: "作る", goal: "動く", completionApproval: false });
  requestProject(ctx, pid, dept.id, 1);
  await engine.step();
  const plan = queries.requests(db).find((r) => r.kind === "plan_review");
  if (plan) decide(ctx, plan.id, { decision: "approve", version: plan.version });
  const open = () => {
    const r = queries.requests(db).find((x) => x.kind === "application" && x.status === "open");
    if (!r) throw new Error("申請がありません");
    return r;
  };
  const last = (key: string) => agent.requests.find((r) => r.replayKey === `t/${key}`);
  return { agent, engine, db, ctx, dept, pid, open, last, asked };
}

describe("この Mac への導入", () => {
  it("手詰まりを受けて部長が申請し、CEO が「入れた」を押すと AIDC が確かめ、作業が続きから進む", async () => {
    const t = await setup(
      {
        "misaki-01": { actions: [PLAN] },
        "misaki-02": { actions: [REQ] },
        "ren-01": { actions: [BLOCKED] },
        "misaki-03": { actions: [GO, GO] },
        "misaki-04": { actions: [REQ] },
        "ren-02": { actions: REPORT },
      },
      {
        // 申請のとき（2回）・1回目の「入れた」ではまだ無く、2回目で見つかる
        checks: [
          { found: false },
          { found: false },
          { found: false, problem: "「go」が見つかりません" },
          { found: true, path: "/opt/homebrew/bin/go", version: "go version go1.25 darwin/arm64" },
        ],
      },
    );
    for (let i = 0; i < 3; i++) await t.engine.step();
    expect(t.agent.results["misaki-03"]?.[0]).toMatch(/^OK .*この Mac への導入を申請しました/);
    expect(t.agent.results["misaki-03"]?.[1]).toMatch(/^NG .*すでに出しています/);
    const a = t.open();
    expect(a.title).toBe("この Mac への導入：Go 1.23 以上");
    expect(a.application).toMatchObject({ type: "install", install: { command: "go", how: "brew install go" } });

    // まだ入っていなければ、理由を示して申請を開いたままにする
    await expect(decideRequest(t.ctx, a.id, { decision: "approve", version: a.version })).rejects.toThrow(
      /見つかりません/,
    );
    expect(t.open().version).toBe(a.version);
    // 確かめずに承認する道はない
    expect(() => decide(t.ctx, a.id, { decision: "approve", version: a.version })).toThrow(/確かめられません/);

    await decideRequest(t.ctx, a.id, { decision: "approve", version: a.version });
    expect(t.asked).toEqual(["go", "go", "go", "go"]);
    await t.engine.step();
    expect(t.last("misaki-04")?.prompt).toMatch(
      /「Go 1.23 以上」がこの Mac に入り、AIDC が確かめました（go version go1.25/,
    );
    await t.engine.step();
    // 同じステップの前の会話を続ける
    expect(t.last("ren-02")?.sessionId).toBe(t.last("ren-01")?.newSessionId);
    // 申請書は資料室に残り、プロジェクトが終わっても期限切れにならない。外部サービスの閲覧の許可にはならない
    expect(applicationsIn(t.db, t.dept.id)[0]).toMatchObject({
      type: "install",
      service: "Go 1.23 以上",
      expired: false,
    });
    expect(approvedServices(t.db, queries.project(t.db, t.pid)?.run?.id ?? "")).toEqual([]);
    expect(queries.accessDestinations(t.db)).toEqual([]);
  });

  it("すでに入っていれば申請させず、版が古いときだけ upgrade で申請できる。コマンドの名前以外は受け付けない", async () => {
    const t = await setup(
      {
        "misaki-01": {
          actions: [
            GO,
            { ...GO, input: { ...GO.input, upgrade: true } },
            { ...GO, input: { ...GO.input, service: "別", command: "go version; rm -rf /" } },
            { ...GO, input: { type: "install", service: "Go", purpose: "使う" } },
          ],
        },
      },
      { checks: [{ found: true, path: "/opt/homebrew/bin/go", version: "go version go1.20" }] },
    );
    const out = t.agent.results["misaki-01"] ?? [];
    expect(out[0]).toMatch(/^NG .*入っています（go version go1.20、\/opt\/homebrew\/bin\/go）/);
    expect(out[1]).toMatch(/^OK /);
    expect(out[2]).toMatch(/^NG .*コマンドの名前だけ/);
    expect(out[3]).toMatch(/^NG .*必須項目が足りません：command.*how/);
  });

  it("差し戻すと理由が部長に届く。確かめは動かさない", async () => {
    const t = await setup({
      "misaki-01": { actions: [PLAN, GO] },
      "misaki-02": { actions: [] },
      "misaki-03": { actions: [] },
    });
    const a = t.open();
    await decideRequest(t.ctx, a.id, { decision: "return", comment: "Node で作ってください", version: a.version });
    expect(t.asked).toEqual(["go"]);
    // 出来事は1件ずつ届く（計画の承認、差し戻しの順）
    await t.engine.step();
    await t.engine.step();
    expect(t.last("misaki-03")?.prompt).toMatch(
      /この Mac への導入の申請「Go 1.23 以上」を差し戻しました。指摘：Node で作って/,
    );
  });
});

describe("置き場の追加", () => {
  it("場所を足すと、次の作業から通信でき、設定で外すと戻る。承認は PC でだけ行う", async () => {
    const t = await setup({
      "misaki-01": {
        actions: [PLAN, registry({ domains: ["https://Storage.googleapis.com/chrome", "registry.npmjs.org"] })],
      },
      "misaki-02": { actions: [REQ] },
      "misaki-03": { actions: [] },
      "ren-01": { actions: REPORT },
    });
    const a = t.open();
    expect(a.application).toMatchObject({ type: "registry", domains: ["storage.googleapis.com"] });
    await expect(
      decideRequest({ ...t.ctx, device: "スマホ" }, a.id, { decision: "approve", version: a.version }),
    ).rejects.toThrow(/PCで行います/);
    expect(settingValue(t.db, "access.packageHosts")).toBe("");

    await decideRequest(t.ctx, a.id, { decision: "approve", version: a.version });
    expect(settingValue(t.db, "access.packageHosts")).toBe("storage.googleapis.com");
    // 設定の変更の記録にも残る
    expect(t.db.prepare("SELECT value FROM settings_history WHERE key = 'access.packageHosts'").all()).toHaveLength(1);
    for (let i = 0; i < 3; i++) await t.engine.step();
    const run = t.last("ren-01");
    expect(run?.network?.allowedDomains).toEqual(
      expect.arrayContaining(["registry.npmjs.org", "pypi.org", "storage.googleapis.com"]),
    );
    expect(run?.prompt).toMatch(/次の場所とも通信できます：storage.googleapis.com/);
    // 道具を探す場所は、利用者のシェルと同じものを渡す
    expect(run?.env?.PATH?.split(":")).toContain("/usr/bin");
    // 閲覧（WebFetch）の許可にはならない
    expect(run?.allowedTools?.join(",")).not.toMatch(/WebFetch\(domain:storage/);
    updateSettings(t.ctx, { values: { "access.packageHosts": "" }, version: settingsOf(t.db).version });
    expect(packageHosts(t.db)).not.toContain("storage.googleapis.com");
  });

  it("言語で足すと、その言語だけを選び足す", async () => {
    const t = await setup({ "misaki-01": { actions: [PLAN, registry({ language: "go" })] } });
    const a = t.open();
    expect(a.title).toBe("置き場の追加：Goのライブラリ");
    await decideRequest(t.ctx, a.id, { decision: "approve", version: a.version });
    expect(settingValue(t.db, "access.packages")).toBe("js,python,go");
    expect(settingValue(t.db, "access.packageHosts")).toBe("");
  });

  it("まとめての指定・IP アドレス・この Mac・すでに通信できる場所は受け付けない", async () => {
    const t = await setup({
      "misaki-01": {
        actions: [
          registry({ domains: ["*.googleapis.com"] }),
          registry({ domains: ["10.0.0.1"] }),
          registry({ domains: ["localhost"] }),
          registry({ domains: ["pypi.org"] }),
          registry({ language: "js" }),
          registry({}),
        ],
      },
    });
    const out = t.agent.results["misaki-01"] ?? [];
    for (const i of [0, 1, 2]) expect(out[i]).toMatch(/^NG .*場所の名前が正しくありません/);
    expect(out[3]).toMatch(/すでに通信できる場所/);
    expect(out[4]).toMatch(/すでに選ばれています/);
    expect(out[5]).toMatch(/必須項目が足りません：language/);
    expect(() => updateSettings(t.ctx, { values: { "access.packageHosts": "*.example.com" }, version: 1 })).toThrow(
      /場所の名前が正しくありません/,
    );
  });

  it("アプリ全体でライブラリの取得を止めているときは、申請を受け付けない", async () => {
    const t = await setup(
      { "misaki-01": { actions: [registry({ domains: ["cdn.example.com"] })] } },
      { caps: "web,command,browser" },
    );
    expect(t.agent.results["misaki-01"]?.[0]).toMatch(/^NG .*アプリ全体で止めている/);
  });
});

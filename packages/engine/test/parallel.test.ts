import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
import { createProject, decide, Engine, queries, requestProject } from "../src/index.ts";
import { type Action, type Turn, TurnConnector } from "./turns.ts";

// 部署の中での並列作業（要件 Q115、開発計画 M13 段階A）。依存のある計画書で、部長が依頼できるステップを
// まとめて依頼し、届いた順に確かめ、統合と試験を経て完了するまでを、台本どおりに道具を呼んで確かめる。
// ここでは manual で1件ずつ動かし、道具の受け答えを確かめる。同時に動かすのは concurrent.test.ts（段階B）。

function setup(turns: Record<string, Action[]>) {
  const store = openStore(":memory:");
  const agent = new TurnConnector(
    Object.fromEntries(Object.entries(turns).map(([k, actions]): [string, Turn] => [k, { actions }])),
  );
  const engine = new Engine({
    seed: "sample",
    store,
    agent,
    dataDir: mkdtempSync(join(tmpdir(), "aidc-parallel-")),
    replayScenario: "t",
    manual: true,
  });
  const db = store.db;
  const dept = queries.org(db).departments[0];
  if (!dept) throw new Error("部署がありません");
  const pid = createProject(engine.ctx, {
    title: "小さなWebアプリ",
    body: "3つに分けて作る",
    goal: "動く",
    completionApproval: false,
  });
  requestProject(engine.ctx, pid, dept.id, 1);
  const approvePlan = () => {
    const req = queries.requests(db).find((r) => r.kind === "plan_review" && r.status === "open");
    if (!req) throw new Error("計画の確認依頼がありません");
    decide(engine.ctx, req.id, { decision: "approve", version: req.version });
  };
  const steps = () => queries.project(db, pid)?.run?.plan?.steps ?? [];
  const promptOf = (key: string) => agent.requests.find((r) => r.replayKey?.endsWith(`/${key}`))?.prompt ?? "";
  return { db, engine, agent, pid, deptId: dept.id, approvePlan, steps, promptOf };
}

const step = (title: string, assignee: string, extra: Record<string, unknown> = {}) => ({
  title,
  detail: `${title}を行う`,
  assignee,
  deliverable: `${title}.md`,
  check_method: "内容を確かめる",
  ...extra,
});
const report = (file: string): Action[] => [
  { write: file, content: `# ${file}\n` },
  { tool: "submit_report", input: { summary: "できました", files: [file] } },
];
const accept = (n: number): Action[] => [
  { tool: "review_work", input: { step: n, decision: "accept", comment: "確かめました" } },
  { tool: "complete_step", input: { step: n, summary: "終えました" } },
];

describe("部署の中での並列作業（段階A 依存のある計画書）", () => {
  it("設計のあとに計画を変え、3件をまとめて依頼し、届いた順に確かめて統合と試験を経て完了する", async () => {
    const t = setup({
      "misaki-01": [
        // 自分以降のステップを after に書くと断られる
        {
          tool: "submit_plan",
          input: { summary: "x", steps: [step("設計", "@ren"), step("開発", "@aoi", { after: [2] })] },
        },
        // まず設計までを確かにする（分けたあとは設計の成果で決める）
        {
          tool: "submit_plan",
          input: {
            summary: "設計で分け方を決めてから並列にします。",
            steps: [step("設計", "@ren"), step("開発", "@aoi")],
          },
        },
      ],
      "misaki-02": [
        { tool: "request_work", input: { step: 1, instruction: "分け方の案と境界の取り決めを design.md に" } },
      ],
      "ren-01": report("design.md"),
      "misaki-03": [
        ...accept(1),
        {
          tool: "submit_plan",
          input: {
            summary: "設計の分け方に沿って3つを同時に作り、統合して試験します。時間を縮めるために並列にします。",
            steps: [
              { ...step("設計", "@ren"), carry_over: 1 },
              step("画面", "@ren", { after: [1], area: "src/ui/" }),
              step("保存", "@aoi", { after: [1], area: "src/store/" }),
              step("試験の手順", "@yamato", { after: [1], area: "tests/" }),
              step("統合", "@ren", { after: [2, 3], area: "src/" }),
              step("試験", "@yamato", { after: [4, 5] }),
            ],
          },
        },
      ],
      "misaki-04": [
        // 統合は画面と保存のあと。まだ依頼できない
        { tool: "request_work", input: { step: 5, instruction: "統合して" } },
        { tool: "request_work", input: { step: 2, instruction: "画面を src/ui/ に" } },
        { tool: "request_work", input: { step: 3, instruction: "保存を src/store/ に" } },
        { tool: "request_work", input: { step: 4, instruction: "試験の手順を tests/ に" } },
      ],
      "ren-02": report("ui.md"),
      "misaki-05": accept(2),
      "aoi-01": report("store.md"),
      "misaki-06": [...accept(3), { tool: "request_work", input: { step: 5, instruction: "画面と保存をつないで" } }],
      "yamato-01": report("tests.md"),
      "misaki-07": accept(4),
      "ren-03": report("merged.md"),
      "misaki-08": [...accept(5), { tool: "request_work", input: { step: 6, instruction: "tests/ の手順で試験して" } }],
      "yamato-02": report("result.md"),
      "misaki-09": [
        ...accept(6),
        { tool: "report_completion", input: { summary: "完成", assessment: "動く：満たす", record: "# 実績書" } },
      ],
    });
    const { engine, agent } = t;

    await engine.step();
    expect(agent.results["misaki-01"]?.[0]).toMatch(/^NG .*ステップ2の after に、自分以降のステップ2/);
    expect(agent.results["misaki-01"]?.[1]).toMatch(/^OK/);
    // これまでどおりの順の計画書（after を省く）は、1つ前のステップのあと
    expect(t.steps().map((s) => s.after)).toEqual([[], [1]]);
    t.approvePlan();

    await engine.step(); // 部長：設計を依頼
    await engine.step(); // @ren：設計
    await engine.step(); // 部長：設計を受理し、計画を変える
    expect(agent.results["misaki-03"]?.[2]).toMatch(/^OK/);
    // CEOへの知らせは確認のお願いだけ。概要とステップは計画書で読む（v0.133）
    const msgs = queries.messages(t.db, t.deptId);
    expect(msgs.at(-1)?.body).toBe("@ceo 計画を変更したいので、計画書（第2版）を出し直しました。確認をお願いします。");
    t.approvePlan();
    expect(t.steps().map((s) => [s.seq, s.after, s.area, s.status])).toEqual([
      [1, [], "", "done"],
      [2, [1], "src/ui/", "pending"],
      [3, [1], "src/store/", "pending"],
      [4, [1], "tests/", "pending"],
      [5, [2, 3], "src/", "pending"],
      [6, [4, 5], "", "pending"],
    ]);

    await engine.step(); // 部長：始められる3件をまとめて依頼
    const p4 = t.promptOf("misaki-04");
    expect(p4).toMatch(/5\. 統合（@ren）未着手・ステップ2・3のあと/);
    expect(p4).toMatch(
      /いま依頼できるステップ：ステップ2「画面」（@ren）、ステップ3「保存」（@aoi）、ステップ4「試験の手順」（@yamato）/,
    );
    const r4 = agent.results["misaki-04"] ?? [];
    expect(r4[0]).toMatch(
      /^NG .*ステップ2「画面」・ステップ3「保存」が終わっていないため、そのあとに行うステップ5はまだ依頼できません/,
    );
    expect(r4[1]).toMatch(
      /ほかに依頼できるステップ（ステップ3「保存」（@aoi）、ステップ4「試験の手順」（@yamato））があります。続けて request_work で依頼/,
    );
    expect(r4[2]).toMatch(/ほかに依頼できるステップ（ステップ4「試験の手順」（@yamato））/);
    expect(r4[3]).toMatch(/報告が届いたらお知らせします。今回の作業はここで終えてください。$/);
    expect(
      t
        .steps()
        .filter((s) => s.status === "in_progress")
        .map((s) => s.seq),
    ).toEqual([2, 3, 4]);
    // メンバーには書き込み先が伝わる
    await engine.step(); // @ren：画面
    expect(t.promptOf("ren-02")).toMatch(/書き込み先：src\/ui\//);
    // 同時に進むほかのステップの場所も示す
    expect(t.promptOf("ren-02")).toMatch(
      /同時に進むほかのステップ：ステップ3「保存」（src\/store\/）、ステップ4「試験の手順」（tests\/）/,
    );

    await engine.step(); // 部長：画面を受理。統合は保存を待つ
    expect(agent.results["misaki-05"]?.[1]).toMatch(
      /ステップ2を終えました。いま依頼できるステップはありません。作業中のステップ（ステップ3・4）の報告を待ってください。/,
    );
    await engine.step(); // @aoi：保存
    await engine.step(); // 部長：保存を受理すると統合を依頼できる
    expect(agent.results["misaki-06"]?.[1]).toMatch(/いま依頼できるステップ：ステップ5「統合」（@ren）/);
    expect(agent.results["misaki-06"]?.[2]).toMatch(/^OK/);
    await engine.step(); // @yamato：試験の手順（統合と同じ頃に進む）
    await engine.step(); // 部長：試験の手順を受理。試験は統合を待つ
    expect(agent.results["misaki-07"]?.[1]).toMatch(/作業中のステップ（ステップ5）の報告を待って/);
    await engine.step(); // @ren：統合
    await engine.step(); // 部長：統合を受理し、試験を依頼
    expect(agent.results["misaki-08"]?.[1]).toMatch(/いま依頼できるステップ：ステップ6「試験」（@yamato）/);
    await engine.step(); // @yamato：試験
    await engine.step(); // 部長：完了
    expect(agent.results["misaki-09"]?.[1]).toMatch(/すべてのステップが終わりました/);
    expect(agent.results["misaki-09"]?.[2]).toMatch(/^OK/);
    expect(queries.project(t.db, t.pid)?.phase).toBe("completed");
  }, 20_000);

  it("同じメンバーへの2件目の依頼は受け付け、前の作業のあとに始まると伝える", async () => {
    const t = setup({
      "misaki-01": [
        {
          tool: "submit_plan",
          input: {
            summary: "観点ごとに調べます",
            steps: [
              step("観点A", "@ren", { after: [], area: "a.md" }),
              step("観点B", "@ren", { after: [], area: "b.md" }),
              step("まとめ", "@aoi", { after: [1, 2] }),
            ],
          },
        },
      ],
      "misaki-02": [
        { tool: "request_work", input: { step: 1, instruction: "観点Aを" } },
        { tool: "request_work", input: { step: 2, instruction: "観点Bを" } },
      ],
    });
    await t.engine.step();
    t.approvePlan();
    expect(t.promptOf("misaki-01")).not.toMatch(/いま依頼できるステップ/);
    await t.engine.step();
    const r = t.agent.results["misaki-02"] ?? [];
    expect(r[0]).toMatch(/ほかに依頼できるステップ（ステップ2「観点B」（@ren））/);
    expect(r[1]).toMatch(/@ren はステップ1の作業が終わってから、このステップを始めます。/);
  });

  it("役割の名前に頼らない：設計や試験を、役割の違うメンバーや人員待ちにした計画書も受け付ける", async () => {
    const t = setup({
      "misaki-01": [
        {
          tool: "request_staff",
          input: { role: "試験", duties: "結合した試験", reason: "試験に合うメンバーがいない", steps: [3] },
        },
        {
          tool: "submit_plan",
          input: {
            summary: "設計は文章の得意な @aoi に任せ、試験は人員を頼みます",
            steps: [step("設計", "@aoi"), step("開発", "@ren"), step("試験", "人員待ち")],
          },
        },
      ],
    });
    await t.engine.step();
    expect(t.agent.results["misaki-01"]?.[1]).toMatch(/^OK/);
    expect(t.steps().map((s) => s.assigneeId === null)).toEqual([false, false, true]);
  });
});

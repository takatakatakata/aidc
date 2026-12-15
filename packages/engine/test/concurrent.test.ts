import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore, type Store } from "@aidc/store";
import { afterEach, describe, expect, it } from "vitest";
import {
  cancelProject,
  createProject,
  decide,
  Engine,
  pauseProject,
  queries,
  requestProject,
  updateSettings,
} from "../src/index.ts";
import { type Action, type Turn, TurnConnector } from "./turns.ts";

// 同じプロジェクトの中で複数の作業を同時に動かす（要件 Q012・Q115、開発計画 M13 段階B）。
// 実行管理を止めずに動かし（manual にしない）、台本の「gate」で作業の終わる時を決めて確かめる。

const engines: Engine[] = [];
afterEach(async () => {
  for (const e of engines.splice(0)) await e.stop();
});

function gate() {
  let open: () => void = () => {};
  const p = new Promise<void>((r) => (open = r));
  return { p, open };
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
const ask = (n: number) => ({ tool: "request_work", input: { step: n, instruction: `ステップ${n}をお願いします` } });

function setup(
  turns: Record<string, Turn>,
  opts: { store?: Store; dataDir?: string; settings?: Record<string, string>; taskLimitMs?: number } = {},
) {
  const store = opts.store ?? openStore(":memory:");
  const agent = new TurnConnector(turns);
  const dataDir = opts.dataDir ?? mkdtempSync(join(tmpdir(), "aidc-concurrent-"));
  const engine = new Engine({
    seed: "sample",
    store,
    agent,
    dataDir,
    replayScenario: "t",
    retryDelayMs: 0,
    taskLimitMs: opts.taskLimitMs,
  });
  engines.push(engine);
  const db = store.db;
  const dept = queries.org(db).departments[0];
  if (!dept) throw new Error("部署がありません");
  if (!opts.store) updateSettings(engine.ctx, { values: { "run.concurrency": "4", ...opts.settings }, version: 0 });
  const project = (pid: string) => queries.project(db, pid);
  const tasks = (pid: string) => project(pid)?.run?.tasks ?? [];
  const running = (pid: string) =>
    tasks(pid)
      .filter((t) => t.status === "running")
      .map((t) => queries.org(db).employees.find((e) => e.id === t.assigneeId)?.handle)
      .sort();
  const approvePlan = (approvalSeqs: number[] = []) => {
    const req = queries.requests(db).find((r) => r.kind === "plan_review" && r.status === "open");
    if (!req) throw new Error("計画の確認依頼がありません");
    const ids = (
      db.prepare("SELECT id, seq FROM plan_steps WHERE plan_id = ?").all(req.planId ?? "") as {
        id: string;
        seq: number;
      }[]
    )
      .filter((s) => approvalSeqs.includes(s.seq))
      .map((s) => s.id);
    decide(engine.ctx, req.id, { decision: "approve", version: req.version, approvalStepIds: ids });
  };
  const start = (title = "小さなWebアプリ") => {
    const pid = createProject(engine.ctx, { title, body: "分けて作る", goal: "動く", completionApproval: false });
    requestProject(engine.ctx, pid, dept.id, 1);
    return pid;
  };
  /** 条件が満たされるまで待つ（実行管理は裏で動いている） */
  const until = async (what: string, ok: () => boolean) => {
    for (let i = 0; i < 300; i++) {
      if (ok()) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`待ちきれませんでした：${what}`);
  };
  const ran = (key: string) => agent.requests.some((r) => r.replayKey?.endsWith(`/${key}`));
  const done = (key: string) => agent.ended.has(key);
  const interrupted = (pid: string) =>
    (
      db.prepare("SELECT interrupted FROM tasks WHERE run_id = ?").all(project(pid)?.run?.id ?? "") as {
        interrupted: number;
      }[]
    ).map((x) => x.interrupted === 1);
  return {
    store,
    db,
    agent,
    engine,
    dept,
    dataDir,
    project,
    tasks,
    running,
    interrupted,
    approvePlan,
    start,
    until,
    ran,
    done,
  };
}

const PLAN4 = {
  tool: "submit_plan",
  input: {
    summary: "3つを同時に作り、統合します。時間を縮めるために並列にします。",
    steps: [
      step("画面", "@ren", { after: [], area: "src/ui/" }),
      step("保存", "@aoi", { after: [], area: "src/store/" }),
      step("試験の手順", "@yamato", { after: [], area: "tests/" }),
      step("統合", "@ren", { after: [1, 2, 3] }),
    ],
  },
};

describe("同じプロジェクトで同時に動かす（段階B）", () => {
  it("3件が同時に作業中になり、部長はその間に届いた報告を確かめ、統合して完了する", async () => {
    const [g1, g2, g3] = [gate(), gate(), gate()];
    const t = setup({
      "misaki-01": { actions: [PLAN4] },
      "misaki-02": { actions: [ask(1), ask(2), ask(3)] },
      "ren-01": { actions: report("ui.md"), hold: g1.p },
      "aoi-01": { actions: report("store.md"), hold: g2.p },
      "yamato-01": { actions: report("tests.md"), hold: g3.p },
      "misaki-03": { actions: accept(1) },
      "misaki-04": { actions: accept(2) },
      "misaki-05": { actions: [...accept(3), ask(4)] },
      "ren-02": { actions: report("merged.md") },
      "misaki-06": {
        actions: [
          ...accept(4),
          { tool: "report_completion", input: { summary: "完成", assessment: "動く：満たす", record: "# 実績書" } },
        ],
      },
    });
    const pid = t.start();
    await t.until("計画書", () => t.done("misaki-01"));
    t.approvePlan();
    // 3人が同時に作業中になる（道具を呼び終えても、gate が開くまで終わらない）
    await t.until("3人の作業", () => t.running(pid).length === 3);
    expect(t.running(pid)).toEqual(["aoi", "ren", "yamato"]);
    expect(queries.projects(t.db).find((p) => p.id === pid)?.working).toBe(3);

    // @ren の報告が届くと、ほかの2人が作業している間に部長が確かめる
    g1.open();
    await t.until("部長がステップ1を確かめる", () => t.done("misaki-03"));
    expect(t.agent.results["misaki-03"]?.[1]).toMatch(/作業中のステップ（ステップ2・3）の報告を待って/);
    expect(t.running(pid)).toEqual(["aoi", "yamato"]);

    g2.open();
    await t.until("部長がステップ2を確かめる", () => t.done("misaki-04"));
    g3.open();
    await t.engine.idle();
    expect(t.agent.results["misaki-05"]?.[2]).toMatch(/^OK/);
    expect(t.project(pid)?.phase).toBe("completed");
    // 部長の実行は回ごとに1件ずつ（重ならない）
    const managerRuns = t.db
      .prepare("SELECT started_at, ended_at FROM agent_runs WHERE event_id IS NOT NULL ORDER BY started_at")
      .all() as { started_at: string; ended_at: string }[];
    managerRuns.slice(1).forEach((m, i) => {
      expect(m.started_at >= (managerRuns[i]?.ended_at ?? "")).toBe(true);
    });
  });

  it("同じ社員の作業は重ねず、1つのプロジェクトで同時に動かす数を超えない", async () => {
    const g = gate();
    const t = setup(
      {
        "misaki-01": {
          actions: [
            {
              tool: "submit_plan",
              input: {
                summary: "並列にします。",
                steps: [
                  step("画面A", "@ren", { after: [], area: "ui-a/" }),
                  step("画面B", "@ren", { after: [], area: "ui-b/" }),
                  step("保存", "@aoi", { after: [], area: "store/" }),
                  step("試験", "@yamato", { after: [], area: "tests/" }),
                ],
              },
            },
          ],
        },
        "misaki-02": { actions: [ask(1), ask(2), ask(3), ask(4)] },
        "ren-01": { actions: report("a.md"), hold: g.p },
        "aoi-01": { untilAbort: true },
        "ren-02": { untilAbort: true },
        "yamato-01": { untilAbort: true },
        "misaki-03": { actions: accept(1) },
      },
      { settings: { "run.perProject": "2" } },
    );
    const pid = t.start();
    await t.until("計画書", () => t.done("misaki-01"));
    t.approvePlan();
    await t.until("2件の作業", () => t.running(pid).length === 2);
    // @ren の2件目と @yamato は待つ（@ren は1人1件、回ごとの数は2）
    await new Promise((r) => setTimeout(r, 50));
    expect(t.running(pid)).toEqual(["aoi", "ren"]);
    expect(t.ran("ren-02") || t.ran("yamato-01")).toBe(false);

    // @ren の1件目が終わると、先に依頼した @ren の2件目が始まる
    g.open();
    await t.until("@ren の2件目", () => t.ran("ren-02"));
    await t.until("部長の確認", () => t.done("misaki-03"));
    expect(t.running(pid)).toEqual(["aoi", "ren"]);
    expect(t.ran("yamato-01")).toBe(false);
  });

  it("承認段階はステップごと：承認待ちの間もほかのステップは進み、承認を待つだけになったら回を承認待ちにする", async () => {
    const g = gate();
    const t = setup({
      "misaki-01": {
        actions: [
          {
            tool: "submit_plan",
            input: {
              summary: "設計の承認を待つ間に、保存を進めます。",
              steps: [
                step("設計", "@ren", { after: [], area: "design/" }),
                step("保存", "@aoi", { after: [], area: "store/" }),
                step("画面", "@ren", { after: [1], area: "ui/" }),
              ],
            },
          },
        ],
      },
      "misaki-02": { actions: [ask(1), ask(2)] },
      "ren-01": { actions: report("design.md") },
      "aoi-01": { actions: report("store.md"), hold: g.p },
      "misaki-03": { actions: accept(1) },
      "misaki-04": { actions: accept(2) },
      "misaki-05": { actions: [ask(3)] },
      "ren-02": { actions: report("ui.md") },
      "misaki-06": {
        actions: [
          ...accept(3),
          { tool: "report_completion", input: { summary: "完成", assessment: "動く：満たす", record: "# 実績書" } },
        ],
      },
    });
    const pid = t.start();
    await t.until("計画書", () => t.done("misaki-01"));
    t.approvePlan([1]);
    await t.until("設計の承認の依頼", () => t.done("misaki-03"));
    // 設計の承認を待つ間も、保存は作業中のまま。回は「実行中」
    expect(t.agent.results["misaki-03"]?.[1]).toMatch(
      /ステップ1の承認をCEOに依頼しました。承認されるまで、ステップ3は始められません。いま依頼できるステップはありません。作業中のステップ（ステップ2）の報告を待って/,
    );
    expect(t.project(pid)?.phase).toBe("running");
    expect(t.running(pid)).toEqual(["aoi"]);

    // 保存を終えると、CEOの承認を待つだけになる
    g.open();
    await t.until("保存の確認", () => t.done("misaki-04"));
    await t.until("承認待ち", () => t.project(pid)?.phase === "awaiting_approval");
    expect(t.agent.results["misaki-04"]?.[1]).toMatch(/ステップ1はCEOの承認待ちです/);

    const req = queries.requests(t.db).find((r) => r.kind === "stage_approval" && r.status === "open");
    if (!req) throw new Error("承認の依頼がありません");
    decide(t.engine.ctx, req.id, { decision: "approve", version: req.version });
    expect(t.project(pid)?.phase).toBe("running");
    await t.until("完了", () => t.project(pid)?.phase === "completed");
  });

  it("中断（すぐに止める）で、その回の作業がすべて止まる。中止では作業が止まってから部長が実績書を作る", async () => {
    const t = setup(
      {
        "misaki-01": { actions: [PLAN4] },
        "misaki-02": { actions: [ask(1), ask(2), ask(3)] },
        "ren-01": { untilAbort: true },
        "aoi-01": { untilAbort: true },
        "yamato-01": { untilAbort: true },
        "ren-02": { untilAbort: true },
        "aoi-02": { untilAbort: true },
        "yamato-02": { untilAbort: true },
        "misaki-03": {
          actions: [{ tool: "report_cancellation", input: { record: "# 中止時点の実績書\n途中で止めました" } }],
        },
      },
      { settings: { "run.onPause": "now" } },
    );
    const pid = t.start();
    await t.until("計画書", () => t.done("misaki-01"));
    t.approvePlan();
    await t.until("3人の作業", () => t.running(pid).length === 3);

    pauseProject(t.engine.ctx, pid, t.project(pid)?.version);
    await t.until("3件とも止まる", () => t.running(pid).length === 0);
    expect(t.tasks(pid).map((x) => x.status)).toEqual(["queued", "queued", "queued"]);
    expect(t.interrupted(pid)).toEqual([true, true, true]);

    // 再開すると3件とも続きから動く
    const { resumeProject } = await import("../src/index.ts");
    resumeProject(t.engine.ctx, pid, t.project(pid)?.version);
    await t.until("3件が続きから動く", () => t.running(pid).length === 3);

    // 中止すると、メンバーの作業がすべて止まってから部長が中止時点の実績書を作る
    cancelProject(t.engine.ctx, pid, t.project(pid)?.version, "方針が変わった");
    await t.until("中止", () => t.project(pid)?.phase === "cancelled");
    const cancelRun = t.agent.requests.find((r) => r.replayKey?.endsWith("/misaki-03"));
    expect(cancelRun).toBeTruthy();
    const ended = t.db.prepare("SELECT max(ended_at) AS at FROM agent_runs WHERE task_id IS NOT NULL").get() as {
      at: string;
    };
    const started = t.db.prepare("SELECT max(started_at) AS at FROM agent_runs WHERE event_id IS NOT NULL").get() as {
      at: string;
    };
    expect(started.at >= ended.at).toBe(true);
  });

  it("再起動すると、同時に動いていた作業がすべて続きから戻る。1回の作業の時間の上限は作業ごとに数える", async () => {
    const t = setup({
      "misaki-01": { actions: [PLAN4] },
      "misaki-02": { actions: [ask(1), ask(2), ask(3)] },
      "ren-01": { hang: true },
      "aoi-01": { hang: true },
      "yamato-01": { hang: true },
    });
    const pid = t.start();
    await t.until("計画書", () => t.done("misaki-01"));
    t.approvePlan();
    await t.until("3人の作業", () => t.running(pid).length === 3);
    // AIDCが止まったことにして、同じ保存データで起動し直す（前の実行管理は止めずに捨てる）
    engines.splice(engines.indexOf(t.engine), 1);
    const again = setup(
      {
        "ren-02": { untilAbort: true },
        "aoi-02": { untilAbort: true },
        "yamato-02": { untilAbort: true },
      },
      { store: t.store, dataDir: t.dataDir, taskLimitMs: 300 },
    );
    expect(again.interrupted(pid)).toEqual([true, true, true]);
    const aborted = t.db.prepare("SELECT count(*) AS n FROM agent_runs WHERE reason = 'interrupted'").get() as {
      n: number;
    };
    expect(aborted.n).toBe(3);
    // 3件が続きから動き、それぞれが時間の上限で止まる（上限は作業ごと）
    // アプリでは MCP の受け口が決まったところで動き出す
    again.engine.kick();
    await again.until("3件が続きから動く", () => again.ran("ren-02") && again.ran("aoi-02") && again.ran("yamato-02"));
    await again.until("3件とも時間の上限", () => again.tasks(pid).every((x) => x.status === "failed"));
    const timeouts = t.db.prepare("SELECT count(*) AS n FROM agent_runs WHERE reason = 'timeout'").get() as {
      n: number;
    };
    expect(timeouts.n).toBe(3);
  });
});

describe("書いてよい場所（段階C）", () => {
  it("メンバーの実行に場所を渡し、外への書き込みを止めて部屋と業務履歴に残す。依頼文に同時に進むほかのステップの場所を示す", async () => {
    const t = setup({
      "misaki-01": {
        actions: [
          {
            tool: "submit_plan",
            input: {
              summary: "画面と保存を同時に作り、統合します。",
              steps: [
                step("画面", "@ren", { after: [], area: "src/ui/" }),
                step("保存", "@aoi", { after: [], area: "src/store/、data.json" }),
                step("統合", "@ren", { after: [1, 2] }),
              ],
            },
          },
        ],
      },
      "misaki-02": { actions: [ask(1), ask(2)] },
      "ren-01": {
        actions: [
          { write: "src/ui/a.js", content: "a" },
          { write: "src/store/x.js", content: "x" },
          { write: "README.md", content: "r" },
          { tool: "submit_report", input: { summary: "画面を作りました", files: ["src/ui/a.js"] } },
        ],
      },
      "aoi-01": { actions: [{ write: "src/store/b.js", content: "b" }, ...report("data.json")] },
      "misaki-03": { actions: [] },
      "misaki-04": { actions: [] },
    });
    const pid = t.start();
    await t.until("計画の確認依頼", () => t.done("misaki-01"));
    t.approvePlan();
    await t.until("2人の報告", () => t.done("ren-01") && t.done("aoi-01"));
    const ren = t.agent.requests.find((r) => r.replayKey?.endsWith("/ren-01"));
    const aoi = t.agent.requests.find((r) => r.replayKey?.endsWith("/aoi-01"));
    const ws = ren?.cwd ?? "";
    expect(ren?.writeArea).toEqual([join(ws, "src/ui")]);
    expect(aoi?.writeArea).toEqual([join(ws, "src/store"), join(ws, "data.json")]);
    // 開発部はコマンドの権限を持つため、sandbox の Bash に同時に進むほかのステップの場所を書かせない
    expect(ren?.sandbox).toBe(true);
    expect(ren?.denyWrite).toEqual(expect.arrayContaining([join(ws, "src/store"), join(ws, "data.json")]));
    expect(ren?.denyWrite?.some((p) => p.startsWith(join(ws, "src/ui")))).toBe(false);
    expect(ren?.prompt).toMatch(/書いてよい場所：src\/ui\/（この場所の外への書き込みは AIDC が止めます/);
    expect(ren?.prompt).toMatch(/同時に進むほかのステップ：ステップ2「保存」（src\/store\/、data.json）/);
    expect(existsSync(join(ws, "src/ui/a.js"))).toBe(true);
    expect(existsSync(join(ws, "src/store/x.js"))).toBe(false);
    expect(existsSync(join(ws, "README.md"))).toBe(false);
    expect(existsSync(join(ws, "src/store/b.js"))).toBe(true);
    const sys = t.db
      .prepare("SELECT body, task_id FROM messages WHERE kind = 'system' AND body LIKE '%書いてよい場所%'")
      .all() as { body: string; task_id: string }[];
    expect(sys.map((m) => m.body)).toEqual([
      "ステップ1の書いてよい場所（src/ui/）の外への書き込みを止めました：src/store/x.js、README.md",
    ]);
    const hist = t.db.prepare("SELECT data FROM history WHERE kind = 'area_denied'").all() as { data: string }[];
    expect(hist.map((h) => JSON.parse(h.data).paths)).toEqual([["src/store/x.js", "README.md"]]);
    // 統合（順に進む）は場所がなく、作業フォルダ全体
    expect(t.project(pid)?.run?.plan?.steps.map((s) => s.area)).toEqual(["src/ui/", "src/store/、data.json", ""]);
  });
});

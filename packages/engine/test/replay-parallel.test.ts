import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type AgentRunRequest, ReplayConnector } from "@aidc/agent";
import { type CeoRequest, type DecisionInput, generateLook } from "@aidc/shared";
import { openStore } from "@aidc/store";
import { afterEach, describe, expect, it } from "vitest";
import {
  createDepartment,
  createProject,
  decide,
  Engine,
  hire,
  queries,
  requestProject,
  updateSettings,
} from "../src/index.ts";

// 実際のAIで並列に進めた記録（spikes/m13/d-drive.mjs の場面 a で記録した m13-parallel）を再生し、
// 開発部（部長1・設計1・開発3・レビュー1）が git のリポジトリで、設計のあと3人が同時に作業し、
// 試験の手順づくりも同時に進め、統合と試験を経て完了するまでを、実行管理を止めずに確かめる。
// 記録は、作ったものの commit や試験の実行（Bash）・ファイルの書き換え（Edit）を再現しない。再現するのは
// AIDC の道具と新しいファイルの書き込み（Write）だけなので、確かめるのは流れと作業場所の扱い。
// 最後の部長の実行は、完了を報告したあとに記録の手順がアプリを閉じたため途中で終わっている。

const fixtures = fileURLToPath(new URL("../../agent/fixtures", import.meta.url));
const scenario = join(fixtures, "m13-parallel");

const TEST_ID = {
  GIT_AUTHOR_NAME: "試験",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "試験",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "core.quotepath=false", ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...TEST_ID },
  }).trim();

const engines: Engine[] = [];
afterEach(async () => {
  for (const e of engines.splice(0)) await e.stop();
});

describe.runIf(existsSync(scenario))("記録した応答での並列の流れ（m13-parallel）", () => {
  it("設計のあと3人が同時に作業し、統合と試験を経て完了する", async () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "aidc-replay-parallel-")));
    git(repo, "init", "-q", "-b", "main");
    writeFileSync(join(repo, "README.md"), "# 家計簿\nブラウザで動く小さな家計簿。\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "最初");

    const store = openStore(":memory:");
    const replay = new ReplayConnector(fixtures);
    let inFlight = 0;
    let peak = 0;
    const engine = new Engine({
      seed: "empty",
      store,
      agent: {
        mode: replay.mode,
        status: () => replay.status(),
        // 同時に動いているメンバーの実行を数える（再生は速く、状態を見張るだけでは重なりを拾えないため）
        async *run(req: AgentRunRequest) {
          const member = !/\/wataru-/.test(req.replayKey ?? "");
          if (member) peak = Math.max(peak, ++inFlight);
          try {
            yield* replay.run(req);
          } finally {
            if (member) inFlight--;
          }
        },
      },
      dataDir: mkdtempSync(join(tmpdir(), "aidc-replay-parallel-d-")),
      replayScenario: "m13-parallel",
      retryDelayMs: 0,
      checkInBrowser: async (_root, input) => ({
        version: "Chrome 1.0",
        url: `file://${input.path}`,
        steps: ["開いた"],
        console: [],
        errors: [],
        blocked: [],
        shots: [],
        timedOut: false,
      }),
    });
    engines.push(engine);
    const db = store.db;
    const { ctx } = engine;
    updateSettings(ctx, { values: { "run.concurrency": "4", "run.perProject": "3" }, version: 0 });
    const dev = createDepartment(ctx, { name: "開発部", domain: "社内ツールの開発" });
    const person = (handle: string, roleId: string, position: "manager" | "member" = "member") =>
      hire(ctx, {
        departmentId: dev,
        name: handle,
        handle,
        position,
        roleId,
        model: null,
        effort: null,
        skill: "",
        appearance: generateLook({ gender: "女性" }, 1),
      });
    person("wataru", "role_management", "manager");
    person("shiori", "role_design");
    person("minato", "role_development");
    person("daichi", "role_development");
    person("hinata", "role_development");
    person("aoi", "role_review");

    const id = createProject(ctx, {
      title: "ブラウザで動く家計簿",
      body: "HTML・CSS・JavaScript だけで動く小さな家計簿を作る。",
      goal: "index.html をブラウザで開くと動く。",
      folder: repo,
      completionApproval: false,
    });
    requestProject(ctx, id, dev, 1);

    const decisions: string[] = [];
    const policy = (r: CeoRequest): Omit<DecisionInput, "version"> => {
      if (r.kind === "plan_review") return { decision: "approve", approvalStepIds: [] };
      if (r.kind === "question")
        return { decision: "answer", comment: "おまかせします。目標・合格条件を満たす範囲で判断してください。" };
      if (r.kind === "decision") return { decision: "choose", choice: 0 };
      if (r.kind === "report") return { decision: "acknowledge" };
      return { decision: "approve" };
    };
    for (let i = 0; i < 3000; i++) {
      const p = queries.project(db, id);
      const open = queries.requests(db).find((r) => r.status === "open");
      if (open) {
        const input = policy(open);
        decide(ctx, open.id, { ...input, version: open.version });
        decisions.push(`${open.kind}:${input.decision}`);
      }
      const idle = !(db.prepare("SELECT 1 FROM agent_runs WHERE status = 'running'").get() as unknown);
      if (p?.status === "completed" && idle) break;
      await new Promise((r) => setTimeout(r, 10));
    }

    const p = queries.project(db, id);
    expect(p?.status).toBe("completed");
    // 計画書は2版（設計のあとに統合の書いてよい場所を足した）。どちらもCEOが承認した
    expect(decisions.filter((d) => d === "plan_review:approve")).toHaveLength(2);
    const steps = p?.run?.plan?.steps ?? [];
    expect(steps.map((s) => s.title)).toEqual([
      "設計",
      "保存の処理",
      "集計の処理",
      "画面",
      "試験の手順作り",
      "統合",
      "試験",
    ]);
    expect(steps.every((s) => s.status === "done")).toBe(true);
    // 保存・集計・画面・試験の手順作りは設計のあとに同時に進む（同時に動くのは1つのプロジェクトで3つまで）
    expect(steps.filter((s) => s.after.length === 1 && s.after[0] === 1)).toHaveLength(4);
    expect(peak).toBe(3);

    // すべての記録を使い切る。最後の部長の実行だけは、記録が途中で終わっている
    const recorded = readdirSync(scenario).filter((f) => f.endsWith(".jsonl")).length;
    const runs = db.prepare("SELECT status FROM agent_runs ORDER BY rowid").all() as { status: string }[];
    expect(runs).toHaveLength(recorded);
    expect(runs.slice(0, -1).every((r) => r.status === "completed")).toBe(true);

    // 同時に進んだステップは作業用ブランチで作り、main に取り込んで、写しを片付けた
    expect(git(repo, "branch", "--list", "aidc/*").split("\n").length).toBeGreaterThanOrEqual(4);
    expect(existsSync(join(repo, ".aidc", "work"))).toBe(false);
    const authors = git(repo, "log", "--format=%ae", "main").split("\n");
    expect(authors.every((a) => a.endsWith("@aidc.invalid") || a === "test@example.invalid")).toBe(true);
    for (const f of ["docs/design.md", "src/storage.js", "src/summary.js", "index.html", "docs/test-plan.md"])
      expect(git(repo, "ls-files", f), `${f}が main にある`).toBe(f);
  }, 60_000);
});

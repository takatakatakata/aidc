import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
import { createProject, decide, Engine, queries, requestProject } from "../src/index.ts";
import { TurnConnector } from "./turns.ts";

// 提出した成果物の版（M5の残した課題、M7⑧）：別のステップが同じファイルを直して出したら、元の資料の新しい版にする

const step = (title: string, assignee: string) => ({
  title,
  detail: `${title}をする`,
  assignee,
  deliverable: "intro.md",
  check_method: "読んで確かめる",
});

describe("成果物の版", () => {
  it("レビューの担当が別のステップの成果物を直して出すと、その資料の新しい版になる", async () => {
    const agent = new TurnConnector({
      "misaki-01": {
        actions: [
          {
            tool: "submit_plan",
            input: { summary: "書いて直します。", steps: [step("執筆", "@ren"), step("レビュー", "@aoi")] },
          },
        ],
      },
      "misaki-02": { actions: [{ tool: "request_work", input: { step: 1, instruction: "intro.md に書く" } }] },
      "ren-01": {
        actions: [
          { write: "intro.md", content: "# 紹介文\n第1稿\n" },
          { tool: "submit_report", input: { summary: "書きました", files: ["intro.md"] } },
        ],
      },
      "misaki-03": {
        actions: [
          { tool: "review_work", input: { step: 1, decision: "accept", comment: "良い" } },
          { tool: "complete_step", input: { step: 1, summary: "書けた" } },
          { tool: "request_work", input: { step: 2, instruction: "intro.md を見直して直す" } },
        ],
      },
      "aoi-01": {
        actions: [
          { write: "intro.md", content: "# 紹介文\n直した稿\n" },
          { tool: "submit_report", input: { summary: "直しました", files: ["intro.md"] } },
        ],
      },
    });
    const store = openStore(":memory:");
    const engine = new Engine({
      seed: "sample",
      store,
      agent,
      dataDir: mkdtempSync(join(tmpdir(), "aidc-sub-")),
      replayScenario: "t",
      manual: true,
    });
    const db = store.db;
    const ctx = engine.ctx;
    const dept = queries.org(db).departments[0];
    if (!dept) throw new Error("部署がありません");
    const pid = createProject(ctx, { title: "紹介文", body: "書く", goal: "400字", completionApproval: false });
    requestProject(ctx, pid, dept.id, 1);
    await engine.step();
    const plan = queries.requests(db).find((r) => r.kind === "plan_review");
    if (!plan) throw new Error("計画の確認依頼がありません");
    decide(ctx, plan.id, { decision: "approve", version: plan.version });
    for (let i = 0; i < 4; i++) await engine.step();

    const docs = queries.project(db, pid)?.run?.documents ?? [];
    const intro = docs.filter((d) => d.title.includes("intro.md"));
    expect(intro.map((d) => d.title)).toEqual(["執筆（intro.md）"]);
    expect(intro[0]?.version).toBe(2);
    expect(agent.results["aoi-01"]?.[0]).toMatch(/OK submit_report/);
    const report = queries.project(db, pid)?.run?.tasks.at(-1)?.report;
    expect(report).toMatch(/intro\.md（資料室の第2版）/);
  });
});

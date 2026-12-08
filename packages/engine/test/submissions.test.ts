import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
import { createProject, decide, Engine, historyDetail, queries, requestProject, searchHistory } from "../src/index.ts";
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

    // 業務履歴の要約から詳細を開ける（M7⑧）：依頼文・報告・提出した資料、実行の接続先・モデル・設定の版
    const items = searchHistory(db, { limit: 200 }).items;
    const submit = items.find((h) => h.kind === "tool:submit_report" && h.actorName === "中村 葵");
    const sd = submit && historyDetail(db, submit.id);
    expect(sd?.task?.step).toBe("レビュー");
    expect(sd?.texts.map((t) => t.label)).toEqual(expect.arrayContaining(["概要", "依頼文", "報告"]));
    expect(sd?.texts.find((t) => t.label === "依頼文")?.text).toBe("intro.md を見直して直す");
    expect(sd?.documents).toEqual([expect.objectContaining({ title: "執筆（intro.md）", version: 2 })]);
    const runItem = items.find((h) => h.kind === "agent_run" && h.actorName === "中村 葵");
    const rd = runItem && historyDetail(db, runItem.id);
    expect(rd?.run).toMatchObject({ connector: "replay", status: "completed", settingsVersion: expect.any(Number) });
    expect(rd?.run?.roleSkillVersion).toEqual(expect.any(Number));
    expect(historyDetail(db, 999_999)).toBeUndefined();
  });
});

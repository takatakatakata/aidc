import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ReplayConnector } from "@aidc/agent";
import type { CeoRequest, DecisionInput } from "@aidc/shared";
import { openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
import { createProject, decide, Engine, queries, requestProject } from "../src/index.ts";

// 実際のAIで最後まで進めた記録（spikes/m2/t4-drive.mjs で記録した m2-flow）を再生し、
// 同じCEOの判断で、計画書の確認から完了の承認までを実際の状態で確かめる。
// CEOの判断の決め方は t4-drive.mjs と同じにする。

const fixtures = fileURLToPath(new URL("../../agent/fixtures", import.meta.url));
const scenario = join(fixtures, "m2-flow");

export const T4_PROJECT = {
  title: "新人向けに『良い議事録の書き方』を1ページにまとめる",
  body: "今年入った新人が、会議のあとすぐに議事録を書けるようにしたい。要点・決定事項・宿題（担当と期限）の書き分けが分かる、1ページの手引きを作る。",
  goal: "A4で1ページに収まる。短い見本（架空の定例会議）が付いている。新人が読んで、見本と同じ形で議事録を書ける。",
  completionApproval: true,
};
const STAGE_RETURN =
  "見本の議事録に「次回までの宿題」の担当者と期限が入っているか、もう一度確かめてください。入っていなければ足してください。";

describe.runIf(existsSync(scenario))("記録した応答での一連の流れ（m2-flow）", () => {
  it("依頼から完了まで、記録どおりに進む", async () => {
    const store = openStore(":memory:");
    const dataDir = mkdtempSync(join(tmpdir(), "aidc-replay-flow-"));
    const engine = new Engine({
      seed: "sample",
      store,
      agent: new ReplayConnector(fixtures),
      dataDir,
      replayScenario: "m2-flow",
      manual: true,
    });
    const db = store.db;
    const dept = queries.org(db).departments[0];
    if (!dept) throw new Error("部署がありません");
    const id = createProject(engine.ctx, T4_PROJECT);
    requestProject(engine.ctx, id, dept.id, 1);

    // 承認段階と完了承認の依頼に添えた資料（CEOが Message から開く）
    const shown: CeoRequest[] = [];
    const decisions: string[] = [];
    let stageReturns = 0;
    for (let round = 0; round < 50; round++) {
      while (await engine.step()) {}
      const open = queries.requests(db).find((r) => r.status === "open");
      if (!open) break;
      const input = policy(open);
      decide(engine.ctx, open.id, { ...input, version: open.version });
      decisions.push(`${open.kind}:${input.decision}`);
    }

    function policy(r: CeoRequest): Omit<DecisionInput, "version"> {
      if (r.kind === "plan_review") {
        const run = queries.project(db, id)?.run;
        const plan = [run?.proposedPlan, run?.plan].find((p) => p?.id === r.planId);
        // 画面と同じく、これから行うステップだけが選べる
        const steps = (plan?.steps ?? []).filter((s) => s.status !== "done");
        const proposed = steps.filter((s) => s.needsApproval).map((s) => s.id);
        const fallback = steps[Math.max(0, steps.length - 2)]?.id;
        return {
          decision: "approve",
          approvalStepIds: proposed.length || !fallback ? proposed : [fallback],
        };
      }
      if (r.kind === "stage_approval" || r.kind === "completion_approval") shown.push(r);
      if (r.kind === "stage_approval") {
        if (stageReturns++ === 0) return { decision: "return", comment: STAGE_RETURN };
        return { decision: "approve" };
      }
      if (r.kind === "question")
        return { decision: "answer", comment: "おまかせします。目標・合格条件を満たす範囲で判断してください。" };
      if (r.kind === "report") return { decision: "acknowledge" };
      return { decision: "approve" };
    }

    const p = queries.project(db, id);
    expect(p?.status).toBe("completed");
    expect(decisions[0]).toBe("plan_review:approve");
    expect(decisions).toContain("stage_approval:return");
    expect(decisions.at(-1)).toBe("completion_approval:approve");

    // 承認段階の依頼には、そのステップで提出された資料と提出した版が添えてある。完了承認には回の成果物
    for (const r of shown) {
      expect(r.documents.length, `${r.title}に資料が添えてある`).toBeGreaterThan(0);
      for (const d of r.documents) {
        const row = db.prepare("SELECT title, version, kind FROM documents WHERE id = ?").get(d.documentId) as {
          title: string;
          version: number;
          kind: string;
        };
        expect(row.title).toBe(d.title);
        expect(row.kind).toBe("deliverable");
        expect(d.version).toBeLessThanOrEqual(row.version);
      }
    }
    const stage = shown.find((r) => r.kind === "stage_approval");
    const step = db.prepare("SELECT id FROM plan_steps WHERE id = ?").get(stage?.stepId ?? "") as { id: string };
    const submitted = db
      .prepare(
        "SELECT DISTINCT s.document_id AS id FROM task_submissions s JOIN tasks t ON t.id = s.task_id WHERE t.step_id = ?",
      )
      .all(step.id) as { id: string }[];
    expect(stage?.documents.map((d) => d.documentId).sort()).toEqual(submitted.map((s) => s.id).sort());

    // すべての記録を使い切っている（記録より先に止まったり、余計な実行をしたりしていない）
    const recorded = readdirSync(scenario).filter((f) => f.endsWith(".jsonl")).length;
    const runs = db.prepare("SELECT status FROM agent_runs").all() as { status: string }[];
    expect(runs).toHaveLength(recorded);
    expect(runs.every((r) => r.status === "completed")).toBe(true);

    // 計画書のステップはすべて完了し、差し戻したステップが記録されている
    const steps = p?.run?.plan?.steps ?? [];
    expect(steps.length).toBeGreaterThan(0);
    expect(steps.every((s) => s.status === "done")).toBe(true);
    expect(steps.some((s) => s.returnCount > 0)).toBe(true);

    // 実績書が資料室に保存され、部屋のメッセージは整理されている
    const record = p?.run?.documents.find((d) => d.kind === "record");
    expect(record).toBeDefined();
    const path = db
      .prepare("SELECT path FROM document_versions WHERE document_id = ? ORDER BY version DESC")
      .get(record?.id ?? "") as { path: string };
    expect(readFileSync(path.path, "utf8").length).toBeGreaterThan(100);
    // 部屋は整理され、部長の労いの投稿だけが残る
    expect(queries.messages(db, dept.id).map((m) => m.tag)).toEqual(["celebrate"]);
    expect(queries.requests(db).filter((r) => r.status === "open")).toHaveLength(0);
  });
});

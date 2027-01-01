import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
import {
  createProject,
  decide,
  Engine,
  exportHistory,
  historyCategory,
  historyDetail,
  queries,
  requestProject,
  searchHistory,
} from "../src/index.ts";
import { addHistory } from "../src/ops.ts";
import { type Turn, TurnConnector } from "./turns.ts";

// 業務履歴の内容の1文（要件 Q019、v0.136）。社員のAIへの返事をそのまま出さず、何が起きたかを1文で示す

function setup(turns: Record<string, Turn> = {}) {
  const store = openStore(":memory:");
  const engine = new Engine({
    seed: "sample",
    store,
    agent: new TurnConnector(turns),
    dataDir: mkdtempSync(join(tmpdir(), "aidc-history-")),
    replayScenario: "t",
    manual: true,
  });
  const dept = queries.org(store.db).departments[0];
  if (!dept) throw new Error("部署がありません");
  return { db: store.db, ctx: engine.ctx, engine, dept };
}

const FLOW: Record<string, Turn> = {
  "misaki-01": {
    actions: [
      {
        tool: "submit_plan",
        input: {
          summary: "書く。",
          steps: [
            {
              title: "手引きの作成",
              detail: "書く",
              assignee: "@aoi",
              deliverable: "guide.md",
              check_method: "読んで確かめる",
            },
          ],
        },
      },
    ],
  },
  "misaki-02": { actions: [{ tool: "request_work", input: { step: 1, instruction: "guide.md に書く" } }] },
  "aoi-01": {
    actions: [
      { write: "guide.md", content: "# 手引き\n" },
      { tool: "submit_report", input: { summary: "書きました", files: ["guide.md"] } },
    ],
  },
  "misaki-03": {
    actions: [{ tool: "review_work", input: { step: 1, decision: "return", comment: "見本を足してください" } }],
  },
  "aoi-02": {
    actions: [
      { write: "guide.md", content: "# 手引き\n見本\n" },
      { tool: "submit_report", input: { summary: "足しました", files: ["guide.md"] } },
    ],
  },
  "misaki-04": {
    actions: [
      { tool: "review_work", input: { step: 1, decision: "accept", comment: "良い" } },
      { tool: "complete_step", input: { step: 1, summary: "書けた" } },
      { tool: "save_document", input: { title: "まとめ", body: "本文" } },
      {
        tool: "report_completion",
        input: { summary: "できました", assessment: "満たした", record: "# 実績書" },
      },
    ],
  },
};

describe("業務履歴の内容", () => {
  it("依頼から完了までを、誰のどの仕事がどうなったかの1文で示し、AIへの返事を出さない", async () => {
    const { db, ctx, engine, dept } = setup(FLOW);
    const pid = createProject(ctx, { title: "手引き", body: "書く", goal: "1ページ", completionApproval: true });
    requestProject(ctx, pid, dept.id, 1);
    await engine.step();
    const plan = queries.requests(db).find((r) => r.kind === "plan_review");
    if (!plan) throw new Error("計画の確認依頼がありません");
    decide(ctx, plan.id, { decision: "approve", version: plan.version });
    for (let i = 0; i < 5; i++) await engine.step();
    const done = queries.requests(db).find((r) => r.kind === "completion_approval");
    if (!done) throw new Error("完了承認の依頼がありません");
    decide(ctx, done.id, { decision: "approve", version: done.version });

    const items = searchHistory(db, { projectId: pid, hideRuns: true, limit: 200 }).items.reverse();
    expect(items.map((h) => [h.category, h.summary])).toEqual([
      ["project", "プロジェクト「手引き」を作成"],
      ["instruction", "プロジェクト「手引き」を企画部に依頼"],
      ["report", "計画書（第1版）をCEOに提出"],
      ["approval", "計画書を承認"],
      ["instruction", "中村 葵に「手引きの作成」を依頼"],
      ["report", "「手引きの作成」の結果を部長に報告"],
      ["approval", "中村 葵の「手引きの作成」を差し戻し"],
      ["report", "「手引きの作成」の結果を部長に報告"],
      ["approval", "「手引きの作成」の報告を受理"],
      ["project", "ステップ「手引きの作成」を完了"],
      ["document", "資料「まとめ」を保存"],
      ["report", "完了承認をCEOに依頼"],
      ["project", "プロジェクトが完了しました"],
      ["approval", "プロジェクトの完了を承認"],
    ]);
    // 記録そのものは書き換えない
    const raw = db.prepare("SELECT summary FROM history WHERE kind = 'tool:review_work' ORDER BY id").get();
    expect((raw as { summary: string }).summary).toMatch(/今回の作業はここで終えてください/);

    // AIの実行は、除かなければ出る。種類を選べば、除く指定があっても出る
    const runs = searchHistory(db, { projectId: pid, category: "run", hideRuns: true }).items;
    expect(runs[0]?.summary).toBe("AIの実行が完了");
    expect(searchHistory(db, { projectId: pid, limit: 200 }).items).toHaveLength(items.length + runs.length);

    // 探す言葉は、画面に出す内容に当てはめる。画面に出ないAIへの返事には当たらない
    const find = (q: string) => searchHistory(db, { q }).items.map((h) => h.summary);
    expect(find("手引きの作成」を差し戻し")).toEqual(["中村 葵の「手引きの作成」を差し戻し"]);
    expect(find("ここで終えてください")).toEqual([]);
    expect(find("第1版）をCEO")).toEqual(["計画書（第1版）をCEOに提出"]);
    // 続きがあるかも、当てはまるものだけで数える
    const page = searchHistory(db, { q: "結果を部長に報告", limit: 1 });
    expect(page).toMatchObject({ hasMore: true, items: [{ summary: "「手引きの作成」の結果を部長に報告" }] });
    expect(searchHistory(db, { q: "結果を部長に報告", limit: 1, before: page.items[0]?.id }).hasMore).toBe(false);

    // 詳細には、1文に入っている番号と判断を重ねて出さない
    const back = items.find((h) => h.summary.endsWith("差し戻し"));
    expect(back && historyDetail(db, back.id)?.texts).toEqual([{ label: "コメント", text: "見本を足してください" }]);

    // 出力も同じ内容と種類にする
    const csv = exportHistory(db, { category: "document" });
    expect(csv.count).toBe(1);
    expect(csv.text).toMatch(/,資料,企画部,手引き,高橋 美咲,,資料「まとめ」を保存/);
  });

  it("連絡・申請・失敗などは題名と理由を短く示し、作れないときは記録の文をそのまま出す", () => {
    const { db, ctx } = setup();
    const text = (kind: string, summary: string, input?: unknown) => {
      addHistory(ctx, { kind, summary, data: input ? { input } : {} });
      return searchHistory(db, { limit: 1 }).items[0]?.summary;
    };
    expect(text("tool:message_ceo", "CEOに質問しました。", { body: "色は何色ですか", question: true })).toBe(
      "CEOに質問：色は何色ですか",
    );
    expect(text("tool:message_ceo", "CEOに連絡しました。", { body: "あ".repeat(80) })).toBe(
      `CEOに連絡：${"あ".repeat(60)}…`,
    );
    expect(text("tool:request_permission", "部長に申請しました。", { capability: "command" })).toBe(
      "権限「Bash」を部長に申請",
    );
    expect(text("tool:decide_permission", "申請を却下しました。@ren が作業を再開します。", { step: 1 })).toBe(
      `${nameOf(db, "ren")}の権限の申請を却下`,
    );
    expect(text("tool:save_document", "資料室の「案」（第2版）と同じ内容のため、", { title: "案" })).toBe(
      "資料「案」は変更なし",
    );
    expect(text("agent_run", "高橋 美咲（@misaki）の実行：失敗（時間の上限を超えました）")).toBe(
      "AIの実行が失敗：時間の上限を超えました",
    );
    expect(text("tool:inspect_tool", "調べました", { kind: "skill", path: "skills/a" })).toBe(
      "「skills/a」を導入の前に調査",
    );
    expect(text("tool:request_tool_install", "申請しました", { name: "a" })).toBe("「a」の導入をCEOに申請");
    expect(text("tool:report_tool_check", "届けました", { name: "a", result: "ng" })).toBe(
      "「a」の確認の結果をCEOに提出：問題あり",
    );
    expect(text("ceo_decision", "計画書の確認：手引き（第2版）：差し戻し")).toBe("計画書（第2版）を差し戻し");
    expect(text("ceo_decision", "ステップ2「レビュー」の承認：承認")).toBe("ステップ「レビュー」を承認");
    expect(text("ceo_decision", "質問：色は何色ですか：回答")).toBe("質問に回答：色は何色ですか");
    // 作れないもの：ステップが見つからない、決まった形でない、壊れた記録
    expect(text("tool:request_work", "ステップ9を依頼しました", { step: 9 })).toBe("ステップ9を依頼しました");
    expect(text("ceo_decision", "決裁：進め方：「案A」")).toBe("決裁：進め方：「案A」");
    db.prepare("UPDATE history SET data = '{' WHERE id = (SELECT max(id) FROM history)").run();
    expect(searchHistory(db, { limit: 1 }).items[0]?.summary).toBe("決裁：進め方：「案A」");
  });

  it("種類に分ける：資料とゴミ箱は「資料」、AIの細かな動きは「AIの実行」", () => {
    const kinds = {
      document_added: "document",
      trash_emptied: "document",
      asset_added: "document",
      "tool:save_document": "document",
      "tool:complete_step": "project",
      "tool:review_work": "approval",
      "tool:read_document": "run",
      area_denied: "run",
      "op:command": "operation",
      role_updated: "personnel",
      "tool:inspect_tool": "run",
      "tool:request_tool_install": "approval",
      "tool:report_tool_check": "report",
      tool_installed: "settings",
      tool_removed: "settings",
    };
    for (const [kind, category] of Object.entries(kinds))
      expect([kind, historyCategory(kind)]).toEqual([kind, category]);
  });
});

function nameOf(db: ReturnType<typeof setup>["db"], handle: string) {
  return (db.prepare("SELECT name FROM employees WHERE handle = ?").get(handle) as { name: string }).name;
}

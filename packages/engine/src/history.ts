// 記録 › 業務履歴。会社全体の指示・報告・実行・承認・雇用を、部署・プロジェクト・種類・キーワードで絞り込む。
import type { DatabaseSync } from "node:sqlite";
import type { HistoryCategory, HistoryDetail, HistoryItem, HistoryResponse } from "@aidc/shared";
import { renderer } from "./names.ts";
import { all, one } from "./util.ts";

/** 履歴の種類（kind）を、画面で絞り込む分類に分ける。上から順に当てはめる */
const RULES: [HistoryCategory, (k: string) => boolean][] = [
  // 社員の操作の記録：実行したコマンド、止められた操作、権限プロンプトと答え（Q123 (7)）
  ["operation", (k) => k.startsWith("op:")],
  ["instruction", (k) => k === "tool:request_work" || k === "project_requested" || k === "ceo_message"],
  [
    "approval",
    (k) =>
      k === "ceo_decision" ||
      k.startsWith("proposal_") ||
      k.startsWith("application_") ||
      k.startsWith("permission_") ||
      [
        "tool:review_work",
        "tool:complete_step",
        "tool:decide_permission",
        "tool:request_decision",
        "tool:submit_application",
        "tool:request_permission",
      ].includes(k),
  ],
  [
    "run",
    (k) =>
      k === "agent_run" ||
      k === "recovered" ||
      k === "correction_escalated" ||
      k === "server_stopped" ||
      k === "tool:count_text",
  ],
  [
    "project",
    (k) =>
      k.startsWith("project_") ||
      k.startsWith("document_") ||
      k.startsWith("trash_") ||
      k.startsWith("round_") ||
      k.startsWith("schedule_"),
  ],
  ["settings", (k) => k.startsWith("settings_")],
  ["data", (k) => k.startsWith("data_")],
  ["settings", (k) => k === "agent_version_changed"],
  ["personnel", (k) => k.startsWith("employee_") || k.startsWith("department_") || k.startsWith("role_")],
  ["report", (k) => k.startsWith("tool:")],
];

export function historyCategory(kind: string): HistoryCategory {
  return RULES.find(([, test]) => test(kind))?.[0] ?? "report";
}

export const HISTORY_CATEGORY_LABELS: Record<HistoryCategory, string> = {
  instruction: "指示",
  report: "報告",
  run: "実行",
  approval: "承認・決裁",
  project: "プロジェクト",
  settings: "設定",
  personnel: "雇用・配置",
  data: "データ管理",
  operation: "操作の記録",
};

export interface HistoryFilter {
  departmentId?: string;
  projectId?: string;
  /** その社員の記録（操作した社員） */
  employeeId?: string;
  category?: string;
  q?: string;
  /** この id より古いものを読む（続きを読むとき） */
  before?: number;
  limit?: number;
}

/**
 * 業務履歴を新しい順に返す。分類は種類から決めるため、種類の一覧で絞ってから分類を確かめる。
 * 解体した部署・解雇した社員・削除したプロジェクトの記録も残して表示する
 */
export function searchHistory(db: DatabaseSync, f: HistoryFilter): HistoryResponse {
  const limit = Math.min(Math.max(f.limit ?? 50, 1), 200);
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (f.departmentId) {
    where.push("h.department_id = ?");
    args.push(f.departmentId);
  }
  if (f.projectId) {
    where.push("h.project_id = ?");
    args.push(f.projectId);
  }
  if (f.employeeId) {
    where.push("h.actor_id = ?");
    args.push(f.employeeId);
  }
  if (f.before) {
    where.push("h.id < ?");
    args.push(f.before);
  }
  if (f.q?.trim()) {
    // 本文・社員名・部署名・プロジェクト名のどれかに含むもの（% と _ は文字として探す）
    const like = `%${f.q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    // 本文の社員は内部の識別子で持っているため、名前・IDが合う社員の識別子でも探す
    const q = f.q.trim().replace(/^@/, "");
    const ids = all<{ id: string }>(
      db,
      "SELECT id FROM employees WHERE instr(name, ?) > 0 OR instr(handle, ?) > 0 OR instr(coalesce(original_handle, ''), ?) > 0",
      q,
      q,
      q,
    ).map((e) => e.id);
    const byPerson = ids.flatMap((id) => [`%<@${id}>%`, `%<who:${id}>%`]);
    where.push(
      `(h.summary LIKE ? ESCAPE '\\' OR e.name LIKE ? ESCAPE '\\' OR d.name LIKE ? ESCAPE '\\' OR p.title LIKE ? ESCAPE '\\'${byPerson.map(() => " OR h.summary LIKE ?").join("")})`,
    );
    args.push(like, like, like, like, ...byPerson);
  }
  if (f.category && f.category in HISTORY_CATEGORY_LABELS) {
    const kinds = all<{ kind: string }>(db, "SELECT DISTINCT kind FROM history")
      .map((r) => r.kind)
      .filter((k) => historyCategory(k) === f.category);
    if (kinds.length === 0) return { items: [], hasMore: false };
    where.push(`h.kind IN (${kinds.map(() => "?").join(", ")})`);
    args.push(...kinds);
  }
  const rows = all<{
    id: number;
    at: string;
    kind: string;
    summary: string;
    actor_id: string | null;
    actor: string | null;
    department_id: string | null;
    dept: string | null;
    dissolved: string | null;
    project_id: string | null;
    title: string | null;
    device: string | null;
  }>(
    db,
    `SELECT h.id, h.at, h.kind, h.summary, h.actor_id, e.name AS actor, h.department_id, d.name AS dept,
            d.status AS dissolved, h.project_id, p.title, h.device
       FROM history h
       LEFT JOIN employees e ON e.id = h.actor_id
       LEFT JOIN departments d ON d.id = h.department_id
       LEFT JOIN projects p ON p.id = h.project_id
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY h.id DESC LIMIT ?`,
    ...args,
    limit + 1,
  );
  const show = renderer(db);
  const items = rows.slice(0, limit).map(
    (r): HistoryItem => ({
      id: r.id,
      at: r.at,
      kind: r.kind,
      category: historyCategory(r.kind),
      summary: show(r.summary),
      actorId: r.actor_id,
      actorName: r.actor,
      departmentId: r.department_id,
      departmentName: r.dept ? (r.dissolved === "dissolved" ? `解体した${r.dept}` : r.dept) : null,
      projectId: r.project_id,
      projectTitle: r.title,
      device: r.device,
    }),
  );
  return { items, hasMore: rows.length > limit };
}

/** 道具に渡した内容の項目名（画面に出す名前） */
const INPUT_LABELS: Record<string, string> = {
  summary: "概要",
  instruction: "依頼文",
  comment: "コメント",
  reason: "理由",
  question: "質問",
  message: "本文",
  text: "本文",
  body: "本文",
  report: "報告",
  steps: "ステップ",
  files: "ファイル",
  documents: "資料",
  grant: "委任した権限",
  options: "選択肢",
  decision: "判断",
  step: "ステップ",
  impact: "影響",
  blocker: "手詰まりの理由",
};

/** 道具に渡した内容を読める文章にする（配列は1行ずつ、ステップは番号と担当つき） */
function inputText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v))
    return v
      .map((x, i) => {
        if (x && typeof x === "object" && "title" in x) {
          const s = x as { title?: unknown; assignee?: unknown; detail?: unknown };
          return `${i + 1}. ${String(s.title)}${s.assignee ? `（${String(s.assignee)}）` : ""}${s.detail ? `\n   ${String(s.detail)}` : ""}`;
        }
        return `・${inputText(x)}`;
      })
      .join("\n");
  return Object.entries(v as Record<string, unknown>)
    .map(([k, x]) => `${INPUT_LABELS[k] ?? k}：${inputText(x)}`)
    .join("\n");
}

/** 業務履歴の1件の詳細。要約から、指示・報告・実行・承認の全文と、実行の設定・関係する資料を開く */
export function historyDetail(db: DatabaseSync, id: number): HistoryDetail | undefined {
  const h = one<{ id: number; kind: string; data: string; task_id: string | null }>(
    db,
    "SELECT id, kind, data, task_id FROM history WHERE id = ?",
    id,
  );
  if (!h) return undefined;
  const show = renderer(db);
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(h.data) as Record<string, unknown>;
  } catch {
    // 古い記録や壊れた記録は、要約だけを出す
  }
  const texts: HistoryDetail["texts"] = [];
  const add = (label: string, text: unknown) => {
    const t = typeof text === "string" ? text.trim() : "";
    if (t && !texts.some((x) => x.text === show(t))) texts.push({ label, text: show(t) });
  };
  const detail: HistoryDetail = { id: h.id, texts, documents: [] };

  // 道具の呼び出し：渡した内容
  if (h.kind.startsWith("tool:") && data.input && typeof data.input === "object")
    for (const [k, v] of Object.entries(data.input as Record<string, unknown>)) add(INPUT_LABELS[k] ?? k, inputText(v));

  // AIの実行：接続先・モデル・設定の版と、出力・失敗の理由
  const agentRunId = typeof data.agentRunId === "string" ? data.agentRunId : undefined;
  const r = agentRunId
    ? one<{
        connector: string;
        model: string | null;
        effort: string | null;
        settings_version: number;
        role_skill_version: number | null;
        personal_skill_version: number | null;
        permissions: string;
        status: "running" | "completed" | "failed" | "aborted";
        cost_usd: number | null;
        subagent_tokens: number | null;
        started_at: string;
        ended_at: string | null;
        result: string;
        error: string;
      }>(db, "SELECT * FROM agent_runs WHERE id = ?", agentRunId)
    : undefined;
  if (r) {
    let capabilities: string[] = [];
    try {
      capabilities = JSON.parse(r.permissions) as string[];
    } catch {
      // 記録がなければ空のまま
    }
    detail.run = {
      connector: r.connector,
      model: r.model,
      effort: r.effort,
      settingsVersion: r.settings_version,
      roleSkillVersion: r.role_skill_version,
      personalSkillVersion: r.personal_skill_version,
      capabilities,
      status: r.status,
      costUsd: r.cost_usd,
      ...(r.subagent_tokens !== null && r.subagent_tokens !== undefined && { subagentTokens: r.subagent_tokens }),
      startedAt: r.started_at,
      endedAt: r.ended_at,
    };
    add("失敗の理由", r.error);
    add("AIの出力", r.result);
  }

  // 作業にひも付く記録：ステップ・担当と、依頼文・報告・レビュー、提出した資料
  if (h.task_id) {
    const t = one<{
      step: string;
      assignee: string | null;
      status: string;
      instruction: string;
      report: string;
      review: string;
    }>(
      db,
      `SELECT s.title AS step, e.name AS assignee, t.status, t.instruction, t.report, t.review
         FROM tasks t JOIN plan_steps s ON s.id = t.step_id LEFT JOIN employees e ON e.id = t.assignee_id
        WHERE t.id = ?`,
      h.task_id,
    );
    if (t) {
      detail.task = { step: t.step, assignee: t.assignee, status: t.status };
      add("依頼文", t.instruction);
      add("報告", t.report);
      add("レビュー", t.review);
    }
    detail.documents = all<{ id: string; title: string; version: number }>(
      db,
      `SELECT d.id, d.title, s.version FROM task_submissions s JOIN documents d ON d.id = s.document_id
        WHERE s.task_id = ? AND d.trashed_at IS NULL ORDER BY s.created_at`,
      h.task_id,
    );
  }
  // CEOの判断：依頼の本文とコメント
  const requestId = typeof data.requestId === "string" ? data.requestId : undefined;
  const req = requestId
    ? one<{ body: string }>(db, "SELECT body FROM ceo_requests WHERE id = ?", requestId)
    : undefined;
  if (req) add("依頼の本文", req.body);
  add("CEOのコメント", data.comment);
  const docId = typeof data.documentId === "string" ? data.documentId : undefined;
  if (docId && !detail.documents.some((d) => d.id === docId)) {
    const d = one<{ id: string; title: string; version: number }>(
      db,
      "SELECT id, title, version FROM documents WHERE id = ? AND trashed_at IS NULL",
      docId,
    );
    if (d) detail.documents.push(d);
  }
  return detail;
}

/**
 * 保存期間（設定 › データ管理）を過ぎた業務履歴を消す。消した件数を返す。
 * 保存期間を変えた・消したという記録は、消したあとに残す
 */
export function purgeHistory(db: DatabaseSync, days: number, at = Date.now()): number {
  if (!(days > 0)) return 0;
  const cutoff = new Date(at - days * 24 * 60 * 60_000).toISOString();
  return Number(db.prepare("DELETE FROM history WHERE at < ?").run(cutoff).changes);
}

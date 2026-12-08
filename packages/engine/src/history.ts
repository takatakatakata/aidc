// 記録 › 業務履歴。会社全体の指示・報告・実行・承認・雇用を、部署・プロジェクト・種類・キーワードで絞り込む。
import type { DatabaseSync } from "node:sqlite";
import type { HistoryCategory, HistoryItem, HistoryResponse } from "@aidc/shared";
import { renderer } from "./names.ts";
import { all } from "./util.ts";

/** 履歴の種類（kind）を、画面で絞り込む分類に分ける。上から順に当てはめる */
const RULES: [HistoryCategory, (k: string) => boolean][] = [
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
  ["run", (k) => k === "agent_run" || k === "recovered" || k === "correction_escalated" || k === "tool:count_text"],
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
};

export interface HistoryFilter {
  departmentId?: string;
  projectId?: string;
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

/**
 * 保存期間（設定 › データ管理）を過ぎた業務履歴を消す。消した件数を返す。
 * 保存期間を変えた・消したという記録は、消したあとに残す
 */
export function purgeHistory(db: DatabaseSync, days: number, at = Date.now()): number {
  if (!(days > 0)) return 0;
  const cutoff = new Date(at - days * 24 * 60 * 60_000).toISOString();
  return Number(db.prepare("DELETE FROM history WHERE at < ?").run(cutoff).changes);
}

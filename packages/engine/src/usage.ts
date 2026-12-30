// 利用枠（要件「使用量の表示」）。Claude Code が実行ごとに出す利用上限の状態を記録し、
// 上限に達したら新しい作業を始めず、リセット予定を過ぎたら回復を確かめて再開する。
import type { DatabaseSync } from "node:sqlite";
import type { AgentStatus, UsageResponse, UsageWindow, WaitingJob } from "@aidc/shared";
import { ACTIVE_PHASES, limitedUntil } from "./queries.ts";
import { all, now, one, run } from "./util.ts";

/** Claude Code が出す枠の1つ（agent の limit イベントの形） */
export interface LimitWindowInput {
  name: string;
  utilization?: number;
  resetsAt?: string;
  status?: string;
}

/** リセット予定が分からないまま上限に達したとき、もう一度試すまでの時間 */
export const LIMIT_RETRY_MS = 15 * 60_000;

const LABELS: Record<string, string> = {
  five_hour: "5時間ごとの枠",
  seven_day: "週の枠",
  seven_day_opus: "週の枠（Opus）",
  seven_day_sonnet: "週の枠（Sonnet）",
};

const reachedStatus = (s?: string) => s === "rejected" || s === "blocked" || s === "exceeded";

/** 実行中に届いた利用枠の状態を記録する。上限に達している枠があれば、そのリセット予定まで新しい作業を止める */
export function recordLimit(db: DatabaseSync, status: string | undefined, windows: LimitWindowInput[]) {
  const reached = windows.filter((w) => reachedStatus(w.status) || (w.utilization ?? 0) >= 1);
  const limited = reachedStatus(status) || reached.length > 0;
  // 上限の枠のリセットのうち最も遅いもの（すべての上限の枠が戻るまで待つ）
  const until = limited
    ? reached
        .map((w) => w.resetsAt)
        .filter((t): t is string => Boolean(t))
        .sort()
        .at(-1)
    : undefined;
  run(
    db,
    "UPDATE usage_state SET status = ?, windows = ?, fetched_at = ?, limited_until = CASE WHEN ? THEN coalesce(?, limited_until) ELSE limited_until END WHERE id = 1",
    status ?? "",
    JSON.stringify(windows),
    now(),
    limited ? 1 : 0,
    until ?? null,
  );
}

/**
 * 実行が利用枠の上限で止まったときに、再開を試す時刻を決めて記録する。
 * すでに記録したリセット予定があればそれを使い、なければ少し待ってから試す
 */
export function markLimited(db: DatabaseSync): string {
  const known = limitedUntil(db);
  const until = known ?? new Date(Date.now() + LIMIT_RETRY_MS).toISOString();
  run(db, "UPDATE usage_state SET limited_until = ? WHERE id = 1", until);
  return until;
}

/** 回復を確かめた（実行が上限で止まらずに終わった）ので、止めていた印を消す */
export function clearLimited(db: DatabaseSync) {
  // リセット予定より前に始めた実行が終わっただけでは、回復とはみなさない
  if (limitedUntil(db)) return;
  run(db, "UPDATE usage_state SET limited_until = NULL WHERE id = 1 AND limited_until IS NOT NULL");
  run(db, "UPDATE manager_events SET wait_reason = '' WHERE wait_reason = 'limit'");
  run(db, "UPDATE tasks SET wait_reason = '' WHERE wait_reason = 'limit'");
}

const activeIn = `(${ACTIVE_PHASES.map((p) => `'${p}'`).join(", ")})`;

/** 利用枠が戻れば動く仕事（部長への出来事と、メンバーへの依頼） */
function waitingJobs(db: DatabaseSync): WaitingJob[] {
  const managers = all<{ dept: string; dname: string; title: string; emp: string; ename: string; kind: string }>(
    db,
    `SELECT d.id AS dept, d.name AS dname, p.title, e.id AS emp, e.name AS ename, min(ev.kind) AS kind
       FROM manager_events ev JOIN project_runs r ON r.id = ev.run_id JOIN projects p ON p.id = r.project_id
       JOIN departments d ON d.id = r.department_id JOIN employees e ON e.id = d.manager_id
      WHERE ev.handled_at IS NULL AND ev.failed_at IS NULL AND r.phase IN ${activeIn} AND r.paused_at IS NULL
      GROUP BY r.id ORDER BY min(ev.created_at)`,
  ).map(
    (m): WaitingJob => ({
      kind: "manager",
      departmentId: m.dept,
      departmentName: m.dname,
      projectTitle: m.title,
      employeeId: m.emp,
      employeeName: m.ename,
      what: "報告や依頼への対応",
    }),
  );
  const members = all<{ dept: string; dname: string; title: string; emp: string; ename: string; seq: number }>(
    db,
    `SELECT d.id AS dept, d.name AS dname, p.title, e.id AS emp, e.name AS ename, s.seq
       FROM tasks t JOIN project_runs r ON r.id = t.run_id JOIN projects p ON p.id = r.project_id
       JOIN departments d ON d.id = r.department_id JOIN employees e ON e.id = t.assignee_id
       JOIN plan_steps s ON s.id = t.step_id
      WHERE t.status = 'queued' AND t.hold = '' AND r.phase IN ${activeIn} AND r.paused_at IS NULL
        AND r.cancel_requested_at IS NULL
      ORDER BY t.created_at`,
  ).map(
    (m): WaitingJob => ({
      kind: "member",
      departmentId: m.dept,
      departmentName: m.dname,
      projectTitle: m.title,
      employeeId: m.emp,
      employeeName: m.ename,
      what: `ステップ${m.seq}の作業`,
    }),
  );
  return [...managers, ...members];
}

/** 今日（PCの時刻帯の0時から）の利用量を、部署ごとに集める。部署のない実行（相談役の部屋と、雇用・権限の案）は相談役にまとめる */
function todayUsage(db: DatabaseSync): UsageResponse["today"] {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  return all<{ dept: string | null; name: string | null; runs: number; cost: number | null; sub: number | null }>(
    db,
    `SELECT r.department_id AS dept, d.name, count(*) AS runs, sum(a.cost_usd) AS cost, sum(a.subagent_tokens) AS sub
       FROM agent_runs a LEFT JOIN project_runs r ON r.id = a.run_id LEFT JOIN departments d ON d.id = r.department_id
      WHERE a.started_at >= ?
      GROUP BY r.department_id ORDER BY runs DESC`,
    start.toISOString(),
  ).map((u) => ({
    departmentId: u.dept,
    name: u.name ?? "相談役",
    runs: u.runs,
    costUsd: u.cost ?? 0,
    // UltraCode のサブエージェントのトークン数（Q127）。使った実行がなければ載せない
    ...(u.sub !== null && { subagentTokens: u.sub }),
  }));
}

export function usageOf(db: DatabaseSync, agent: AgentStatus | undefined): UsageResponse {
  const s = one<{ windows: string; fetched_at: string | null; limited_until: string | null }>(
    db,
    "SELECT windows, fetched_at, limited_until FROM usage_state WHERE id = 1",
  );
  const raw = (s ? JSON.parse(s.windows) : []) as LimitWindowInput[];
  const windows = raw.map(
    (w): UsageWindow => ({
      name: w.name,
      label: LABELS[w.name] ?? w.name,
      percent: typeof w.utilization === "number" ? Math.round(w.utilization * 100) : null,
      resetsAt: w.resetsAt ?? null,
      reached: reachedStatus(w.status) || (w.utilization ?? 0) >= 1,
    }),
  );
  const limited = limitedUntil(db) ?? null;
  // リセット予定を過ぎても、回復を確かめるまでは利用枠待ちとして示す
  const checking = one<{ n: number }>(
    db,
    "SELECT (SELECT count(*) FROM manager_events WHERE wait_reason = 'limit' AND handled_at IS NULL) + (SELECT count(*) FROM tasks WHERE wait_reason = 'limit' AND status = 'queued') AS n",
  )?.n;
  return {
    windows,
    fetchedAt: s?.fetched_at ?? null,
    limitedUntil: limited,
    auth: {
      mode: agent?.mode ?? "claude-code",
      ...(agent?.authMethod && { method: agent.authMethod }),
      ...(agent?.plan && { plan: agent.plan }),
      ...(agent?.loggedIn !== undefined && { loggedIn: agent.loggedIn }),
    },
    waiting: limited || checking ? waitingJobs(db) : [],
    today: todayUsage(db),
  };
}

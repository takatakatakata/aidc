import type { DatabaseSync } from "node:sqlite";
import { nextRuns, parseCron, type Schedule, startAt, untilAt, upcomingRuns } from "@aidc/shared";
import { addHistory, addManagerEvent, type Ctx, ceoId, postMessage } from "./ops.ts";
import { carryPlanGrants } from "./plan-needs.ts";
import { ACTIVE_PHASES, activeRun, employeeById, projectRow, scheduleOf } from "./queries.ts";
import { all, newId, now, one, run } from "./util.ts";

// 定期プロジェクト（要件「定期プロジェクト」「部署の同時進行」）。
// 予定はアプリ内で検知する（OSのCronには登録しない）。1分ごとに予定回を確かめ、同じ予定回は二度処理しない。
// 初回は依頼したときに始め、2回目以降は予定の時刻に始める。前の回が終わっていない、または部署で別のプロジェクトが
// 進行中のときは待機させる（定期プロジェクトごとに一つまで）。待機中の回は、部署が空いたら依頼した順に始める

/** 予定の時刻からこの時間までに気づけば時刻どおり。過ぎていたら「逃した」（スリープなど）として扱う */
export const SLOT_GRACE_MS = 5 * 60_000;
const ISO = (ms: number) => new Date(ms).toISOString();

type Row = NonNullable<ReturnType<typeof projectRow>>;

/** 始めた回と待機中の回の数（回数で終える設定で数える） */
function roundsUsed(db: DatabaseSync, projectId: string) {
  const runs = one<{ n: number }>(db, "SELECT count(*) AS n FROM project_runs WHERE project_id = ?", projectId)?.n ?? 0;
  const waiting = one<{ n: number }>(db, "SELECT count(*) AS n FROM waiting_rounds WHERE project_id = ?", projectId)?.n;
  return runs + (waiting ?? 0);
}

/** 次の予定回（実際の時刻）。終了条件に達していれば null */
export function nextSlot(db: DatabaseSync, p: Row, at: number): string | null {
  const s = scheduleOf(p);
  if (!s) return null;
  const n = upcomingRuns(s, 1, at, roundsUsed(db, p.id))[0];
  return n === undefined ? null : ISO(n);
}

const isActive = (phase: string | undefined) => Boolean(phase && ACTIVE_PHASES.includes(phase as never));

/** プロジェクトの進行中の回 */
function activeRunOf(db: DatabaseSync, projectId: string) {
  return one<{ id: string; phase: string; paused_at: string | null; department_id: string }>(
    db,
    "SELECT id, phase, paused_at, department_id FROM project_runs WHERE project_id = ? ORDER BY seq DESC LIMIT 1",
    projectId,
  );
}

/**
 * 回を始める。初回は部長が計画書を作ってCEOの確認を受ける。2回目以降は前回の計画書を流用し、計画書の確認は行わない
 * （承認段階は、CEOが変更していればそれを使う）。流用できる計画書がなければ初回と同じく計画書から作る
 */
export function startRound(
  ctx: Ctx,
  projectId: string,
  departmentId: string,
  slotAt: string | null,
  opts: { fromRequest?: boolean } = {},
) {
  const p = projectRow(ctx.db, projectId);
  const dept = one<{ name: string; manager_id: string | null }>(
    ctx.db,
    "SELECT name, manager_id FROM departments WHERE id = ?",
    departmentId,
  );
  if (!p || !dept) throw new Error("プロジェクトか部署が見つかりません");
  const seq =
    (one<{ n: number }>(ctx.db, "SELECT max(seq) AS n FROM project_runs WHERE project_id = ?", projectId)?.n ?? 0) + 1;
  const prev =
    seq > 1
      ? one<{ id: string; summary: string }>(
          ctx.db,
          `SELECT pl.id, pl.summary FROM plans pl JOIN project_runs r ON r.id = pl.run_id
            WHERE r.project_id = ? AND pl.status = 'approved' ORDER BY r.seq DESC, pl.revision DESC LIMIT 1`,
          projectId,
        )
      : undefined;
  const runId = newId("run");
  run(
    ctx.db,
    "INSERT INTO project_runs (id, project_id, seq, department_id, phase) VALUES (?, ?, ?, ?, ?)",
    runId,
    projectId,
    seq,
    departmentId,
    prev ? "running" : "planning",
  );
  run(
    ctx.db,
    "UPDATE projects SET status = 'requested', department_id = ?, updated_at = ?, version = version + 1 WHERE id = ?",
    departmentId,
    now(),
    projectId,
  );
  if (slotAt) {
    run(
      ctx.db,
      `INSERT INTO schedule_slots (project_id, slot_at, outcome, run_id) VALUES (?, ?, 'started', ?)
         ON CONFLICT (project_id, slot_at) DO UPDATE SET outcome = 'started', reason = '', run_id = excluded.run_id`,
      projectId,
      slotAt,
      runId,
    );
  }
  const manager = dept.manager_id ? employeeById(ctx.db, dept.manager_id) : undefined;
  const mention = manager ? `@${manager.handle} ` : "";
  const label = seq > 1 ? `プロジェクト「${p.title}」の第${seq}回` : `プロジェクト「${p.title}」`;
  if (prev) {
    const stages = copyPlan(ctx, prev.id, runId, p.approval_steps);
    postMessage(ctx, {
      departmentId,
      runId,
      senderId: ceoId(ctx),
      kind: "request",
      body: `${mention}${label}をお願いします。前回の計画書を流用します（計画書の確認はありません）。ステップ1から始めてください。`,
      mentions: manager ? [manager.id] : [],
    });
    addManagerEvent(
      ctx,
      runId,
      "round_started",
      `定期プロジェクトの第${seq}回が始まりました。前回の承認済みの計画書を流用するため、計画書の確認は不要です。${stages}。ステップ1から request_work でメンバーに依頼してください。前回までの回の成果物と実績書は list_documents・read_document で読めます。題材の重複を避けるなど、必要に応じて参照してください。計画を変える必要があれば submit_plan で出し、CEOの確認を取ってください。`,
    );
  } else {
    postMessage(ctx, {
      departmentId,
      runId,
      senderId: ceoId(ctx),
      kind: "request",
      body: `${mention}${label}をお願いします。計画書を作って確認を依頼してください。`,
      mentions: manager ? [manager.id] : [],
    });
    addManagerEvent(
      ctx,
      runId,
      "project_requested",
      `CEOから${seq > 1 ? `定期プロジェクトの第${seq}回` : "プロジェクト"}が依頼されました。プロジェクトの記載を読み、計画書を作って submit_plan で提出してください。`,
    );
  }
  // 依頼したその場で始めた初回は、依頼の記録（project_requested）で足りる
  if (!opts.fromRequest)
    addHistory(ctx, {
      kind: seq > 1 ? "round_started" : "project_started",
      summary: `${label}を${dept.name}で始めました${prev ? "（前回の計画書を流用）" : ""}`,
      departmentId,
      projectId,
      runId,
    });
  ctx.bus.emit({ topic: "projects", projectId }, { topic: "org" }, { topic: "messages", departmentId });
  return runId;
}

/** 前回の計画書を新しい回に写す。ステップは未着手から。承認段階はCEOの変更があればそれを使う */
function copyPlan(ctx: Ctx, planId: string, runId: string, approvalSteps: string) {
  const plan = one<{ summary: string }>(ctx.db, "SELECT summary FROM plans WHERE id = ?", planId);
  const steps = all<{
    seq: number;
    title: string;
    detail: string;
    assignee_id: string | null;
    deliverable: string;
    check_method: string;
    refs: string;
    needs_approval: number;
    depends_on: string;
    area: string;
    needs: string;
  }>(
    ctx.db,
    "SELECT seq, title, detail, assignee_id, deliverable, check_method, refs, needs_approval, depends_on, area, needs FROM plan_steps WHERE plan_id = ? ORDER BY seq",
    planId,
  );
  const override = approvalSteps ? new Set(JSON.parse(approvalSteps) as number[]) : undefined;
  const dept = one<{ department_id: string }>(ctx.db, "SELECT department_id FROM project_runs WHERE id = ?", runId);
  const newPlan = newId("plan");
  run(
    ctx.db,
    "INSERT INTO plans (id, run_id, revision, summary, status, comment, decided_at) VALUES (?, ?, 1, ?, 'approved', ?, ?)",
    newPlan,
    runId,
    plan?.summary ?? "",
    "前回の計画書を流用",
    now(),
  );
  const approvals: string[] = [];
  for (const s of steps) {
    // 担当がもう部署にいなければ人員待ちにする（部長が人員の追加を依頼する）
    const stillHere =
      s.assignee_id &&
      one<{ id: string }>(
        ctx.db,
        "SELECT id FROM employees WHERE id = ? AND department_id = ? AND status = 'active'",
        s.assignee_id,
        dept?.department_id ?? "",
      );
    const needs = override ? override.has(s.seq) : s.needs_approval === 1;
    if (needs) approvals.push(`ステップ${s.seq}「${s.title}」`);
    run(
      ctx.db,
      `INSERT INTO plan_steps (id, plan_id, seq, title, detail, assignee_id, deliverable, check_method, refs, needs_approval, depends_on, area, needs)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      newId("step"),
      newPlan,
      s.seq,
      s.title,
      s.detail,
      stillHere ? s.assignee_id : null,
      s.deliverable,
      s.check_method,
      s.refs,
      needs ? 1 : 0,
      s.depends_on,
      s.area,
      s.needs,
    );
  }
  carryPlanGrants(ctx, planId, runId);
  return approvals.length
    ? `CEOの承認が必要なステップ：${approvals.join("、")}`
    : "CEOの承認が必要なステップはありません";
}

/** 待機中の回を並べる（定期プロジェクトごとに一つまで） */
function enqueue(ctx: Ctx, projectId: string, departmentId: string, slotAt: string | null) {
  run(
    ctx.db,
    "INSERT INTO waiting_rounds (id, project_id, department_id, slot_at, created_at) VALUES (?, ?, ?, ?, ?)",
    newId("wait"),
    projectId,
    departmentId,
    slotAt,
    now(),
  );
}

function recordSlot(ctx: Ctx, projectId: string, slotAt: string, outcome: "waiting" | "skipped", reason = "") {
  run(
    ctx.db,
    "INSERT INTO schedule_slots (project_id, slot_at, outcome, reason) VALUES (?, ?, ?, ?)",
    projectId,
    slotAt,
    outcome,
    reason,
  );
}

/** 予定回を一つ処理する。始めたら回の id を返す */
function handleSlot(ctx: Ctx, p: Row, slotAt: string): string | undefined {
  if (one(ctx.db, "SELECT 1 AS x FROM schedule_slots WHERE project_id = ? AND slot_at = ?", p.id, slotAt)) return; // 処理済み
  const deptId = p.department_id ?? "";
  const mine = activeRunOf(ctx.db, p.id);
  const mineActive = isActive(mine?.phase);
  if (p.paused_at || (mineActive && mine?.paused_at)) {
    recordSlot(ctx, p.id, slotAt, "skipped", "中断中のため");
    return;
  }
  const dept = one<{ status: string; manager_id: string | null }>(
    ctx.db,
    "SELECT status, manager_id FROM departments WHERE id = ?",
    deptId,
  );
  if (dept?.status !== "active" || !dept.manager_id) {
    recordSlot(ctx, p.id, slotAt, "skipped", dept?.status !== "active" ? "部署が解体されたため" : "部長がいないため");
    return;
  }
  const busy = mineActive || Boolean(activeRun(ctx.db, deptId));
  const waiting = one(ctx.db, "SELECT 1 AS x FROM waiting_rounds WHERE project_id = ?", p.id);
  if (busy || waiting) {
    if (waiting) {
      recordSlot(ctx, p.id, slotAt, "skipped", "前の回が終わっておらず、待機できる回は一つまでのため");
      return;
    }
    enqueue(ctx, p.id, deptId, slotAt);
    recordSlot(
      ctx,
      p.id,
      slotAt,
      "waiting",
      mineActive ? "前の回が終わっていないため待機" : "部署で別のプロジェクトが進行中のため待機",
    );
    return;
  }
  return startRound(ctx, p.id, deptId, slotAt);
}

/**
 * 予定回を確かめる（実行管理が1分ごとに呼ぶ）。予定を逃していたら設定に従い、スキップするか、最新の一回だけを補う。
 * 待機中の回は、部署が空いていれば始める。始めた回があれば true
 */
export function tickSchedules(ctx: Ctx, at = Date.now()): boolean {
  let started = false;
  const due = all<Row>(
    ctx.db,
    `SELECT * FROM projects WHERE schedule != '' AND status = 'requested' AND deleted_at IS NULL
       AND next_slot_at IS NOT NULL AND next_slot_at <= ?`,
    ISO(at),
  );
  for (const p of due) {
    const s = scheduleOf(p) as Schedule;
    const c = parseCron(s.cron);
    if (!c.ok) continue;
    const first = Date.parse(p.next_slot_at ?? "");
    // 次の予定回から今までの予定回（開始日・終了日・回数を反映）
    const until = Math.min(at, untilAt(s) ?? Number.POSITIVE_INFINITY);
    const slots = [first, ...nextRuns(c, s.tz, first, 1000, until)].filter((x) => x >= startAt(s) && x <= until);
    const onTime = slots.filter((x) => at - x <= SLOT_GRACE_MS);
    const missed = slots.filter((x) => at - x > SLOT_GRACE_MS);
    // 逃した回のうち「復帰後に1回だけ実行」で補う回（時刻どおりの回があればそちらを使う）
    const catchUp = s.missed === "catchup" && !onTime.length ? missed.at(-1) : undefined;
    let used = roundsUsed(ctx.db, p.id);
    for (const x of slots) {
      const slotAt = ISO(x);
      if (s.end === "count" && used >= s.count) break;
      if (one(ctx.db, "SELECT 1 AS x FROM schedule_slots WHERE project_id = ? AND slot_at = ?", p.id, slotAt)) continue;
      if (missed.includes(x) && x !== catchUp) {
        recordSlot(
          ctx,
          p.id,
          slotAt,
          "skipped",
          s.missed === "skip"
            ? "予定の時刻にAIDCが動いていなかったため（スリープなど）"
            : "予定の時刻にAIDCが動いていなかったため。復帰後は最新の予定回だけを実行します",
        );
        continue;
      }
      const cur = projectRow(ctx.db, p.id) ?? p;
      if (handleSlot(ctx, cur, slotAt)) started = true;
      used = roundsUsed(ctx.db, p.id);
    }
    const fresh = projectRow(ctx.db, p.id) ?? p;
    const next = nextSlot(ctx.db, fresh, at);
    run(ctx.db, "UPDATE projects SET next_slot_at = ? WHERE id = ?", next, p.id);
    if (!next) finishScheduleIfDone(ctx, p.id);
    ctx.bus.emit({ topic: "projects", projectId: p.id });
  }
  for (const dept of all<{ department_id: string }>(ctx.db, "SELECT DISTINCT department_id FROM waiting_rounds")) {
    if (startWaiting(ctx, dept.department_id)) started = true;
  }
  return started;
}

/** 部署が空いていれば、待機中の回を依頼した順に一つ始める */
export function startWaiting(ctx: Ctx, departmentId: string): string | undefined {
  if (activeRun(ctx.db, departmentId)) return;
  const queue = all<{ id: string; project_id: string; slot_at: string | null }>(
    ctx.db,
    "SELECT id, project_id, slot_at FROM waiting_rounds WHERE department_id = ? ORDER BY created_at, rowid",
    departmentId,
  );
  for (const w of queue) {
    const p = projectRow(ctx.db, w.project_id);
    if (!p || p.deleted_at || p.status === "cancelled" || p.status === "completed") {
      run(ctx.db, "DELETE FROM waiting_rounds WHERE id = ?", w.id);
      continue;
    }
    if (p.paused_at) continue; // 中断中のプロジェクトは再開まで待つ
    run(ctx.db, "DELETE FROM waiting_rounds WHERE id = ?", w.id);
    return startRound(ctx, p.id, departmentId, w.slot_at);
  }
  return undefined;
}

/** 予定がすべて終わり、進行中・待機中の回もなければ、定期プロジェクトを完了にする */
function finishScheduleIfDone(ctx: Ctx, projectId: string) {
  const p = projectRow(ctx.db, projectId);
  if (p?.status !== "requested" || p.next_slot_at) return;
  if (isActive(activeRunOf(ctx.db, projectId)?.phase)) return;
  if (one(ctx.db, "SELECT 1 AS x FROM waiting_rounds WHERE project_id = ?", projectId)) return;
  run(
    ctx.db,
    "UPDATE projects SET status = 'completed', updated_at = ?, version = version + 1 WHERE id = ?",
    now(),
    projectId,
  );
  addHistory(ctx, {
    kind: "schedule_finished",
    summary: `定期プロジェクト「${p.title}」の予定がすべて終わりました`,
    departmentId: p.department_id,
    projectId,
  });
}

/**
 * 回が終わったあと（finishRun から呼ぶ）。定期プロジェクトの回が完了したら、予定が残っていれば依頼済みに戻す。
 * 中止はプロジェクト全体の中止（以後の回も始めない）。最後に、部署で待機中の回を始める
 */
export function afterRunEnded(ctx: Ctx, runId: string, status: "completed" | "cancelled") {
  const r = one<{ project_id: string; department_id: string }>(
    ctx.db,
    "SELECT project_id, department_id FROM project_runs WHERE id = ?",
    runId,
  );
  if (!r) return;
  const p = projectRow(ctx.db, r.project_id);
  if (p?.schedule) {
    if (status === "cancelled") {
      stopSchedule(ctx, p.id);
    } else {
      run(ctx.db, "UPDATE projects SET status = 'requested' WHERE id = ?", p.id);
      finishScheduleIfDone(ctx, p.id);
    }
  }
  startWaiting(ctx, r.department_id);
}

/** 定期実行を止める（中止）。待機中の回を取り除き、次の予定回を消す */
export function stopSchedule(ctx: Ctx, projectId: string) {
  run(ctx.db, "DELETE FROM waiting_rounds WHERE project_id = ?", projectId);
  run(ctx.db, "UPDATE projects SET next_slot_at = NULL WHERE id = ?", projectId);
}

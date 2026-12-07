import type { DatabaseSync } from "node:sqlite";
import type {
  CeoRequest,
  Department,
  DocumentInfo,
  Employee,
  EmployeeState,
  Message,
  Org,
  Plan,
  ProjectDetail,
  ProjectRun,
  ProjectSummary,
  RunPhase,
  Task,
} from "@aidc/shared";
import { capabilityList, deptAllowed, managerRange } from "./permissions.ts";
import { all, now, one } from "./util.ts";

/** 時刻を「15:04」の形にする（実行サービスは利用者のPCで動くため、PCの時刻帯で表す） */
const hm = (iso: string) => new Date(iso).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });

/** 利用枠の上限に達して新しい作業を止めているとき、再開を試す時刻（止めていなければ undefined） */
export function limitedUntil(db: DatabaseSync): string | undefined {
  const t = one<{ t: string | null }>(db, "SELECT limited_until AS t FROM usage_state WHERE id = 1")?.t;
  return t && t > now() ? t : undefined;
}

/** 利用枠待ちの理由（画面とAIに出す） */
export const limitText = (until: string | undefined) =>
  until
    ? `利用枠待ち（${hm(until)}ごろのリセット後、回復を確かめてから始めます）`
    : "利用枠待ち（回復を確かめてから始めます）";

// 画面とAIに渡す形に読み出す。書き込みは commands.ts と tools.ts で行う。

interface EmployeeRow {
  id: string;
  handle: string;
  name: string;
  position: Employee["position"];
  role_id: string;
  role_name: string;
  department_id: string | null;
  model: string | null;
  effort: string | null;
  status: string;
  skill: string;
}

export const ACTIVE_PHASES: RunPhase[] = [
  "planning",
  "plan_review",
  "running",
  "awaiting_approval",
  "completion_review",
];
const activeIn = `(${ACTIVE_PHASES.map((p) => `'${p}'`).join(", ")})`;

export function company(db: DatabaseSync) {
  const row = one<{ name: string; ceo_id: string }>(db, "SELECT name, ceo_id FROM company WHERE id = 1");
  if (!row) throw new Error("会社の情報がありません");
  return { name: row.name, ceoId: row.ceo_id };
}

export function employeeRows(db: DatabaseSync): EmployeeRow[] {
  return all<EmployeeRow>(
    db,
    `SELECT e.id, e.handle, e.name, e.position, e.role_id, r.name AS role_name, e.department_id, e.model, e.effort, e.status, e.skill
       FROM employees e JOIN roles r ON r.id = e.role_id
      ORDER BY CASE e.position WHEN 'ceo' THEN 0 WHEN 'advisor' THEN 1 WHEN 'manager' THEN 2 ELSE 3 END, e.kana`,
  );
}

export function employeeById(db: DatabaseSync, id: string) {
  return employeeRows(db).find((e) => e.id === id);
}

/** @ID（先頭の@は省略可）から在籍中の社員を探す */
export function employeeByHandle(db: DatabaseSync, handle: string) {
  const h = handle.trim().replace(/^@/, "");
  return employeeRows(db).find((e) => e.handle === h && e.status === "active");
}

/** 部署で進行中の回 */
export function activeRun(db: DatabaseSync, departmentId: string) {
  return one<{
    id: string;
    project_id: string;
    phase: RunPhase;
    paused_at: string | null;
    cancel_requested_at: string | null;
  }>(
    db,
    `SELECT id, project_id, phase, paused_at, cancel_requested_at FROM project_runs WHERE department_id = ? AND phase IN ${activeIn} ORDER BY started_at DESC LIMIT 1`,
    departmentId,
  );
}

function employeeState(db: DatabaseSync, e: EmployeeRow): { state: EmployeeState; detail?: string } {
  const working = one<{ id: string }>(
    db,
    "SELECT id FROM agent_runs WHERE employee_id = ? AND status = 'running'",
    e.id,
  );
  if (working) return { state: "作業中" };
  if (e.position === "ceo") {
    const n = one<{ n: number }>(db, "SELECT count(*) AS n FROM ceo_requests WHERE status = 'open'")?.n ?? 0;
    return n > 0 ? { state: "対応待ち", detail: `対応待ち ${n}件` } : { state: "担当なし" };
  }
  if (!e.department_id) return { state: e.position === "advisor" ? "担当なし" : "未配属" };
  const run = activeRun(db, e.department_id);
  if (!run) return { state: "担当なし" };
  if (run.cancel_requested_at)
    return e.position === "manager"
      ? { state: "作業待ち", detail: "中止時点の実績書の作成" }
      : { state: "担当なし", detail: "プロジェクトは中止されました" };
  if (run.paused_at) return { state: "中断中", detail: "CEOがプロジェクトを中断しています" };
  const limited = limitedUntil(db);
  if (e.position === "manager") {
    const pending = one<{
      interrupted: number;
      failed_at: string | null;
      not_before: string | null;
      wait_reason: string;
    }>(
      db,
      "SELECT interrupted, failed_at, not_before, wait_reason FROM manager_events WHERE run_id = ? AND handled_at IS NULL ORDER BY failed_at IS NULL, created_at LIMIT 1",
      run.id,
    );
    if (pending?.failed_at) return { state: "作業待ち", detail: "実行が止まりました。部屋で指示すると動き直します" };
    if (pending && (limited || pending.wait_reason === "limit"))
      return { state: "作業待ち", detail: limitText(limited) };
    if (pending?.interrupted)
      return { state: "確認待ち", detail: "前回の対応が途中で止まりました。状況を確かめてから続けます" };
    if (pending?.not_before && pending.not_before > now())
      return { state: "作業待ち", detail: `${hm(pending.not_before)}ごろにやり直します` };
    // 止まった対応の続き（上）は、CEOの確認待ちの間も行うため、承認待ちより先に示す
    if (run.phase === "plan_review" || run.phase === "awaiting_approval" || run.phase === "completion_review") {
      return { state: "承認待ち", detail: "CEOの確認を待っています" };
    }
    if (pending) return { state: "作業待ち", detail: "報告や依頼への対応" };
    const reported = one<{ id: string }>(db, "SELECT id FROM tasks WHERE run_id = ? AND status = 'reported'", run.id);
    if (reported) return { state: "作業待ち", detail: "メンバーの成果の確認" };
    const last = one<{ status: string }>(
      db,
      "SELECT status FROM agent_runs WHERE run_id = ? AND employee_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1",
      run.id,
      e.id,
    );
    if (last && last.status !== "completed") {
      return { state: "作業待ち", detail: "実行が止まりました。部屋で指示すると動き直します" };
    }
    if (run.phase === "planning") return { state: "作業待ち", detail: "計画書の作成" };
    return { state: "作業待ち", detail: "メンバーの作業を待っています" };
  }
  const task = one<{
    status: string;
    seq: number;
    interrupted: number;
    not_before: string | null;
    hold: string;
    wait_reason: string;
  }>(
    db,
    `SELECT t.status, s.seq, t.interrupted, t.not_before, t.hold, t.wait_reason FROM tasks t JOIN plan_steps s ON s.id = t.step_id
      WHERE t.run_id = ? AND t.assignee_id = ? AND t.status IN ('queued', 'running', 'reported')
      ORDER BY t.created_at DESC LIMIT 1`,
    run.id,
    e.id,
  );
  if (!task) return { state: "担当なし" };
  if (task.status === "reported") return { state: "レビュー待ち", detail: `ステップ${task.seq}の成果` };
  if (task.hold) return { state: "確認待ち", detail: `ステップ${task.seq}：${task.hold}` };
  if (task.status === "queued" && (limited || task.wait_reason === "limit"))
    return { state: "作業待ち", detail: `ステップ${task.seq}の作業：${limitText(limited)}` };
  if (task.interrupted) return { state: "確認待ち", detail: `ステップ${task.seq}の作業が途中で止まりました` };
  if (task.not_before && task.not_before > now())
    return { state: "作業待ち", detail: `ステップ${task.seq}の作業（${hm(task.not_before)}ごろにやり直します）` };
  return { state: "作業待ち", detail: `ステップ${task.seq}の作業` };
}

export function org(db: DatabaseSync): Org {
  const rows = employeeRows(db);
  const employees: Employee[] = rows.map((e) => {
    const s = e.status === "active" ? employeeState(db, e) : { state: "担当なし" as EmployeeState };
    return {
      id: e.id,
      handle: e.handle,
      name: e.name,
      position: e.position,
      roleId: e.role_id,
      roleName: e.role_name,
      departmentId: e.department_id,
      model: e.model,
      effort: e.effort,
      dismissed: e.status !== "active",
      state: s.state,
      ...(s.detail && { stateDetail: s.detail }),
    };
  });
  const departments: Department[] = all<{
    id: string;
    name: string;
    domain: string;
    manager_id: string | null;
    status: string;
  }>(db, "SELECT id, name, domain, manager_id, status FROM departments ORDER BY sort, created_at").map((d) => ({
    id: d.id,
    name: d.name,
    domain: d.domain,
    managerId: d.manager_id,
    memberIds: rows
      .filter((e) => e.department_id === d.id && e.position === "member" && e.status === "active")
      .map((e) => e.id),
    activeProjectId: activeRun(db, d.id)?.project_id ?? null,
    dissolved: d.status !== "active",
    allowed: deptAllowed(db, d.id),
    decisionRange: managerRange(db, d.id),
  }));
  return { company: company(db), departments, employees };
}

interface ProjectRow {
  id: string;
  title: string;
  body: string;
  goal: string;
  completion_approval: number;
  refs: string;
  notes: string;
  status: ProjectSummary["status"];
  department_id: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export function latestRun(db: DatabaseSync, projectId: string) {
  return one<{
    id: string;
    seq: number;
    department_id: string;
    phase: RunPhase;
    manager_session: string | null;
    started_at: string;
    ended_at: string | null;
    paused_at: string | null;
    cancel_requested_at: string | null;
    version: number;
  }>(db, "SELECT * FROM project_runs WHERE project_id = ? ORDER BY seq DESC LIMIT 1", projectId);
}

type PlanRow = { id: string; revision: number; summary: string; status: Plan["status"]; comment: string };
const PLAN_COLUMNS = "id, revision, summary, status, comment";

/** 回の最新の計画書（承認済みがあればそれ、なければ最後に出されたもの） */
export function currentPlan(db: DatabaseSync, runId: string): Plan | null {
  const p =
    one<PlanRow>(
      db,
      `SELECT ${PLAN_COLUMNS} FROM plans WHERE run_id = ? AND status = 'approved' ORDER BY revision DESC LIMIT 1`,
      runId,
    ) ?? one<PlanRow>(db, `SELECT ${PLAN_COLUMNS} FROM plans WHERE run_id = ? ORDER BY revision DESC LIMIT 1`, runId);
  return p ? withSteps(db, p) : null;
}

/** 実行中に出された計画の変更（CEOの確認待ち）。なければ null */
export function proposedPlan(db: DatabaseSync, runId: string): Plan | null {
  const current = currentPlan(db, runId);
  const p = one<PlanRow>(
    db,
    `SELECT ${PLAN_COLUMNS} FROM plans WHERE run_id = ? AND status = 'submitted' ORDER BY revision DESC LIMIT 1`,
    runId,
  );
  return p && p.id !== current?.id ? withSteps(db, p) : null;
}

function withSteps(db: DatabaseSync, p: PlanRow): Plan {
  const steps = all<{
    id: string;
    seq: number;
    title: string;
    detail: string;
    assignee_id: string | null;
    deliverable: string;
    check_method: string;
    needs_approval: number;
    status: Plan["steps"][number]["status"];
    return_count: number;
  }>(db, "SELECT * FROM plan_steps WHERE plan_id = ? ORDER BY seq", p.id);
  return {
    ...p,
    steps: steps.map((s) => ({
      id: s.id,
      seq: s.seq,
      title: s.title,
      detail: s.detail,
      assigneeId: s.assignee_id,
      deliverable: s.deliverable,
      checkMethod: s.check_method,
      needsApproval: s.needs_approval === 1,
      status: s.status,
      returnCount: s.return_count,
    })),
  };
}

type TaskRow = {
  id: string;
  step_id: string;
  assignee_id: string;
  attempt: number;
  instruction: string;
  status: Task["status"];
  report: string;
  review: string;
  blocker: string;
  hold: string;
  grants: string;
  tries: number;
  not_before: string | null;
  interrupted: number;
  wait_reason: Task["waitReason"];
  created_at: string;
  updated_at: string;
};

/** 保存している作業の状態から、実行管理の状態（待機・実行中・確認待ち・完了・失敗・取消）を決める */
export function taskState(t: TaskRow, limited?: string): Pick<Task, "state" | "stateReason" | "stateOwner"> {
  switch (t.status) {
    case "queued":
      if (t.hold)
        return { state: "確認待ち", stateReason: t.hold, stateOwner: t.hold.includes("CEO") ? "CEO" : "部長" };
      if (limited || t.wait_reason === "limit") return { state: "待機", stateReason: limitText(limited) };
      if (t.wait_reason === "login" && t.not_before && t.not_before > now())
        return { state: "待機", stateReason: "Claude Code へのログインを待っています" };
      if (t.interrupted)
        return {
          state: "確認待ち",
          stateReason: "前回の作業が途中で止まり、結果が分かりません。担当者が作業フォルダを確かめてから続けます",
          stateOwner: "メンバー",
        };
      if (t.not_before && t.not_before > now())
        return {
          state: "待機",
          stateReason: `${hm(t.not_before)}ごろに始めます${t.tries ? `（やり直し${t.tries}回目）` : ""}`,
        };
      return { state: "待機", stateReason: "順番を待っています" };
    case "running":
      return { state: "実行中" };
    case "reported":
      return { state: "確認待ち", stateReason: "報告が届いています。部長が成果を確認します", stateOwner: "部長" };
    case "accepted":
      return { state: "完了" };
    case "returned":
      return { state: "完了", stateReason: "差し戻し、やり直しを依頼しました" };
    case "failed":
      if (t.blocker) return { state: "確認待ち", stateReason: `手詰まりの報告：${t.blocker}`, stateOwner: "部長" };
      return { state: "失敗", stateReason: t.report };
    case "cancelled":
      return { state: "取消" };
  }
}

export function tasksOf(db: DatabaseSync, runId: string): Task[] {
  const limited = limitedUntil(db);
  return all<TaskRow>(db, "SELECT * FROM tasks WHERE run_id = ? ORDER BY created_at", runId).map((t) => ({
    id: t.id,
    stepId: t.step_id,
    assigneeId: t.assignee_id,
    attempt: t.attempt,
    instruction: t.instruction,
    status: t.status,
    ...taskState(t, limited),
    tries: t.tries,
    waitReason: t.wait_reason,
    blocker: t.blocker,
    grants: capabilityList(t.grants),
    report: t.report,
    review: t.review,
    createdAt: t.created_at,
    updatedAt: t.updated_at,
  }));
}

export function documentsOf(db: DatabaseSync, where: { runId?: string; id?: string }): DocumentInfo[] {
  const rows = all<{
    id: string;
    title: string;
    kind: DocumentInfo["kind"];
    department_id: string | null;
    run_id: string | null;
    author_id: string | null;
    version: number;
    updated_at: string;
  }>(
    db,
    where.id ? "SELECT * FROM documents WHERE id = ?" : "SELECT * FROM documents WHERE run_id = ? ORDER BY created_at",
    (where.id ?? where.runId) as string,
  );
  return rows.map((d) => ({
    id: d.id,
    title: d.title,
    kind: d.kind,
    departmentId: d.department_id,
    runId: d.run_id,
    authorId: d.author_id,
    version: d.version,
    updatedAt: d.updated_at,
  }));
}

function summary(db: DatabaseSync, p: ProjectRow): ProjectSummary {
  const r = latestRun(db, p.id);
  const plan = r ? currentPlan(db, r.id) : null;
  const approved = plan?.status === "approved";
  return {
    id: p.id,
    title: p.title,
    status: p.status,
    departmentId: p.department_id,
    phase: r?.phase ?? null,
    stepsDone: approved ? plan.steps.filter((s) => s.status === "done").length : 0,
    stepsTotal: approved ? plan.steps.length : 0,
    openRequests: r
      ? (one<{ n: number }>(db, "SELECT count(*) AS n FROM ceo_requests WHERE run_id = ? AND status = 'open'", r.id)
          ?.n ?? 0)
      : 0,
    paused: Boolean(r?.paused_at) && !r?.cancel_requested_at,
    cancelling: Boolean(r?.cancel_requested_at) && r?.phase !== "cancelled",
    version: p.version,
    createdAt: p.created_at,
    updatedAt: p.updated_at,
  };
}

export function projectRow(db: DatabaseSync, id: string) {
  return one<ProjectRow>(db, "SELECT * FROM projects WHERE id = ?", id);
}

export function projects(db: DatabaseSync): ProjectSummary[] {
  return all<ProjectRow>(db, "SELECT * FROM projects ORDER BY created_at DESC").map((p) => summary(db, p));
}

export function project(db: DatabaseSync, id: string): ProjectDetail | undefined {
  const p = projectRow(db, id);
  if (!p) return undefined;
  const r = latestRun(db, id);
  let run: ProjectRun | null = null;
  if (r) {
    const usage = one<{ n: number; cost: number | null }>(
      db,
      "SELECT count(*) AS n, sum(cost_usd) AS cost FROM agent_runs WHERE run_id = ?",
      r.id,
    );
    run = {
      id: r.id,
      seq: r.seq,
      departmentId: r.department_id,
      phase: r.phase,
      startedAt: r.started_at,
      endedAt: r.ended_at,
      plan: currentPlan(db, r.id),
      proposedPlan: proposedPlan(db, r.id),
      planRevisions:
        one<{ n: number }>(db, "SELECT count(*) AS n FROM plans WHERE run_id = ? AND status = 'returned'", r.id)?.n ??
        0,
      tasks: tasksOf(db, r.id),
      documents: documentsOf(db, { runId: r.id }),
      usage: { runs: usage?.n ?? 0, costUsd: usage?.cost ?? 0 },
    };
  }
  return {
    ...summary(db, p),
    body: p.body,
    goal: p.goal,
    completionApproval: p.completion_approval === 1,
    refs: p.refs,
    notes: p.notes,
    run,
    requests: r ? requests(db, { runId: r.id }) : [],
  };
}

interface RequestRow {
  id: string;
  kind: CeoRequest["kind"];
  title: string;
  body: string;
  from_id: string;
  department_id: string | null;
  project_id: string | null;
  plan_id: string | null;
  step_id: string | null;
  status: CeoRequest["status"];
  comment: string;
  options: string;
  choice: number | null;
  data: string;
  version: number;
  created_at: string;
  decided_at: string | null;
}

const toRequest = (r: RequestRow): CeoRequest => ({
  id: r.id,
  kind: r.kind,
  title: r.title,
  body: r.body,
  fromId: r.from_id,
  departmentId: r.department_id,
  projectId: r.project_id,
  planId: r.plan_id,
  stepId: r.step_id,
  status: r.status,
  comment: r.comment,
  options: JSON.parse(r.options) as CeoRequest["options"],
  choice: r.choice,
  application: r.kind === "application" ? (JSON.parse(r.data) as CeoRequest["application"]) : null,
  version: r.version,
  createdAt: r.created_at,
  decidedAt: r.decided_at,
});

const requestSelect = `SELECT q.*, pr.project_id FROM ceo_requests q LEFT JOIN project_runs pr ON pr.id = q.run_id`;

export function requests(db: DatabaseSync, where: { runId?: string; id?: string } = {}): CeoRequest[] {
  if (where.id) return all<RequestRow>(db, `${requestSelect} WHERE q.id = ?`, where.id).map(toRequest);
  if (where.runId) {
    return all<RequestRow>(db, `${requestSelect} WHERE q.run_id = ? ORDER BY q.created_at DESC`, where.runId).map(
      toRequest,
    );
  }
  // 受信箱：未対応を先に、新しい順
  return all<RequestRow>(
    db,
    `${requestSelect} ORDER BY CASE q.status WHEN 'open' THEN 0 ELSE 1 END, q.created_at DESC LIMIT 200`,
  ).map(toRequest);
}

export function messages(db: DatabaseSync, departmentId: string): Message[] {
  return all<{
    id: string;
    department_id: string;
    sender_id: string;
    kind: Message["kind"];
    body: string;
    mentions: string;
    task_id: string | null;
    request_id: string | null;
    document_id: string | null;
    created_at: string;
  }>(
    db,
    "SELECT * FROM messages WHERE department_id = ? AND cleared_at IS NULL ORDER BY created_at, rowid",
    departmentId,
  ).map((m) => ({
    id: m.id,
    departmentId: m.department_id,
    senderId: m.sender_id,
    kind: m.kind,
    body: m.body,
    mentions: JSON.parse(m.mentions) as string[],
    taskId: m.task_id,
    requestId: m.request_id,
    documentId: m.document_id,
    createdAt: m.created_at,
  }));
}

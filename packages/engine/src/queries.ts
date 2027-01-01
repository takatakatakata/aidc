import type { DatabaseSync } from "node:sqlite";
import { LIMIT_REACHED } from "@aidc/agent";
import type {
  Appearance,
  Assignment,
  CeoRequest,
  Department,
  Employee,
  EmployeeDetail,
  EmployeeState,
  Message,
  Org,
  Plan,
  ProjectDetail,
  ProjectRun,
  ProjectSummary,
  Role,
  RoleDetail,
  RoundSummary,
  RunPhase,
  RunUsage,
  Schedule,
  ScheduleSlot,
  Task,
} from "@aidc/shared";
import { describeSchedule, readAppearance } from "@aidc/shared";
import { projectAssets } from "./assets.ts";
import { toolList } from "./claude-tools.ts";
import { fenceOfProject } from "./command-fence.ts";
import { documentsAt, documentsOfRun, projectRefs } from "./library.ts";
import { renderer } from "./names.ts";
import { trialsOfProject } from "./permission-rules.ts";
import { capabilityList, effectiveCapabilities } from "./permissions.ts";
import {
  addBlock,
  dismissBlock,
  dissolveBlock,
  editBlock,
  FIXED_ROLES,
  removeBlock,
  roleDeleteBlock,
  staffingOpen,
} from "./personnel.ts";
import { needsView, planShortages } from "./plan-needs.ts";
import { settingValue } from "./setting-values.ts";
import { requestInstall } from "./tool-install.ts";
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
    ? `使用制限の解除待ち（${hm(until)}ごろのリセット後、回復を確認してから始めます）`
    : "使用制限の解除待ち（回復を確認してから始めます）";

// 画面とAIに渡す形に読み出す。書き込みは commands.ts と tools.ts で行う。

interface EmployeeRow {
  id: string;
  handle: string;
  name: string;
  kana: string;
  position: Employee["position"];
  role_id: string;
  role_name: string;
  department_id: string | null;
  model: string | null;
  effort: string | null;
  status: string;
  skill: string;
  skill_version: number;
  appearance: string | null;
  version: number;
  dismissed_at: string | null;
  original_handle: string | null;
  profile: string;
  authority_note: string;
  capabilities: string;
  tools_off: string;
  seat: number | null;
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
  const row = one<{ name: string; ceo_id: string; version: number }>(
    db,
    "SELECT name, ceo_id, version FROM company WHERE id = 1",
  );
  if (!row) throw new Error("会社の情報がありません");
  return { name: row.name, ceoId: row.ceo_id, version: row.version };
}

export const officeVersion = (db: DatabaseSync) =>
  one<{ v: number }>(db, "SELECT office_version AS v FROM company WHERE id = 1")?.v ?? 1;

export function employeeRows(db: DatabaseSync): EmployeeRow[] {
  return all<EmployeeRow>(
    db,
    `SELECT e.id, e.handle, e.name, e.kana, e.position, e.role_id, r.name AS role_name, e.department_id, e.model, e.effort,
            e.status, e.skill, e.skill_version, e.appearance, e.version, e.dismissed_at, e.original_handle, e.profile,
            e.authority_note, e.capabilities, e.tools_off, e.seat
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

/** 担当者として提出された成果を確認している（部長は報告を受けた成果、レビューの役割のメンバーはレビューのステップ） */
function reviewing(db: DatabaseSync, e: EmployeeRow): boolean {
  if (!e.department_id) return false;
  const run = activeRun(db, e.department_id);
  if (!run) return false;
  if (e.position === "manager")
    return Boolean(one<{ id: string }>(db, "SELECT id FROM tasks WHERE run_id = ? AND status = 'reported'", run.id));
  return e.position === "member" && e.role_id === "role_review";
}

function employeeState(db: DatabaseSync, e: EmployeeRow): { state: EmployeeState; detail?: string } {
  const working = one<{ id: string }>(
    db,
    "SELECT id FROM agent_runs WHERE employee_id = ? AND status = 'running'",
    e.id,
  );
  if (working) return { state: reviewing(db, e) ? "レビュー中" : "作業中" };
  if (e.position === "ceo") {
    // 部署からの依頼と、相談役の部屋の確認待ちの操作の案
    const n =
      one<{ n: number }>(
        db,
        "SELECT (SELECT count(*) FROM ceo_requests WHERE status = 'open') + (SELECT count(*) FROM proposals WHERE status = 'open') AS n",
      )?.n ?? 0;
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
      return { state: "確認待ち", detail: "前回の対応が途中で止まりました。状況を確認してから続けます" };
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

function parseAppearance(json: string | null): Appearance | null {
  if (!json) return null;
  try {
    return readAppearance(JSON.parse(json));
  } catch {
    return null;
  }
}

function toEmployee(db: DatabaseSync, e: EmployeeRow): Employee {
  const worker = e.position === "manager" || e.position === "member";
  const s = e.status === "active" ? employeeState(db, e) : { state: "担当なし" as EmployeeState };
  return {
    id: e.id,
    handle: e.handle,
    name: e.name,
    kana: e.kana,
    position: e.position,
    roleId: e.role_id,
    roleName: e.role_name,
    departmentId: e.department_id,
    model: e.model,
    effort: e.effort,
    dismissed: e.status !== "active",
    dismissedAt: e.dismissed_at,
    originalHandle: e.original_handle,
    appearance: parseAppearance(e.appearance),
    state: s.state,
    ...(s.detail && { stateDetail: s.detail }),
    capabilities: worker ? capabilityList(e.capabilities) : [],
    effective:
      worker && e.status === "active"
        ? effectiveCapabilities(db, {
            employeeId: e.id,
            runId: e.department_id ? (activeRun(db, e.department_id)?.id ?? null) : null,
          })
        : [],
    toolsOff: worker ? toolList(e.tools_off) : [],
    seat: e.seat,
    version: e.version,
  };
}

export function org(db: DatabaseSync): Org {
  const rows = employeeRows(db);
  const employees = rows.map((e) => toEmployee(db, e));
  const departments: Department[] = all<{
    id: string;
    name: string;
    domain: string;
    policy: string;
    manager_id: string | null;
    status: string;
    dissolved_at: string | null;
    room: number | null;
    version: number;
  }>(
    db,
    // どの画面の部署の並びも、オフィスの左の部屋からの順にする（Q133）。解体した部署は最後
    "SELECT id, name, domain, policy, manager_id, status, dissolved_at, room, version FROM departments ORDER BY room IS NULL, room, sort, created_at",
  ).map((d) => {
    const c = { db };
    const add = addBlock(c, d.id);
    const remove = removeBlock(c, d.id);
    const dissolve = dissolveBlock(c, d.id);
    // 部長がいない部署の、前の部長（任命のときに、その権限に合わせるかを選べる。Q121）
    const previous =
      !d.manager_id && d.status === "active"
        ? one<{ employee_id: string }>(
            db,
            "SELECT employee_id FROM assignments WHERE department_id = ? AND position = 'manager' ORDER BY started_at DESC, id DESC LIMIT 1",
            d.id,
          )?.employee_id
        : undefined;
    return {
      id: d.id,
      name: d.name,
      domain: d.domain,
      policy: d.policy,
      managerId: d.manager_id,
      memberIds: rows
        .filter((e) => e.department_id === d.id && e.position === "member" && e.status === "active")
        .map((e) => e.id),
      activeProjectId: activeRun(db, d.id)?.project_id ?? null,
      waitingProjectIds: all<{ project_id: string }>(
        db,
        "SELECT project_id FROM waiting_rounds WHERE department_id = ? ORDER BY created_at, rowid",
        d.id,
      ).map((w) => w.project_id),
      room: d.room,
      dissolved: d.status !== "active",
      dissolvedAt: d.dissolved_at,
      staffingOpen: staffingOpen(c, d.id),
      ...(add && { addBlock: add }),
      ...(remove && { removeBlock: remove }),
      ...(dissolve && { dissolveBlock: dissolve }),
      ...(previous && { previousManagerId: previous }),
      version: d.version,
    };
  });
  return { company: company(db), officeVersion: officeVersion(db), departments, employees };
}

/** 社員の詳細（共通スキルの版と個別スキル、担当中の作業、配置履歴、編集・解雇の可否） */
export function employeeDetail(db: DatabaseSync, id: string): EmployeeDetail | undefined {
  const e = employeeRows(db).find((x) => x.id === id);
  if (!e) return undefined;
  const base = toEmployee(db, e);
  const roleVersion = one<{ v: number }>(db, "SELECT skill_version AS v FROM roles WHERE id = ?", e.role_id)?.v ?? 1;
  const work = all<{ project_id: string; title: string; seq: number; step: string; status: string }>(
    db,
    `SELECT p.id AS project_id, p.title, s.seq, s.title AS step, t.status FROM tasks t
       JOIN plan_steps s ON s.id = t.step_id JOIN project_runs r ON r.id = t.run_id JOIN projects p ON p.id = r.project_id
      WHERE t.assignee_id = ? AND t.status IN ('queued', 'running', 'reported') AND r.phase IN ${activeIn}
      ORDER BY t.created_at`,
    id,
  ).map((w) => ({ projectId: w.project_id, projectTitle: w.title, what: `ステップ${w.seq}「${w.step}」` }));
  if (e.position === "manager" && e.department_id) {
    const r = activeRun(db, e.department_id);
    const p = r ? projectRow(db, r.project_id) : undefined;
    if (r && p) work.unshift({ projectId: p.id, projectTitle: p.title, what: "プロジェクトの管理" });
  }
  const assignments = all<{
    department_id: string | null;
    name: string | null;
    status: string | null;
    position: Employee["position"];
    started_at: string;
    ended_at: string | null;
    reason: string;
  }>(
    db,
    `SELECT a.department_id, d.name, d.status, a.position, a.started_at, a.ended_at, a.reason
       FROM assignments a LEFT JOIN departments d ON d.id = a.department_id
      WHERE a.employee_id = ? ORDER BY a.started_at DESC, a.id DESC`,
    id,
  ).map(
    (a): Assignment => ({
      departmentId: a.department_id,
      departmentName: a.name ? (a.status === "dissolved" ? `解体した${a.name}` : a.name) : "未配属",
      position: a.position,
      startedAt: a.started_at,
      endedAt: a.ended_at,
      reason: a.reason,
    }),
  );
  const edit = editBlock(e);
  const dismiss = dismissBlock(e);
  const unassign = e.department_id ? removeBlock({ db }, e.department_id) : undefined;
  return {
    ...base,
    skill: e.skill,
    skillVersion: e.skill_version,
    roleSkillVersion: roleVersion,
    profile: e.profile,
    authorityNote: e.authority_note,
    work,
    assignments,
    editable: !edit,
    ...(edit && { editBlock: edit }),
    dismissable: !dismiss,
    ...(dismiss && { dismissBlock: dismiss }),
    ...(unassign && { unassignBlock: unassign }),
  };
}

/** 役割の一覧（削除した役割を除く） */
export function roles(db: DatabaseSync): Role[] {
  const people = all<{ id: string; role_id: string }>(db, "SELECT id, role_id FROM employees WHERE status = 'active'");
  return all<{
    id: string;
    name: string;
    position: Role["position"];
    model: string | null;
    effort: string | null;
    skill_version: number;
    builtin: number;
    version: number;
    tools: string;
    tools_off: string;
    updated: string | null;
  }>(
    db,
    `SELECT r.id, r.name, r.position, r.model, r.effort, r.skill_version, r.builtin, r.version, r.tools, r.tools_off,
            (SELECT created_at FROM role_skills s WHERE s.role_id = r.id AND s.version = r.skill_version) AS updated
       FROM roles r WHERE r.deleted_at IS NULL
      ORDER BY CASE r.position WHEN 'ceo' THEN 0 WHEN 'advisor' THEN 1 WHEN 'manager' THEN 2 ELSE 3 END, r.sort`,
  ).map((r) => {
    const block = roleDeleteBlock({ db }, r.id);
    return {
      id: r.id,
      name: r.name,
      position: r.position,
      model: r.model,
      effort: r.effort,
      skillVersion: r.skill_version,
      builtin: r.builtin === 1,
      fixed: FIXED_ROLES.includes(r.id),
      employeeIds: people.filter((p) => p.role_id === r.id).map((p) => p.id),
      tools: r.position === "manager" || r.position === "member" ? toolList(r.tools) : [],
      toolsOff: r.position === "manager" || r.position === "member" ? toolList(r.tools_off) : [],
      ...(block && { deleteBlock: block }),
      version: r.version,
      updatedAt: r.updated ?? "",
    };
  });
}

export function role(db: DatabaseSync, id: string): RoleDetail | undefined {
  const r = roles(db).find((x) => x.id === id);
  if (!r) return undefined;
  const versions = all<{ version: number; created_at: string; author: string | null }>(
    db,
    `SELECT s.version, s.created_at, e.name AS author FROM role_skills s LEFT JOIN employees e ON e.id = s.author_id
      WHERE s.role_id = ? ORDER BY s.version DESC`,
    id,
  ).map((v) => ({ version: v.version, createdAt: v.created_at, authorName: v.author ?? "AIDC" }));
  const skill =
    one<{ body: string }>(db, "SELECT body FROM role_skills WHERE role_id = ? AND version = ?", id, r.skillVersion)
      ?.body ?? "";
  return { ...r, skill, versions };
}

interface ProjectRow {
  id: string;
  deleted_at: string | null;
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
  schedule: string;
  next_slot_at: string | null;
  paused_at: string | null;
  approval_steps: string;
  folder: string;
  permission_mode: string;
  fence: string;
  devices: string;
}

/** 実機での確認に使ってよい端末の印（Q128）。JSON の並び。読めないものは空とする */
export function deviceKeys(text: string | undefined): string[] {
  try {
    const v = JSON.parse(text || "[]") as unknown;
    return Array.isArray(v)
      ? [...new Set(v.filter((x): x is string => typeof x === "string" && /^[0-9a-f]{12}$/.test(x)))]
      : [];
  } catch {
    return [];
  }
}

/** 定期実行の設定（通常のプロジェクトは undefined） */
export const scheduleOf = (p: { schedule: string }): Schedule | undefined =>
  p.schedule ? (JSON.parse(p.schedule) as Schedule) : undefined;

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

/** 保存した依存（番号の JSON の配列）を読む。壊れていれば依存なしとする */
export function parseDeps(text: string): number[] {
  try {
    const v = JSON.parse(text) as unknown;
    return Array.isArray(v) ? v.filter((n): n is number => typeof n === "number") : [];
  } catch {
    return [];
  }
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
    approval_hint: number;
    status: Plan["steps"][number]["status"];
    return_count: number;
    depends_on: string;
    area: string;
    branch: string;
    workdir: string;
    needs: string;
  }>(db, "SELECT * FROM plan_steps WHERE plan_id = ? ORDER BY seq", p.id);
  const place = one<{ run_id: string; project_id: string }>(
    db,
    "SELECT r.id AS run_id, r.project_id FROM plans p JOIN project_runs r ON r.id = p.run_id WHERE p.id = ?",
    p.id,
  );
  // 書き込み先の外への書き込みを止めた記録（業務履歴。M13 段階C）
  const denied = new Map<string, string[]>();
  for (const h of all<{ step_id: string; paths: string }>(
    db,
    `SELECT json_extract(h.data, '$.stepId') AS step_id, json_extract(h.data, '$.paths') AS paths
       FROM history h WHERE h.kind = 'area_denied' AND h.run_id = (SELECT run_id FROM plans WHERE id = ?)
       ORDER BY h.at, h.rowid`,
    p.id,
  )) {
    const list = denied.get(h.step_id) ?? [];
    for (const f of JSON.parse(h.paths) as string[]) if (!list.includes(f)) list.push(f);
    denied.set(h.step_id, list);
  }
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
      approvalHint: s.approval_hint === 1,
      status: s.status,
      returnCount: s.return_count,
      after: parseDeps(s.depends_on),
      area: s.area,
      branch: s.branch,
      workdir: s.workdir,
      deniedWrites: denied.get(s.id) ?? [],
      needs: needsView(
        {
          db,
          runId: place?.run_id ?? "",
          projectId: place?.project_id ?? "",
          // 足りないかは、確認待ちの間だけ調べる（終わったものに、いまの権限を当てはめない）
          employeeId: p.status === "submitted" && s.status !== "done" ? s.assignee_id : null,
        },
        s.needs,
      ),
    })),
    shortages: p.status === "submitted" ? planShortages(db, p.id) : [],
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
  // 部長がいま扱っている報告（部長は届いた出来事を1件ずつ扱う）
  const reviewing = one<{ task_id: string | null; started_at: string }>(
    db,
    `SELECT e.task_id, a.started_at FROM agent_runs a JOIN manager_events e ON e.id = a.event_id
      WHERE a.run_id = ? AND a.status = 'running' AND e.task_id IS NOT NULL LIMIT 1`,
    runId,
  );
  return all<TaskRow>(db, "SELECT * FROM tasks WHERE run_id = ? ORDER BY created_at", runId).map((t) => ({
    id: t.id,
    stepId: t.step_id,
    assigneeId: t.assignee_id,
    attempt: t.attempt,
    instruction: t.instruction,
    status: t.status,
    ...taskState(t, limited),
    ...(reviewing?.task_id === t.id &&
      (t.status === "reported" || t.status === "accepted") && { reviewingSince: reviewing.started_at }),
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

function summary(db: DatabaseSync, p: ProjectRow): ProjectSummary {
  const r = latestRun(db, p.id);
  const sched = scheduleOf(p);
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
    working: r
      ? (one<{ n: number }>(db, "SELECT count(*) AS n FROM tasks WHERE run_id = ? AND status = 'running'", r.id)?.n ??
        0)
      : 0,
    openRequests: r
      ? (one<{ n: number }>(db, "SELECT count(*) AS n FROM ceo_requests WHERE run_id = ? AND status = 'open'", r.id)
          ?.n ?? 0)
      : 0,
    paused: (Boolean(r?.paused_at) && !r?.cancel_requested_at) || Boolean(p.paused_at),
    cancelling: Boolean(r?.cancel_requested_at) && r?.phase !== "cancelled",
    recurring: sched ? describeSchedule(sched) : "",
    nextRunAt: p.status === "completed" || p.status === "cancelled" ? null : p.next_slot_at,
    waiting: Boolean(one<{ id: string }>(db, "SELECT id FROM waiting_rounds WHERE project_id = ?", p.id)),
    permissionModeEffective:
      (p.permission_mode || settingValue(db, "access.permissionMode")) === "ask" ? "ask" : "auto",
    fenceEffective: fenceOfProject(db, p.id),
    version: p.version,
    createdAt: p.created_at,
    updatedAt: p.updated_at,
    endedAt: p.status === "completed" || p.status === "cancelled" ? (r?.ended_at ?? p.updated_at) : null,
  };
}

export function projectRow(db: DatabaseSync, id: string) {
  return one<ProjectRow>(db, "SELECT * FROM projects WHERE id = ?", id);
}

export function projects(db: DatabaseSync): ProjectSummary[] {
  return all<ProjectRow>(db, "SELECT * FROM projects WHERE deleted_at IS NULL ORDER BY created_at DESC").map((p) =>
    summary(db, p),
  );
}

/** 回の AI の使い方：実行の回数、利用枠の上限で止まった回数と時間、週の枠の使用率の始めと今（要件 Q083） */
export function runUsage(db: DatabaseSync, runId: string): RunUsage {
  const rows = all<{
    reason: string;
    error: string;
    started_at: string;
    ended_at: string | null;
    usage: string;
    cost_usd: number | null;
    subagent_tokens: number | null;
  }>(
    db,
    "SELECT reason, error, started_at, ended_at, usage, cost_usd, subagent_tokens FROM agent_runs WHERE run_id = ? ORDER BY started_at",
    runId,
  );
  let limitStops = 0;
  let limitMs = 0;
  const week: number[] = [];
  rows.forEach((a, i) => {
    // 枠の名前の入る文言を上限と見分けられなかった版の記録（M20 段階C の見本）も、文言から数える
    if (a.reason === "limit" || (a.reason === "error" && LIMIT_REACHED.test(a.error))) {
      limitStops++;
      // 止まっていた時間：上限で止まった実行の終わりから、次の実行の始まりまで（まだなければ今まで）
      const from = Date.parse(a.ended_at ?? a.started_at);
      const next = rows.slice(i + 1).find((b) => Date.parse(b.started_at) >= from);
      limitMs += Math.max(0, (next ? Date.parse(next.started_at) : Date.now()) - from);
    }
    try {
      const w = (JSON.parse(a.usage || "[]") as { name?: string; utilization?: number }[]).find(
        (x) => x.name === "seven_day" && typeof x.utilization === "number",
      );
      if (w?.utilization !== undefined) week.push(Math.round(w.utilization * 100));
    } catch {
      // 読めない記録は使わない
    }
  });
  return {
    runs: rows.length,
    costUsd: rows.reduce((n, a) => n + (a.cost_usd ?? 0), 0),
    // UltraCode のサブエージェントのトークン数（料金には入らない。Q127）。使った回がなければ載せない
    ...(rows.some((a) => a.subagent_tokens !== null) && {
      subagentTokens: rows.reduce((n, a) => n + (a.subagent_tokens ?? 0), 0),
    }),
    limitStops,
    limitMinutes: Math.round(limitMs / 60_000),
    week: week.length ? { first: week[0] ?? 0, last: week.at(-1) ?? 0 } : null,
  };
}

export function project(db: DatabaseSync, id: string): ProjectDetail | undefined {
  const p = projectRow(db, id);
  if (!p || p.deleted_at) return undefined;
  const r = latestRun(db, id);
  let run: ProjectRun | null = null;
  if (r) {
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
      documents: documentsOfRun(db, r.id),
      usage: runUsage(db, r.id),
    };
  }
  const waiting = one<{ slot_at: string | null; created_at: string }>(
    db,
    "SELECT slot_at, created_at FROM waiting_rounds WHERE project_id = ?",
    p.id,
  );
  return {
    ...summary(db, p),
    body: p.body,
    goal: p.goal,
    completionApproval: p.completion_approval === 1,
    refs: p.refs,
    refDocs: projectRefs(db, p.id),
    assets: projectAssets(db, p.id),
    notes: p.notes,
    run,
    requests: r ? requests(db, { runId: r.id }) : [],
    schedule: scheduleOf(p) ?? null,
    rounds: p.schedule ? rounds(db, p.id) : [],
    slots: all<{ slot_at: string; outcome: ScheduleSlot["outcome"]; reason: string; seq: number | null }>(
      db,
      `SELECT s.slot_at, s.outcome, s.reason, r.seq FROM schedule_slots s LEFT JOIN project_runs r ON r.id = s.run_id
        WHERE s.project_id = ? ORDER BY s.slot_at DESC LIMIT 50`,
      p.id,
    ).map((x) => ({ slotAt: x.slot_at, outcome: x.outcome, reason: x.reason, runSeq: x.seq })),
    waitingRound: waiting ? { slotAt: waiting.slot_at, since: waiting.created_at } : null,
    approvalSteps: p.approval_steps ? (JSON.parse(p.approval_steps) as number[]) : null,
    folder: p.folder,
    permissionMode: p.permission_mode === "ask" || p.permission_mode === "auto" ? p.permission_mode : "",
    fence: p.fence === "standard" || p.fence === "wide" || p.fence === "none" ? p.fence : "",
    standardTrials: trialsOfProject(db, p.id),
    devices: deviceKeys(p.devices),
  };
}

/** 定期プロジェクトの各回（新しい順） */
function rounds(db: DatabaseSync, projectId: string): RoundSummary[] {
  return all<{
    id: string;
    seq: number;
    phase: RunPhase;
    started_at: string;
    ended_at: string | null;
    slot_at: string | null;
    record_id: string | null;
    docs: number;
  }>(
    db,
    `SELECT r.id, r.seq, r.phase, r.started_at, r.ended_at,
        (SELECT s.slot_at FROM schedule_slots s WHERE s.run_id = r.id) AS slot_at,
        (SELECT d.id FROM documents d WHERE d.run_id = r.id AND d.kind = 'record' ORDER BY d.created_at DESC LIMIT 1) AS record_id,
        (SELECT count(*) FROM documents d WHERE d.run_id = r.id AND d.trashed_at IS NULL) AS docs
      FROM project_runs r WHERE r.project_id = ? ORDER BY r.seq DESC`,
    projectId,
  ).map((r) => ({
    id: r.id,
    seq: r.seq,
    phase: r.phase,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    slotAt: r.slot_at,
    recordId: r.record_id,
    documents: r.docs,
  }));
}

interface RequestRow {
  id: string;
  run_id: string | null;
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
  decided_device: string | null;
}

/**
 * 確認の対象の資料。部長が依頼に添えた資料（Q129）を先に、承認段階はそのステップで提出された資料
 * （資料ごとに最後に提出した版）、完了承認は回の成果物
 */
function requestDocuments(db: DatabaseSync, r: RequestRow): CeoRequest["documents"] {
  const attached = all<{ id: string; version: number }>(
    db,
    "SELECT document_id AS id, version FROM ceo_request_documents WHERE request_id = ? ORDER BY seq",
    r.id,
  );
  return documentsAt(db, [...attached, ...relatedDocuments(db, r)]);
}

function relatedDocuments(db: DatabaseSync, r: RequestRow): { id: string; version: number }[] {
  type Row = { document_id: string; version: number; title: string };
  const map = (rows: Row[]) => rows.map((a) => ({ id: a.document_id, version: a.version }));
  if (r.kind === "stage_approval" && r.step_id)
    return map(
      all<Row>(
        db,
        `SELECT s.document_id, MAX(s.version) AS version, d.title
           FROM task_submissions s JOIN tasks t ON t.id = s.task_id JOIN documents d ON d.id = s.document_id
          WHERE t.step_id = ? AND d.trashed_at IS NULL
          GROUP BY s.document_id ORDER BY MIN(s.created_at), d.title`,
        r.step_id,
      ),
    );
  if (r.kind === "completion_approval" && r.run_id)
    return map(
      all<Row>(
        db,
        `SELECT id AS document_id, version, title FROM documents
          WHERE run_id = ? AND kind = 'deliverable' AND trashed_at IS NULL ORDER BY created_at, title`,
        r.run_id,
      ),
    );
  return [];
}

const toRequest =
  (db: DatabaseSync, show: (t: string) => string) =>
  (r: RequestRow): CeoRequest => ({
    id: r.id,
    kind: r.kind,
    title: show(r.title),
    body: show(r.body),
    fromId: r.from_id,
    departmentId: r.department_id,
    projectId: r.project_id,
    planId: r.plan_id,
    stepId: r.step_id,
    status: r.status,
    comment: show(r.comment),
    options: JSON.parse(r.options) as CeoRequest["options"],
    choice: r.choice,
    application: r.kind === "application" ? (JSON.parse(r.data) as CeoRequest["application"]) : null,
    staffing: r.kind === "staffing" ? (JSON.parse(r.data) as CeoRequest["staffing"]) : null,
    toolInstall: r.kind === "tool_install" || r.kind === "tool_use" ? requestInstall(db, r.data) : null,
    documents: requestDocuments(db, r).map((d) => ({ ...d, title: show(d.title) })),
    version: r.version,
    createdAt: r.created_at,
    decidedAt: r.decided_at,
    decidedDevice: r.decided_device,
  });

const requestSelect = `SELECT q.*, pr.project_id FROM ceo_requests q LEFT JOIN project_runs pr ON pr.id = q.run_id`;

export function requests(db: DatabaseSync, where: { runId?: string; id?: string } = {}): CeoRequest[] {
  const map = toRequest(db, renderer(db));
  if (where.id) return all<RequestRow>(db, `${requestSelect} WHERE q.id = ?`, where.id).map(map);
  if (where.runId) {
    return all<RequestRow>(db, `${requestSelect} WHERE q.run_id = ? ORDER BY q.created_at DESC`, where.runId).map(map);
  }
  // 受信箱：未対応を先に、新しい順
  return all<RequestRow>(
    db,
    `${requestSelect} ORDER BY CASE q.status WHEN 'open' THEN 0 ELSE 1 END, q.created_at DESC LIMIT 200`,
  ).map(map);
}

export function messages(db: DatabaseSync, departmentId: string): Message[] {
  const show = renderer(db);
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
    tag: string;
    created_at: string;
  }>(
    db,
    "SELECT * FROM messages WHERE department_id = ? AND cleared_at IS NULL ORDER BY created_at, rowid",
    departmentId,
  ).map((m) => ({
    attachments:
      m.kind === "report" && m.task_id
        ? documentsAt(
            db,
            all<{ id: string; version: number }>(
              db,
              `SELECT s.document_id AS id, s.version FROM task_submissions s JOIN documents d ON d.id = s.document_id
                WHERE s.task_id = ? ORDER BY s.created_at, d.title`,
              m.task_id,
            ),
          ).map((d) => ({ ...d, title: show(d.title) }))
        : [],
    id: m.id,
    departmentId: m.department_id,
    senderId: m.sender_id,
    kind: m.kind,
    body: show(m.body),
    mentions: JSON.parse(m.mentions) as string[],
    taskId: m.task_id,
    requestId: m.request_id,
    documentId: m.document_id,
    ...(m.tag === "celebrate" ? { tag: "celebrate" as const } : {}),
    createdAt: m.created_at,
  }));
}

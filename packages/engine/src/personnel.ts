// 人事と組織の操作（要件定義書「雇用・配置・交代」「プロジェクト進行中の人員変更」「新規雇用」「社員の詳細・編集・解雇」
// 「IDの再利用」「人事 › 部署」「部署の解体」「人事 › 役割」「会社情報」）。CEOが人事の機能で行う。部長は雇用・配置を行わない。
// どの操作も状態の版を確かめ（PCとスマホから同時に操作されうるため）、業務履歴の「雇用・配置」に残す。

import type {
  Capability,
  CompanyInput,
  DepartmentCapabilitiesInput,
  DepartmentInput,
  EmployeeEditInput,
  HandleCheck,
  HireInput,
  Position,
  RoleInput,
} from "@aidc/shared";
import {
  addCapability,
  isBasicCapability,
  isToolCapability,
  MAX_MEMBERS,
  readAppearance,
  splitGithubCapability,
} from "@aidc/shared";
import { toolList } from "./claude-tools.ts";
import { handleProblem, reassignedHandle, who } from "./names.ts";
import { settleOffice } from "./office.ts";
import { addHistory, addManagerEvent, type Ctx, ceoId, postMessage } from "./ops.ts";
import { capabilityLabel, capabilityList, defaultCapabilities, isDefaultTool, parseCapability } from "./permissions.ts";
import { activeRun, employeeById } from "./queries.ts";
import { moveToTrash } from "./trash.ts";
import { all, newId, now, OperationError, one, run, STALE_MESSAGE, tx } from "./util.ts";

const MODELS = ["fable", "opus", "sonnet", "haiku"];
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
/** 役職に対応し、削除できない役割 */
export const FIXED_ROLES = ["role_executive", "role_advisor", "role_management"];
export const MANAGEMENT_ROLE = "role_management";

const POSITION_LABEL: Record<Position, string> = { ceo: "CEO", advisor: "相談役", manager: "部長", member: "メンバー" };

const text = (v: unknown, label: string, max = 2000) => {
  if (typeof v !== "string" || !v.trim()) throw new OperationError(`${label}を入力してください`);
  if (v.trim().length > max) throw new OperationError(`${label}は${max}文字までにしてください`);
  return v.trim();
};
const opt = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const checkVersion = (current: number | undefined, given: unknown) => {
  if (current === undefined) throw new OperationError("見つかりません", 404);
  if (typeof given !== "number" || given !== current) throw new OperationError(STALE_MESSAGE, 409, true);
};

/** PCでだけ行う操作（解雇・解体・完了したプロジェクトの削除など。乗っ取られたときの被害が大きいもの） */
export function pcOnly(ctx: Ctx, what: string) {
  if (ctx.device && ctx.device !== "PC") throw new OperationError(`${what}はPCで行います`, 403);
}

function model(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "string" || !MODELS.includes(v))
    throw new OperationError("モデルは Fable・Opus・Sonnet・Haiku から選んでください");
  return v;
}
function effort(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "string" || !EFFORTS.includes(v))
    throw new OperationError("effort レベルは 低・中・高・最大 から選んでください");
  return v;
}
/** 社員に持たせられる権限：基本の権限、接続の権限、スキル・プラグイン・MCP */
function capsOf(v: unknown): Capability[] {
  if (!Array.isArray(v)) return [];
  return (
    v
      .flatMap((x) => parseCapability(x) ?? [])
      // スキルとプラグインは初めから全員が使えるので、社員の権限としては持たない（外したものだけを覚える。Q125）
      .filter(
        (c) =>
          isBasicCapability(c) || splitGithubCapability(c) !== undefined || (isToolCapability(c) && !isDefaultTool(c)),
      )
      .reduce<Capability[]>((list, c) => addCapability(list, c), [])
  );
}

/** 権限の変更を、足したものと外したもので示す（業務履歴） */
function capsChange(before: Capability[], after: Capability[]): string {
  const names = (list: Capability[]) => list.map(capabilityLabel).join("、");
  const added = after.filter((c) => !before.includes(c));
  const removed = before.filter((c) => !after.includes(c));
  return [added.length && `追加 ${names(added)}`, removed.length && `外す ${names(removed)}`]
    .filter(Boolean)
    .join("／");
}

/** 社員の権限を保存する。変わらなければ何もしない（変わったら、業務履歴に書く文を返す） */
function saveCaps(ctx: Ctx, id: string, v: unknown): string {
  const before = capabilityList(
    one<{ capabilities: string }>(ctx.db, "SELECT capabilities FROM employees WHERE id = ?", id)?.capabilities,
  );
  const after = capsOf(v);
  const change = capsChange(before, after);
  if (change)
    run(ctx.db, "UPDATE employees SET capabilities = ?, version = version + 1 WHERE id = ?", JSON.stringify(after), id);
  return change;
}

interface EmpRow {
  id: string;
  handle: string;
  name: string;
  position: Position;
  role_id: string;
  department_id: string | null;
  status: string;
  version: number;
  skill: string;
  skill_version: number;
}
const empRow = (ctx: Ctx, id: string) =>
  one<EmpRow>(
    ctx.db,
    "SELECT id, handle, name, position, role_id, department_id, status, version, skill, skill_version FROM employees WHERE id = ?",
    id,
  );

interface DeptRow {
  id: string;
  name: string;
  manager_id: string | null;
  status: string;
  version: number;
}
const deptRow = (ctx: Ctx, id: string) =>
  one<DeptRow>(ctx.db, "SELECT id, name, manager_id, status, version FROM departments WHERE id = ?", id);

// ── ID ─────────────────────────────

/** IDを確かめる。在籍中の社員が使っていれば使えず、解雇済みの社員が使っていれば付け替え先を示す */
export function checkHandle(ctx: Pick<Ctx, "db">, raw: unknown, selfId?: string): HandleCheck {
  const handle = typeof raw === "string" ? raw.trim().replace(/^@/, "") : "";
  const problem = handleProblem(handle);
  if (problem) return { handle, problem };
  const users = all<{ id: string; name: string; status: string }>(
    ctx.db,
    "SELECT id, name, status FROM employees WHERE handle = ? AND id != ?",
    handle,
    selfId ?? "",
  );
  const active = users.find((u) => u.status === "active");
  if (active) return { handle, problem: `@${handle} は${active.name}が使っています` };
  const gone = users.find((u) => u.status !== "active");
  if (gone)
    return {
      handle,
      reuse: { employeeId: gone.id, name: gone.name, newHandle: reassignedHandle(ctx.db, handle) },
    };
  return { handle };
}

/**
 * IDを使う。解雇済みの社員が使っていたIDなら、その社員のIDを ID_n に付け替える（登録・保存した時点で行う）。
 * 過去の記録は内部の識別子でひも付けているため、付け替え後のIDで表示され、新しい社員と取り違えない
 */
function claimHandle(ctx: Ctx, raw: unknown, selfId?: string): string {
  const c = checkHandle(ctx, raw, selfId);
  if (c.problem) throw new OperationError(c.problem, c.problem.includes("使っています") ? 409 : 400);
  if (c.reuse) {
    run(
      ctx.db,
      "UPDATE employees SET handle = ?, version = version + 1 WHERE id = ?",
      c.reuse.newHandle,
      c.reuse.employeeId,
    );
    addHistory(ctx, {
      kind: "employee_handle_reassigned",
      summary: `解雇済みの${c.reuse.name}のIDを「${c.handle}」から「${c.reuse.newHandle}」に付け替えました（「${c.handle}」を新しく使うため）`,
      actorId: ceoId(ctx),
      data: { employeeId: c.reuse.employeeId, from: c.handle, to: c.reuse.newHandle },
    });
  }
  return c.handle;
}

// ── 配置の条件 ─────────────────────────────

const memberCount = (ctx: Pick<Ctx, "db">, deptId: string) =>
  one<{ n: number }>(
    ctx.db,
    "SELECT count(*) AS n FROM employees WHERE department_id = ? AND position = 'member' AND status = 'active'",
    deptId,
  )?.n ?? 0;

/** 部長からの人員の追加依頼が対応中か */
export const staffingOpen = (ctx: Pick<Ctx, "db">, deptId: string) =>
  Boolean(
    one<{ id: string }>(
      ctx.db,
      "SELECT id FROM ceo_requests WHERE department_id = ? AND kind = 'staffing' AND status = 'open' LIMIT 1",
      deptId,
    ),
  );

/** メンバーを追加（アサイン・新規雇用）できないときの理由 */
export function addBlock(ctx: Pick<Ctx, "db">, deptId: string): string | undefined {
  const d = one<{ status: string }>(ctx.db, "SELECT status FROM departments WHERE id = ?", deptId);
  if (!d) return "部署が見つかりません";
  if (d.status !== "active") return "解体した部署です";
  if (memberCount(ctx, deptId) >= MAX_MEMBERS) return `メンバーは${MAX_MEMBERS}人までです`;
  if (activeRun(ctx.db, deptId) && !staffingOpen(ctx, deptId))
    return "プロジェクトの進行中は、部長から人員の追加を求められたときだけ追加できます";
  return undefined;
}

/** メンバー・部長を外せないときの理由 */
export function removeBlock(ctx: Pick<Ctx, "db">, deptId: string): string | undefined {
  if (activeRun(ctx.db, deptId)) return "プロジェクトの進行中（中断中を含む）は外せません";
  return undefined;
}

/** 部署を解体できないときの理由 */
export function dissolveBlock(ctx: Pick<Ctx, "db">, deptId: string): string | undefined {
  const d = one<{ status: string }>(ctx.db, "SELECT status FROM departments WHERE id = ?", deptId);
  if (d?.status !== "active") return "解体済みです";
  if (activeRun(ctx.db, deptId)) return "進行中のプロジェクトがあるため解体できません。先に完了するか中止してください";
  if (one(ctx.db, "SELECT 1 AS x FROM waiting_rounds WHERE department_id = ?", deptId))
    return "待機中の定期プロジェクトがあるため解体できません。先に中止してください";
  if (
    one(
      ctx.db,
      "SELECT 1 AS x FROM projects WHERE department_id = ? AND schedule != '' AND status = 'requested' AND deleted_at IS NULL",
      deptId,
    )
  )
    return "定期実行中のプロジェクトがあるため解体できません。先に中止してください";
  return undefined;
}

function startAssignment(ctx: Ctx, e: { id: string; position: Position }, deptId: string, reason: string) {
  run(
    ctx.db,
    "INSERT INTO assignments (employee_id, department_id, position, started_at, reason) VALUES (?, ?, ?, ?, ?)",
    e.id,
    deptId,
    e.position,
    now(),
    reason,
  );
}
function endAssignment(ctx: Ctx, employeeId: string, reason: string) {
  run(
    ctx.db,
    "UPDATE assignments SET ended_at = ?, reason = CASE WHEN reason = '' THEN ? ELSE reason || '／' || ? END WHERE employee_id = ? AND ended_at IS NULL",
    now(),
    reason,
    reason,
    employeeId,
  );
}

/** 進行中のプロジェクトに人員が加わったら、部長に知らせる（計画の担当に入れられるように） */
function tellManager(ctx: Ctx, deptId: string, e: { handle: string }, roleName: string) {
  const r = activeRun(ctx.db, deptId);
  if (!r) return;
  addManagerEvent(
    ctx,
    r.id,
    "staff_added",
    `CEOが @${e.handle}（役割：${roleName}）を部署に配属しました。人員の追加依頼に対応したものです。計画の担当に入れて進めてください（担当を変えるときは submit_plan で計画書を出し直します）。`,
  );
}

const roleName = (ctx: Ctx, id: string) =>
  one<{ name: string }>(ctx.db, "SELECT name FROM roles WHERE id = ?", id)?.name ?? "";

/** 部署に配置する（未配属の在籍中の社員だけ） */
function placeInto(ctx: Ctx, e: EmpRow, dept: DeptRow, reason: string) {
  if (e.status !== "active") throw new OperationError(`${e.name}は解雇済みです`, 409);
  if (e.position !== "member" && e.position !== "manager")
    throw new OperationError(`${POSITION_LABEL[e.position]}は部署に配置できません`);
  if (e.department_id) throw new OperationError(`${e.name}はすでに部署に配属されています。先に外してください`, 409);
  if (e.position === "manager") {
    if (dept.manager_id)
      throw new OperationError(`${dept.name}にはすでに部長がいます（部長は一部署に一人の専任です）`, 409);
    run(ctx.db, "UPDATE departments SET manager_id = ?, version = version + 1 WHERE id = ?", e.id, dept.id);
  } else {
    const block = addBlock(ctx, dept.id);
    if (block) throw new OperationError(block, 409);
  }
  run(ctx.db, "UPDATE employees SET department_id = ?, version = version + 1 WHERE id = ?", dept.id, e.id);
  settleOffice(ctx.db);
  startAssignment(ctx, e, dept.id, reason);
  if (e.position === "member") tellManager(ctx, dept.id, e, roleName(ctx, e.role_id));
  addHistory(ctx, {
    kind: "employee_assigned",
    summary: `${who(e.id)}を${dept.name}に${e.position === "manager" ? "部長として" : ""}配属`,
    actorId: ceoId(ctx),
    departmentId: dept.id,
    data: { employeeId: e.id },
  });
}

// ── 雇用 ─────────────────────────────

/**
 * 新規雇用。役職はメンバーか部長（CEOと相談役は対象外）。役割は人事 › 役割の一覧から選び、部長は「マネジメント」。
 * 見た目は必須。所属部署を選べば配属まで行う（配置の条件はメンバーの追加と同じ）
 */
export function hire(ctx: Ctx, input: HireInput): string {
  return tx(ctx.db, () => {
    const position = input.position;
    if (position !== "member" && position !== "manager") throw new OperationError("雇用できる役職はメンバーと部長です");
    const name = text(input.name, "名前", 40);
    const appearance = readAppearance(input.appearance);
    if (!appearance) throw new OperationError("見た目を作ってください（見た目は必須です）");
    const roleId = position === "manager" ? MANAGEMENT_ROLE : String(input.roleId ?? "");
    const role = one<{ id: string; position: string; deleted_at: string | null }>(
      ctx.db,
      "SELECT id, position, deleted_at FROM roles WHERE id = ?",
      roleId,
    );
    if (!role || role.deleted_at) throw new OperationError("役割を「人事 › 役割」の一覧から選んでください");
    if (role.position !== position) throw new OperationError("この役職では選べない役割です");
    const dept = input.departmentId ? deptRow(ctx, String(input.departmentId)) : undefined;
    if (input.departmentId && dept?.status !== "active") throw new OperationError("所属部署が見つかりません", 404);
    // 配置できるかを先に確かめる（IDの付け替えなどを行う前に）
    if (dept && position === "member") {
      const block = addBlock(ctx, dept.id);
      if (block) throw new OperationError(block, 409);
    }
    if (dept && position === "manager" && dept.manager_id)
      throw new OperationError(`${dept.name}にはすでに部長がいます（部長は一部署に一人の専任です）`, 409);
    const handle = claimHandle(ctx, input.handle);
    const id = newId("emp");
    const skill = opt(input.skill);
    run(
      ctx.db,
      `INSERT INTO employees (id, handle, name, kana, position, role_id, department_id, model, effort, skill, appearance, profile, capabilities, authority_note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      handle,
      name,
      opt(input.kana),
      position,
      roleId,
      model(input.model),
      effort(input.effort),
      skill,
      JSON.stringify(appearance),
      opt(input.profile),
      // 書かれていなければ、初めから選んでおく3つを持たせる（Q121）
      JSON.stringify(input.capabilities === undefined ? defaultCapabilities(ctx.db) : capsOf(input.capabilities)),
      position === "manager" ? opt(input.authorityNote) : "",
      now(),
    );
    run(ctx.db, "INSERT INTO employee_skills (employee_id, version, body) VALUES (?, 1, ?)", id, skill);
    addHistory(ctx, {
      kind: "employee_hired",
      summary: `${who(id)}を${POSITION_LABEL[position]}（${roleName(ctx, roleId)}）として雇用${dept ? "" : "（未配属）"}`,
      actorId: ceoId(ctx),
      departmentId: dept?.id ?? null,
      data: { employeeId: id },
    });
    if (dept) {
      const e = empRow(ctx, id);
      const d = deptRow(ctx, dept.id);
      if (e && d) placeInto(ctx, e, d, "雇用");
    }
    ctx.bus.emit({ topic: "org" });
    return id;
  });
}

// ── 編集 ─────────────────────────────

/** 編集できないときの理由（配属中の部長とメンバー、解雇済み） */
export function editBlock(e: { position: Position; department_id: string | null; status: string }) {
  if (e.status !== "active") return "解雇済みの社員は編集できません";
  if ((e.position === "manager" || e.position === "member") && e.department_id)
    return "配属中は権限だけ変更できます。ほかの項目を変えるときや解雇するときは、先に部署から外します";
  return undefined;
}

/**
 * 社員の編集。未配属の部長・メンバーは名前・ID・役割・モデル・effort レベル・個別スキル・見た目を、相談役は配属のまま役割以外を、
 * CEOは名前・ID・見た目を編集できる。モデル・effort レベル・スキルの変更は次の実行から使う
 */
export function editEmployee(ctx: Ctx, id: string, input: EmployeeEditInput) {
  tx(ctx.db, () => {
    const e = one<
      EmpRow & {
        kana: string;
        model: string | null;
        effort: string | null;
        appearance: string | null;
        profile: string;
        capabilities: string;
        tools_off: string;
      }
    >(ctx.db, "SELECT * FROM employees WHERE id = ?", id);
    if (!e) throw new OperationError("社員が見つかりません", 404);
    checkVersion(e.version, input.version);
    // 社員の権限だけの変更は、配属中でも行える（Q110）
    const authorityOnly =
      (e.position === "manager" || e.position === "member") &&
      e.status === "active" &&
      Object.keys(input).every(
        (k) => k === "capabilities" || k === "authorityNote" || k === "toolsOff" || k === "version",
      );
    const block = authorityOnly ? undefined : editBlock(e);
    if (block) throw new OperationError(block, 409);
    const ceo = e.position === "ceo";
    const advisor = e.position === "advisor";
    const changes: string[] = [];
    const set: Record<string, string | null> = {};
    if (input.name !== undefined) {
      const v = text(input.name, "名前", 40);
      if (v !== e.name) {
        set.name = v;
        changes.push(`名前 ${e.name} → ${v}`);
      }
    }
    if (input.kana !== undefined && opt(input.kana) !== e.kana) set.kana = opt(input.kana);
    if (input.handle !== undefined) {
      const raw = String(input.handle).trim().replace(/^@/, "");
      if (raw !== e.handle) {
        set.handle = claimHandle(ctx, raw, id);
        changes.push(`ID ${e.handle} → ${raw}`);
      }
    }
    if (input.appearance !== undefined) {
      const appearance = readAppearance(input.appearance);
      if (!appearance) throw new OperationError("見た目を作ってください");
      const v = JSON.stringify(appearance);
      // 前の版の見た目は、同じ絵になるパーツに直してから比べる（触っていなければ変更にしない）
      if (v !== JSON.stringify(e.appearance && readAppearance(JSON.parse(e.appearance)))) {
        set.appearance = v;
        changes.push("見た目");
      }
    }
    if (!ceo) {
      if (input.roleId !== undefined && input.roleId !== e.role_id) {
        if (advisor || e.position === "manager") throw new OperationError("この社員の役割は変えられません");
        const role = one<{ position: string; deleted_at: string | null; name: string }>(
          ctx.db,
          "SELECT position, deleted_at, name FROM roles WHERE id = ?",
          String(input.roleId),
        );
        if (!role || role.deleted_at || role.position !== "member")
          throw new OperationError("役割を「人事 › 役割」の一覧から選んでください");
        set.role_id = String(input.roleId);
        changes.push(`役割 ${roleName(ctx, e.role_id)} → ${role.name}`);
      }
      if (input.model !== undefined && model(input.model) !== e.model) {
        set.model = model(input.model);
        changes.push(`モデル ${e.model ?? "既定"} → ${set.model ?? "既定"}`);
      }
      if (input.effort !== undefined && effort(input.effort) !== e.effort) {
        set.effort = effort(input.effort);
        changes.push(`effort レベル ${e.effort ?? "既定"} → ${set.effort ?? "既定"}`);
      }
      if (input.profile !== undefined && opt(input.profile) !== e.profile) set.profile = opt(input.profile);
      if (input.skill !== undefined && opt(input.skill) !== e.skill) {
        const v = opt(input.skill);
        const version = e.skill_version + 1;
        set.skill = v;
        set.skill_version = String(version);
        run(ctx.db, "INSERT INTO employee_skills (employee_id, version, body) VALUES (?, ?, ?)", id, version, v);
        changes.push(`個別スキル（第${version}版）`);
      }
      if (e.position === "manager" || e.position === "member") {
        if (input.capabilities !== undefined) {
          const after = capsOf(input.capabilities);
          const change = capsChange(capabilityList(e.capabilities), after);
          if (change) {
            set.capabilities = JSON.stringify(after);
            changes.push(`社員の権限（${change}）`);
          }
        }
        // スキル・プラグインと、役割から付いた MCP を、この社員だけ外す（Q125）
        if (input.toolsOff !== undefined) {
          const list = Array.isArray(input.toolsOff) ? input.toolsOff : [];
          const after = toolList(JSON.stringify(list)).sort();
          if (after.length !== list.length) throw new OperationError("道具を一覧から選んでください");
          const before = toolList(e.tools_off);
          if (JSON.stringify(after) !== JSON.stringify(before.sort())) {
            set.tools_off = JSON.stringify(after);
            const names = (l: string[]) => l.map(capabilityLabel).join("、");
            const off = after.filter((c) => !before.includes(c));
            const back = before.filter((c) => !after.includes(c));
            changes.push(
              `スキル・プラグイン・MCP（${[off.length && `外す ${names(off)}`, back.length && `戻す ${names(back)}`].filter(Boolean).join("／")}）`,
            );
          }
        }
        if (input.authorityNote !== undefined && e.position === "manager")
          set.authority_note = opt(input.authorityNote);
      }
    }
    const keys = Object.keys(set);
    if (keys.length === 0) return;
    run(
      ctx.db,
      `UPDATE employees SET ${keys.map((k) => `${k} = ?`).join(", ")}, version = version + 1 WHERE id = ?`,
      ...keys.map((k) => (k === "skill_version" ? Number(set[k]) : set[k]) ?? null),
      id,
    );
    if (changes.length)
      addHistory(ctx, {
        kind: "employee_updated",
        summary: `${who(id)}を編集：${changes.join("、")}`,
        actorId: ceoId(ctx),
        data: { employeeId: id },
      });
  });
  ctx.bus.emit({ topic: "org" }, { topic: "messages" }, { topic: "inbox" });
}

// ── 解雇 ─────────────────────────────

/** 解雇できないときの理由。解雇できるのは未配属の部長とメンバー */
export function dismissBlock(e: { position: Position; department_id: string | null; status: string }) {
  if (e.status !== "active") return "解雇済みです";
  if (e.position === "ceo" || e.position === "advisor") return `${POSITION_LABEL[e.position]}は解雇できません`;
  if (e.department_id) return "部署に配属中の社員は解雇できません。先に部署から外してください";
  return undefined;
}

/** 解雇。過去のメッセージ・作業の記録・配置履歴は残す。IDは新しい社員に使われると ID_n に付け替わる */
export function dismiss(ctx: Ctx, id: string, version: unknown) {
  pcOnly(ctx, "社員の解雇");
  tx(ctx.db, () => {
    const e = empRow(ctx, id);
    if (!e) throw new OperationError("社員が見つかりません", 404);
    checkVersion(e.version, version);
    const block = dismissBlock(e);
    if (block) throw new OperationError(block, 409);
    run(
      ctx.db,
      "UPDATE employees SET status = 'dismissed', dismissed_at = ?, original_handle = handle, version = version + 1 WHERE id = ?",
      now(),
      id,
    );
    addHistory(ctx, {
      kind: "employee_dismissed",
      summary: `${who(id)}を解雇`,
      actorId: ceoId(ctx),
      data: { employeeId: id, handle: e.handle },
    });
  });
  ctx.bus.emit({ topic: "org" }, { topic: "messages" });
}

// ── 配置 ─────────────────────────────

/**
 * 部署にメンバーを追加する（未配属の社員を複数選べる）。部長を任命するときにも使う。
 * capabilities は、配属と合わせて変える社員の権限（社員の id ごと。書かれていない社員は今のまま。Q121）
 */
export function assign(
  ctx: Ctx,
  deptId: string,
  employeeIds: unknown,
  version: unknown,
  capabilities: Record<string, unknown> = {},
) {
  tx(ctx.db, () => {
    const dept = deptRow(ctx, deptId);
    if (dept?.status !== "active") throw new OperationError("部署が見つかりません", 404);
    checkVersion(dept.version, version);
    const ids = Array.isArray(employeeIds) ? employeeIds.map(String) : [];
    if (ids.length === 0) throw new OperationError("追加する社員を選んでください");
    for (const id of ids) {
      const e = empRow(ctx, id);
      const d = deptRow(ctx, deptId);
      if (!e || !d) throw new OperationError("社員が見つかりません", 404);
      placeInto(ctx, e, d, "配置");
      if (Array.isArray(capabilities[id])) changeCaps(ctx, id, capabilities[id]);
    }
  });
  ctx.bus.emit({ topic: "org" });
}

/** 社員の権限を変えて、業務履歴に残す */
function changeCaps(ctx: Ctx, id: string, v: unknown) {
  const change = saveCaps(ctx, id, v);
  if (change)
    addHistory(ctx, {
      kind: "employee_updated",
      summary: `${who(id)}の社員の権限を変更（${change}）`,
      actorId: ceoId(ctx),
      data: { employeeId: id },
    });
}

/**
 * 部署の権限の一覧（人 × 権限）の保存。変えた社員だけを受け取り、まとめて保存する（配属中でも変えられる。Q121）。
 * ほかの場所で先に変えられていた社員がいれば、全員分を保存しない
 */
export function setDepartmentCapabilities(ctx: Ctx, deptId: string, input: DepartmentCapabilitiesInput) {
  tx(ctx.db, () => {
    const dept = deptRow(ctx, deptId);
    if (dept?.status !== "active") throw new OperationError("部署が見つかりません", 404);
    const people = Array.isArray(input?.people) ? input.people : [];
    for (const p of people) {
      const e = empRow(ctx, String(p?.id));
      if (!e || e.department_id !== deptId || e.status !== "active")
        throw new OperationError("この部署の社員ではありません。開き直してください", 409);
      checkVersion(e.version, p.version);
      if (!Array.isArray(p.capabilities)) throw new OperationError("権限を選んでください");
      changeCaps(ctx, e.id, p.capabilities);
    }
  });
  ctx.bus.emit({ topic: "org" });
}

/** 部署から外す（未配属になり、人事の窓口で配属を待つ） */
export function unassign(ctx: Ctx, deptId: string, employeeId: string, version: unknown) {
  tx(ctx.db, () => {
    const e = empRow(ctx, employeeId);
    if (!e || e.department_id !== deptId) throw new OperationError("この部署の社員ではありません", 404);
    checkVersion(e.version, version);
    const block = removeBlock(ctx, deptId);
    if (block) throw new OperationError(block, 409);
    const dept = deptRow(ctx, deptId);
    run(ctx.db, "UPDATE employees SET department_id = NULL, version = version + 1 WHERE id = ?", employeeId);
    if (dept?.manager_id === employeeId)
      run(ctx.db, "UPDATE departments SET manager_id = NULL, version = version + 1 WHERE id = ?", deptId);
    else run(ctx.db, "UPDATE departments SET version = version + 1 WHERE id = ?", deptId);
    settleOffice(ctx.db);
    endAssignment(ctx, employeeId, "外す");
    addHistory(ctx, {
      kind: "employee_unassigned",
      summary: `${who(employeeId)}を${dept?.name ?? ""}から外しました（未配属）`,
      actorId: ceoId(ctx),
      departmentId: deptId,
      data: { employeeId },
    });
  });
  ctx.bus.emit({ topic: "org" });
}

// ── 部署 ─────────────────────────────

function uniqueDeptName(ctx: Ctx, name: string, selfId?: string) {
  const same = one<{ id: string }>(
    ctx.db,
    "SELECT id FROM departments WHERE name = ? AND status = 'active' AND id != ?",
    name,
    selfId ?? "",
  );
  if (same) throw new OperationError(`「${name}」という部署がすでにあります`, 409);
}

/** 部署の作成。部長は未配属の部長を任命するか、後で設定する（新規に雇用するときは、作成のあと雇用で配属する） */
export function createDepartment(ctx: Ctx, input: DepartmentInput): string {
  return tx(ctx.db, () => {
    const name = text(input.name, "部署名", 30);
    uniqueDeptName(ctx, name);
    const id = newId("dept");
    const sort = (one<{ n: number }>(ctx.db, "SELECT coalesce(max(sort), 0) + 1 AS n FROM departments")?.n ?? 0) | 0;
    run(
      ctx.db,
      "INSERT INTO departments (id, name, domain, policy, sort, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      id,
      name,
      text(input.domain, "担当領域", 400),
      opt(input.policy),
      sort,
      now(),
    );
    settleOffice(ctx.db);
    addHistory(ctx, {
      kind: "department_created",
      summary: `部署「${name}」を作成`,
      actorId: ceoId(ctx),
      departmentId: id,
    });
    postMessage(ctx, {
      departmentId: id,
      senderId: ceoId(ctx),
      kind: "system",
      body: `部署「${name}」の部屋ができました。担当領域：${text(input.domain, "担当領域", 400)}`,
    });
    if (input.managerId) {
      const e = empRow(ctx, String(input.managerId));
      const d = deptRow(ctx, id);
      if (!e || !d) throw new OperationError("部長が見つかりません", 404);
      if (e.position !== "manager") throw new OperationError("部長には役職が部長の社員を選んでください");
      placeInto(ctx, e, d, "部長に任命");
      if (Array.isArray(input.managerCapabilities)) changeCaps(ctx, e.id, input.managerCapabilities);
    }
    ctx.bus.emit({ topic: "org" });
    return id;
  });
}

/** 部署名・担当領域・方針の変更 */
export function updateDepartment(ctx: Ctx, id: string, input: DepartmentInput & { version: number }) {
  tx(ctx.db, () => {
    const d = one<DeptRow & { domain: string; policy: string }>(ctx.db, "SELECT * FROM departments WHERE id = ?", id);
    if (d?.status !== "active") throw new OperationError("部署が見つかりません", 404);
    checkVersion(d.version, input.version);
    const name = text(input.name, "部署名", 30);
    uniqueDeptName(ctx, name, id);
    const domain = text(input.domain, "担当領域", 400);
    const policy = opt(input.policy);
    const changes = [
      name !== d.name && `部署名 ${d.name} → ${name}`,
      domain !== d.domain && "担当領域",
      policy !== d.policy && "方針",
    ].filter(Boolean);
    if (changes.length === 0) return;
    run(
      ctx.db,
      "UPDATE departments SET name = ?, domain = ?, policy = ?, version = version + 1 WHERE id = ?",
      name,
      domain,
      policy,
      id,
    );
    addHistory(ctx, {
      kind: "department_updated",
      summary: `部署「${name}」を変更：${changes.join("、")}`,
      actorId: ceoId(ctx),
      departmentId: id,
    });
  });
  ctx.bus.emit({ topic: "org" });
}

/**
 * 部署の解体。部長とメンバーは未配属になって人事の窓口で配属を待ち、未対応の依頼は失効し、
 * 部署の資料は会社の資料室の「旧〇〇部」に移る。部屋のやり取りは読み取り専用で残し、業務履歴は消さない
 */
export function dissolveDepartment(
  ctx: Ctx,
  id: string,
  confirmName: unknown,
  version: unknown,
  opts: { docs?: unknown } = {},
) {
  pcOnly(ctx, "部署の解体");
  tx(ctx.db, () => {
    const d = deptRow(ctx, id);
    if (!d) throw new OperationError("部署が見つかりません", 404);
    checkVersion(d.version, version);
    const block = dissolveBlock(ctx, id);
    if (block) throw new OperationError(block, 409);
    if (typeof confirmName !== "string" || confirmName.trim() !== d.name)
      throw new OperationError("確認のため、部署名を正しく入力してください");
    const people = all<{ id: string }>(
      ctx.db,
      "SELECT id FROM employees WHERE department_id = ? AND status = 'active'",
      id,
    );
    for (const p of people) endAssignment(ctx, p.id, "部署の解体");
    run(ctx.db, "UPDATE employees SET department_id = NULL, version = version + 1 WHERE department_id = ?", id);
    run(
      ctx.db,
      "UPDATE departments SET status = 'dissolved', dissolved_at = ?, manager_id = NULL, version = version + 1 WHERE id = ?",
      now(),
      id,
    );
    settleOffice(ctx.db);
    const expired = all<{ id: string }>(
      ctx.db,
      "SELECT id FROM ceo_requests WHERE department_id = ? AND status = 'open'",
      id,
    ).length;
    run(
      ctx.db,
      "UPDATE ceo_requests SET status = 'expired', comment = '部署の解体により失効しました', decided_at = ?, version = version + 1 WHERE department_id = ? AND status = 'open'",
      now(),
      id,
    );
    // 資料の行き先：会社の資料室の「旧〇〇部」（初期値）か、ゴミ箱。ゴミ箱に移せない資料（利用申請書など）は「旧〇〇部」へ
    const ids = all<{ id: string }>(
      ctx.db,
      "SELECT id FROM documents WHERE department_id = ? AND trashed_at IS NULL",
      id,
    ).map((r) => r.id);
    const trashed = opts.docs === "trash" ? moveToTrash(ctx, ids, { quiet: true }).movable.length : 0;
    const docs = ids.length - trashed;
    run(
      ctx.db,
      "UPDATE documents SET department_id = NULL, folder = ? WHERE department_id = ? AND trashed_at IS NULL",
      `旧${d.name}`,
      id,
    );
    postMessage(ctx, {
      departmentId: id,
      senderId: ceoId(ctx),
      kind: "system",
      body: `部署「${d.name}」は解体されました。この部屋は読み取り専用で残します。`,
    });
    addHistory(ctx, {
      kind: "department_dissolved",
      summary: `部署「${d.name}」を解体：${people.length}人を未配属に、未対応の依頼${expired}件を失効、資料${docs}件を会社の資料室「旧${d.name}」に${trashed ? `、${trashed}件をゴミ箱に` : ""}移しました`,
      actorId: ceoId(ctx),
      departmentId: id,
    });
  });
  ctx.bus.emit({ topic: "org" }, { topic: "messages", departmentId: id }, { topic: "inbox" });
}

// ── 役割 ─────────────────────────────
//
// 役割は流れ（仕事の進め方）から独立させる（CEOの決定 2026-12-15、docs/proposals/parallel-development.md 3-1・4-6）。
// - どんな流れで進め、どのステップを誰に任せるかは部長が計画で決める。役割の共通スキルは「その人が何をできるか」だけを表す。
// - 役割は CEO が編集・削除できる。AIDC の仕組みと指示文は、特定の役割の名前（設計・開発・テストなど）があることを前提にしない。
//   役割を編集・削除しても流れが壊れず、部長が合う人を選び直すか、CEO に人員を頼むだけで済むようにする。
// - 安全や AIDC での動き方に関わる決まりは、共通スキルではなく AIDC の仕組みと指示文（prompts.ts）に置く。

function uniqueRoleName(ctx: Ctx, name: string, selfId?: string) {
  const same = one<{ id: string }>(
    ctx.db,
    "SELECT id FROM roles WHERE name = ? AND deleted_at IS NULL AND id != ?",
    name,
    selfId ?? "",
  );
  if (same) throw new OperationError(`「${name}」という役割がすでにあります`, 409);
}

/** 役割に付ける MCP（off が false）か、役割で外すスキルとプラグイン（true） */
function roleToolList(v: unknown, off: boolean) {
  const list = Array.isArray(v) ? v : [];
  const out = toolList(JSON.stringify(list)).sort();
  if (out.length !== list.length || out.some((c) => isDefaultTool(c) !== off))
    throw new OperationError("道具を一覧から選んでください");
  return out;
}

/** 役割の作成（メンバー向け）。共通スキルは版1から */
export function createRole(ctx: Ctx, input: RoleInput): string {
  return tx(ctx.db, () => {
    const name = text(input.name, "役割の名前", 20);
    uniqueRoleName(ctx, name);
    const skill = text(input.skill, "共通スキル", 20_000);
    const id = newId("role");
    const sort = one<{ n: number }>(ctx.db, "SELECT coalesce(max(sort), 0) + 1 AS n FROM roles")?.n ?? 0;
    run(
      ctx.db,
      "INSERT INTO roles (id, name, position, model, effort, skill_version, builtin, sort, tools, tools_off) VALUES (?, ?, 'member', ?, ?, 1, 0, ?, ?, ?)",
      id,
      name,
      model(input.model),
      effort(input.effort),
      sort,
      JSON.stringify(roleToolList(input.tools ?? [], false)),
      JSON.stringify(roleToolList(input.toolsOff ?? [], true)),
    );
    run(
      ctx.db,
      "INSERT INTO role_skills (role_id, version, body, author_id) VALUES (?, 1, ?, ?)",
      id,
      skill,
      ceoId(ctx),
    );
    addHistory(ctx, { kind: "role_created", summary: `役割「${name}」を作成`, actorId: ceoId(ctx) });
    ctx.bus.emit({ topic: "org" });
    return id;
  });
}

/** 役割の編集。共通スキルを変えると新しい版になり、その役割の社員は次の実行から新しい版を使う */
export function updateRole(ctx: Ctx, id: string, input: RoleInput & { version: number }) {
  tx(ctx.db, () => {
    const r = one<{
      name: string;
      position: string;
      model: string | null;
      effort: string | null;
      skill_version: number;
      version: number;
      deleted_at: string | null;
      tools: string;
      tools_off: string;
    }>(
      ctx.db,
      "SELECT name, position, model, effort, skill_version, version, deleted_at, tools, tools_off FROM roles WHERE id = ?",
      id,
    );
    if (!r || r.deleted_at) throw new OperationError("役割が見つかりません", 404);
    checkVersion(r.version, input.version);
    const name = text(input.name, "役割の名前", 20);
    uniqueRoleName(ctx, name, id);
    const changes: string[] = [];
    if (name !== r.name) changes.push(`名前 ${r.name} → ${name}`);
    const m = r.position === "ceo" ? null : model(input.model);
    const ef = r.position === "ceo" ? null : effort(input.effort);
    if (m !== r.model || ef !== r.effort) changes.push("推奨モデルと effort レベル");
    let skillVersion = r.skill_version;
    const current = one<{ body: string }>(
      ctx.db,
      "SELECT body FROM role_skills WHERE role_id = ? AND version = ?",
      id,
      r.skill_version,
    );
    const skill = text(input.skill, "共通スキル", 20_000);
    if (skill !== current?.body) {
      skillVersion =
        (one<{ v: number }>(ctx.db, "SELECT max(version) AS v FROM role_skills WHERE role_id = ?", id)?.v ?? 0) + 1;
      run(
        ctx.db,
        "INSERT INTO role_skills (role_id, version, body, author_id) VALUES (?, ?, ?, ?)",
        id,
        skillVersion,
        skill,
        ceoId(ctx),
      );
      changes.push(`共通スキル（第${skillVersion}版）`);
    }
    // スキル・プラグイン・MCP（Q125）：部長とメンバーの役割だけ。役割の社員全員に、次の実行から効く
    let tools = r.tools;
    if (input.tools !== undefined && (r.position === "manager" || r.position === "member")) {
      const after = roleToolList(input.tools, false);
      const change = capsChange(toolList(r.tools), after);
      if (change) {
        tools = JSON.stringify(after);
        changes.push(`MCP（${change}）`);
      }
    }
    let toolsOff = r.tools_off;
    if (input.toolsOff !== undefined && (r.position === "manager" || r.position === "member")) {
      const after = roleToolList(input.toolsOff, true);
      const before = toolList(r.tools_off);
      // 外したものの一覧なので、足したものが「外す」、消えたものが「戻す」になる
      const off = after.filter((c) => !before.includes(c)).map(capabilityLabel);
      const back = before.filter((c) => !after.includes(c)).map(capabilityLabel);
      if (off.length || back.length) {
        toolsOff = JSON.stringify(after);
        changes.push(
          `スキル・プラグイン（${[off.length && `外す ${off.join("、")}`, back.length && `戻す ${back.join("、")}`].filter(Boolean).join("／")}）`,
        );
      }
    }
    if (changes.length === 0) return;
    run(
      ctx.db,
      "UPDATE roles SET name = ?, model = ?, effort = ?, skill_version = ?, tools = ?, tools_off = ?, version = version + 1 WHERE id = ?",
      name,
      m,
      ef,
      skillVersion,
      tools,
      toolsOff,
      id,
    );
    addHistory(ctx, {
      kind: "role_updated",
      summary: `役割「${name}」を変更：${changes.join("、")}`,
      actorId: ceoId(ctx),
    });
  });
  ctx.bus.emit({ topic: "org" });
}

/** 役割を削除できないときの理由 */
export function roleDeleteBlock(ctx: Pick<Ctx, "db">, id: string): string | undefined {
  if (FIXED_ROLES.includes(id)) return "役職に対応する役割（経営・CEO補佐・マネジメント）は削除できません";
  const n =
    one<{ n: number }>(ctx.db, "SELECT count(*) AS n FROM employees WHERE role_id = ? AND status = 'active'", id)?.n ??
    0;
  if (n > 0) return `この役割を使っている社員がいます（${n}人）`;
  return undefined;
}

/** 役割の削除。使った記録が残るため、行は残して一覧から除く */
export function deleteRole(ctx: Ctx, id: string, version: unknown) {
  tx(ctx.db, () => {
    const r = one<{ name: string; version: number; deleted_at: string | null }>(
      ctx.db,
      "SELECT name, version, deleted_at FROM roles WHERE id = ?",
      id,
    );
    if (!r || r.deleted_at) throw new OperationError("役割が見つかりません", 404);
    checkVersion(r.version, version);
    const block = roleDeleteBlock(ctx, id);
    if (block) throw new OperationError(block, 409);
    run(ctx.db, "UPDATE roles SET deleted_at = ?, version = version + 1 WHERE id = ?", now(), id);
    addHistory(ctx, { kind: "role_deleted", summary: `役割「${r.name}」を削除`, actorId: ceoId(ctx) });
  });
  ctx.bus.emit({ topic: "org" });
}

// ── 会社情報 ─────────────────────────────

/** 会社名、CEOの名前とIDの変更。アプリ内のすべての表示（過去のメッセージのメンションを含む）に反映する */
export function updateCompany(ctx: Ctx, input: CompanyInput) {
  tx(ctx.db, () => {
    const c = one<{ name: string; ceo_id: string; version: number }>(
      ctx.db,
      "SELECT name, ceo_id, version FROM company WHERE id = 1",
    );
    if (!c) throw new OperationError("会社の情報がありません", 404);
    checkVersion(c.version, input.version);
    const name = text(input.name, "会社名", 40);
    const ceo = employeeById(ctx.db, c.ceo_id);
    const ceoName = text(input.ceoName, "CEOの名前", 40);
    const raw = String(input.ceoHandle ?? "")
      .trim()
      .replace(/^@/, "");
    const changes: string[] = [];
    if (name !== c.name) changes.push(`会社名 ${c.name} → ${name}`);
    if (ceoName !== ceo?.name) changes.push(`CEOの名前 ${ceo?.name} → ${ceoName}`);
    let handle = ceo?.handle ?? "";
    if (raw !== ceo?.handle) {
      handle = claimHandle(ctx, raw, c.ceo_id);
      changes.push(`CEOのID ${ceo?.handle} → ${handle}`);
    }
    if (changes.length === 0) return;
    run(ctx.db, "UPDATE company SET name = ?, version = version + 1 WHERE id = 1", name);
    run(
      ctx.db,
      "UPDATE employees SET name = ?, handle = ?, version = version + 1 WHERE id = ?",
      ceoName,
      handle,
      c.ceo_id,
    );
    addHistory(ctx, {
      kind: "settings_company",
      summary: `会社情報を変更：${changes.join("、")}`,
      actorId: c.ceo_id,
    });
  });
  ctx.bus.emit({ topic: "org" }, { topic: "settings" }, { topic: "messages" }, { topic: "inbox" });
}

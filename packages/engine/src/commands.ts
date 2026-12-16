import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, parse, relative } from "node:path";
import type {
  ApplicationData,
  CeoRequest,
  DecisionInput,
  PermissionAsk,
  PermissionScope,
  ProjectInput,
  Schedule,
} from "@aidc/shared";
import {
  APPLICATION_TYPE_LABEL,
  applicationType,
  checkSchedule,
  normalizeSchedule,
  PACKAGE_LANGUAGES,
  REQUEST_STATUS_LABEL,
} from "@aidc/shared";
import { operationDecisionText } from "./github.ts";
import { setProjectRefs } from "./library.ts";
import { checkTool, type ToolCheck } from "./mac-tools.ts";
import {
  addHistory,
  addManagerEvent,
  type Ctx,
  ceoId,
  createCeoRequest,
  finishCancelled,
  finishRun,
  grantCapability,
  latestRun,
  postMessage,
  saveDocument,
  scopeLabel,
  setPhase,
  settlePermission,
} from "./ops.ts";
import { capabilityLabel, externalAllowed, folderAllowed } from "./permissions.ts";
import { pcOnly } from "./personnel.ts";
import { ACTIVE_PHASES, activeRun, currentPlan, employeeById, projectRow, requests } from "./queries.ts";
import { nextSlot, startRound, startWaiting, stopSchedule } from "./schedule.ts";
import { settingValue } from "./setting-values.ts";
import { applySetting } from "./settings.ts";
import { nextStepsAdvice, syncApprovalPhase } from "./steps.ts";
import { moveToTrash, projectDocuments } from "./trash.ts";
import { all, newId, now, OperationError, one, run, STALE_MESSAGE, tx } from "./util.ts";

// CEOの操作。画面（PC・スマホ）は API からここを呼ぶ。
// 状態の版（version）が合わない操作は、先に別の操作が反映されたものとして断る。

const required = (v: unknown, label: string) => {
  if (typeof v !== "string" || !v.trim()) throw new OperationError(`${label}を入力してください`);
  return v.trim();
};
const optional = (v: unknown) => (typeof v === "string" ? v.trim() : "");

const checkVersion = (current: number | undefined, given: unknown) => {
  if (current === undefined) throw new OperationError("見つかりません", 404);
  if (given !== current) throw new OperationError(STALE_MESSAGE, 409, true);
};

/** 定期実行の設定を確かめて JSON にする（なければ空） */
function readSchedule(v: unknown) {
  if (v === undefined || v === null) return "";
  const err = checkSchedule(v as Schedule);
  if (err) throw new OperationError(`定期実行：${err}`);
  return JSON.stringify(normalizeSchedule(v as Schedule));
}

/**
 * 専用フォルダを確かめる（PCで選んだ、既存のフォルダ）。AIDCのデータ領域やホームフォルダそのものは指定できない
 */
function readFolder(ctx: Ctx, v: unknown, current = "") {
  const folder = typeof v === "string" ? v.trim() : "";
  if (folder === current) return folder;
  pcOnly(ctx, "専用フォルダの指定");
  if (!folder) return "";
  if (!isAbsolute(folder)) throw new OperationError("専用フォルダはPCのフォルダを選んで指定してください");
  if (!existsSync(folder) || !statSync(folder).isDirectory())
    throw new OperationError(`専用フォルダが見つかりません：${folder}`);
  const real = realpathSync(folder);
  const data = realpathSync(ctx.dataDir);
  const inside = (a: string, b: string) => {
    const r = relative(b, a);
    return r === "" || (!r.startsWith("..") && !isAbsolute(r));
  };
  if (real === parse(real).root || real === realpathSync(homedir()))
    throw new OperationError("ドライブやホームフォルダそのものは指定できません。作業用のフォルダを選んでください");
  if (inside(real, data) || inside(data, real))
    throw new OperationError("AIDCのデータ領域は専用フォルダに指定できません");
  if (!folderAllowed(ctx.db, real))
    throw new OperationError(
      "設定 › アクセス権限で登録した場所の外のフォルダです。登録した場所の中から選ぶか、設定で場所を加えてください",
    );
  return real;
}

function readInput(input: ProjectInput) {
  return {
    schedule: readSchedule(input?.schedule),
    title: required(input?.title, "プロジェクト名"),
    body: required(input?.body, "内容"),
    goal: required(input?.goal, "目標・合格条件"),
    completionApproval: input?.completionApproval !== false,
    refs: optional(input?.refs),
    notes: optional(input?.notes),
  };
}

export function createProject(ctx: Ctx, input: ProjectInput) {
  const p = readInput(input);
  const folder = readFolder(ctx, input?.folder);
  const id = newId("prj");
  run(
    ctx.db,
    `INSERT INTO projects (id, title, body, goal, completion_approval, refs, notes, schedule, folder, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    p.title,
    p.body,
    p.goal,
    p.completionApproval ? 1 : 0,
    p.refs,
    p.notes,
    p.schedule,
    folder,
    now(),
    now(),
  );
  addHistory(ctx, {
    kind: "project_created",
    summary: `プロジェクト「${p.title}」を作成`,
    actorId: ceoId(ctx),
    projectId: id,
  });
  if (input?.refDocs !== undefined) setProjectRefs(ctx, id, input.refDocs);
  ctx.bus.emit({ topic: "projects", projectId: id });
  return id;
}

export function updateProject(ctx: Ctx, id: string, input: ProjectInput & { version: number }) {
  const cur = projectRow(ctx.db, id);
  checkVersion(cur?.version, input?.version);
  if (cur?.status !== "draft") throw new OperationError("依頼済みのプロジェクトは編集できません", 409);
  const p = readInput(input);
  // 専用フォルダは送られたときだけ変える（スマホの編集では変えない）
  const folder = input?.folder === undefined ? cur.folder : readFolder(ctx, input.folder, cur.folder);
  run(
    ctx.db,
    `UPDATE projects SET title = ?, body = ?, goal = ?, completion_approval = ?, refs = ?, notes = ?, schedule = ?,
       folder = ?, updated_at = ?, version = version + 1 WHERE id = ?`,
    p.title,
    p.body,
    p.goal,
    p.completionApproval ? 1 : 0,
    p.refs,
    p.notes,
    p.schedule,
    folder,
    now(),
    id,
  );
  if (input?.refDocs !== undefined) setProjectRefs(ctx, id, input.refDocs);
  ctx.bus.emit({ topic: "projects", projectId: id });
}

/** 未依頼のプロジェクトを削除する。完了・中止したプロジェクトの削除（資料の扱いを選ぶ）は M4 */
/**
 * プロジェクトの削除。未依頼のものは消す。完了・中止したもの（PCだけ）は一覧と詳細から除き、
 * 実行記録・承認・実績書の記録は業務履歴として残す（記録からはプロジェクト名を表示する）。進行中は先に中止する
 */
export function deleteProject(ctx: Ctx, id: string, version: unknown, opts: { trashDocs?: unknown } = {}) {
  const cur = projectRow(ctx.db, id);
  if (cur?.deleted_at) throw new OperationError("プロジェクトが見つかりません", 404);
  checkVersion(cur?.version, version);
  let trashed = 0;
  if (cur?.status === "draft") {
    run(ctx.db, "DELETE FROM project_refs WHERE project_id = ?", id);
    run(ctx.db, "DELETE FROM projects WHERE id = ?", id);
  } else if (cur?.status === "completed" || cur?.status === "cancelled") {
    pcOnly(ctx, "完了・中止したプロジェクトの削除");
    run(ctx.db, "UPDATE projects SET deleted_at = ?, version = version + 1 WHERE id = ?", now(), id);
    // 資料もゴミ箱に移す（初期値は移さない）。移せない資料（ほかの進行中のプロジェクトの参考資料など）は残す
    if (opts.trashDocs === true) {
      const docs = projectDocuments(ctx.db, id);
      trashed = moveToTrash(
        ctx,
        docs.movable.map((d) => d.id),
        { quiet: true },
      ).movable.length;
    }
  } else {
    throw new OperationError("進行中のプロジェクトは削除できません。先に中止してください", 409);
  }
  addHistory(ctx, {
    kind: "project_deleted",
    summary: `プロジェクト「${cur.title}」を削除${trashed ? `（資料${trashed}件をゴミ箱に移しました）` : ""}`,
    actorId: ceoId(ctx),
    projectId: cur.status === "draft" ? null : id,
  });
  ctx.bus.emit({ topic: "projects", projectId: id });
}

/**
 * プロジェクトを部署に依頼する。部屋にCEOから部長へのメンションとして投稿され、部長が計画書を作る。
 * 定期プロジェクトは、部署で別のプロジェクトが進行中なら待機させ、終わったあとに初回を始める
 */
export function requestProject(ctx: Ctx, id: string, departmentId: unknown, version: unknown) {
  return tx(ctx.db, () => {
    const cur = projectRow(ctx.db, id);
    checkVersion(cur?.version, version);
    if (cur?.status !== "draft") throw new OperationError("このプロジェクトはすでに依頼済みです", 409, true);
    const dept = one<{ id: string; name: string; manager_id: string | null; status: string }>(
      ctx.db,
      "SELECT id, name, manager_id, status FROM departments WHERE id = ?",
      String(departmentId),
    );
    if (dept?.status !== "active") throw new OperationError("依頼先の部署が見つかりません", 404);
    if (!dept.manager_id) throw new OperationError("部長がいない部署には依頼できません", 409);
    const recurring = Boolean(cur.schedule);
    const busy =
      Boolean(activeRun(ctx.db, dept.id)) ||
      Boolean(one(ctx.db, "SELECT 1 AS x FROM waiting_rounds WHERE department_id = ?", dept.id));
    if (busy && !recurring) {
      throw new OperationError(
        `${dept.name}では別のプロジェクトが進行中のため依頼できません（定期プロジェクトを除く）`,
        409,
      );
    }
    let runId: string | undefined;
    if (busy) {
      run(
        ctx.db,
        "INSERT INTO waiting_rounds (id, project_id, department_id, slot_at, created_at) VALUES (?, ?, ?, NULL, ?)",
        newId("wait"),
        id,
        dept.id,
        now(),
      );
      run(
        ctx.db,
        "UPDATE projects SET status = 'requested', department_id = ?, updated_at = ?, version = version + 1 WHERE id = ?",
        dept.id,
        now(),
        id,
      );
    } else {
      runId = startRound(ctx, id, dept.id, null, { fromRequest: true });
    }
    if (recurring) {
      const fresh = projectRow(ctx.db, id);
      if (fresh)
        run(ctx.db, "UPDATE projects SET next_slot_at = ? WHERE id = ?", nextSlot(ctx.db, fresh, Date.now()), id);
    }
    addHistory(ctx, {
      kind: "project_requested",
      summary: `プロジェクト「${cur.title}」を${dept.name}に依頼${busy ? "（進行中のプロジェクトが終わるまで待機）" : ""}`,
      actorId: ceoId(ctx),
      departmentId: dept.id,
      projectId: id,
      runId,
    });
    ctx.bus.emit({ topic: "projects", projectId: id }, { topic: "org" });
    return runId;
  });
}

/**
 * 定期プロジェクトの承認段階と完了承認を変える（依頼後もCEOが変更でき、安定してきたら承認なしで続けられる）。
 * 完了承認はいまの回から、承認段階（計画書のステップ番号）は次の回から使う
 */
export function setRecurringApprovals(
  ctx: Ctx,
  id: string,
  input: { version?: unknown; completionApproval?: unknown; approvalSteps?: unknown },
) {
  tx(ctx.db, () => {
    const cur = projectRow(ctx.db, id);
    checkVersion(cur?.version, input?.version);
    if (!cur?.schedule || cur.status !== "requested")
      throw new OperationError("依頼済みの定期プロジェクトだけ変更できます", 409);
    const steps = Array.isArray(input.approvalSteps)
      ? [...new Set(input.approvalSteps.map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b)
      : undefined;
    const approval =
      input.completionApproval === undefined ? cur.completion_approval === 1 : input.completionApproval === true;
    run(
      ctx.db,
      "UPDATE projects SET completion_approval = ?, approval_steps = ?, updated_at = ?, version = version + 1 WHERE id = ?",
      approval ? 1 : 0,
      steps ? JSON.stringify(steps) : cur.approval_steps,
      now(),
      id,
    );
    const parts = [
      `完了の承認：${approval ? "CEOが承認して完了にする" : "部長の報告で完了にする"}`,
      steps &&
        `次の回からCEOが承認するステップ：${steps.length ? steps.map((n) => `ステップ${n}`).join("、") : "なし"}`,
    ].filter(Boolean);
    addHistory(ctx, {
      kind: "project_approvals_changed",
      summary: `定期プロジェクト「${cur.title}」の承認を変更（${parts.join("・")}）`,
      actorId: ceoId(ctx),
      departmentId: cur.department_id,
      projectId: id,
    });
    ctx.bus.emit({ topic: "projects", projectId: id });
  });
}

/** 先に対応された依頼への操作に示す文。どの端末で、どう対応したか */
function alreadyDone(req: CeoRequest) {
  const how = REQUEST_STATUS_LABEL[req.status];
  return `すでに対応済みです（${req.decidedDevice ? `${req.decidedDevice}で${how}` : how}）`;
}

/** CEOへの依頼（受信箱）に答える：承認・差し戻し・回答・確認済み */
/**
 * CEOの判断を受け付ける（画面からの入口）。この Mac への導入の申請で「入れた」が押されたら、AIDC が先に確かめてから反映する。
 * 見つからなければ理由を返し、申請は開いたままにする（Q118）
 */
export async function decideRequest(ctx: Ctx, requestId: string, input: DecisionInput) {
  const req = requests(ctx.db, { id: requestId })[0];
  const command =
    req?.status === "open" && req.application && applicationType(req.application) === "install"
      ? req.application.install?.command
      : undefined;
  if (!command || input?.decision !== "approve") return decide(ctx, requestId, input);
  return decide(ctx, requestId, input, await (ctx.checkTool ?? checkTool)(command));
}

export function decide(ctx: Ctx, requestId: string, input: DecisionInput, checked?: ToolCheck) {
  let cancelledRun: string | undefined;
  const result = tx(ctx.db, () => {
    const req = requests(ctx.db, { id: requestId })[0];
    // PCとスマホで同じ依頼を操作したとき：先に届いた操作だけを反映し、後の操作には対応済みと示す
    if (req && req.status !== "open") throw new OperationError(alreadyDone(req), 409, true);
    checkVersion(req?.version, input?.version);
    if (req?.status !== "open") throw new OperationError(STALE_MESSAGE, 409, true);
    const r = one<{ id: string; department_id: string; phase: string; project_id: string }>(
      ctx.db,
      "SELECT id, department_id, phase, project_id FROM project_runs WHERE id = (SELECT run_id FROM ceo_requests WHERE id = ?)",
      requestId,
    );
    if (!r) throw new OperationError("プロジェクトが見つかりません", 404);
    const comment = optional(input.comment);
    const ceo = ceoId(ctx);
    const close = (status: string) =>
      run(
        ctx.db,
        "UPDATE ceo_requests SET status = ?, decided_device = ?, comment = ?, decided_at = ?, version = version + 1 WHERE id = ?",
        status,
        ctx.device ?? null,
        comment,
        now(),
        requestId,
      );
    const say = (body: string) =>
      postMessage(ctx, {
        departmentId: r.department_id,
        runId: r.id,
        senderId: ceo,
        kind: "decision",
        body,
        mentions: [req.fromId],
        requestId,
      });
    const manager = employeeById(ctx.db, req.fromId);
    const at = `@${manager?.handle ?? ""}`;
    const needComment = () => {
      if (!comment) throw new OperationError("差し戻す理由（指摘）を入力してください");
    };

    switch (req.kind) {
      case "plan_review": {
        // 実行中の計画の変更か（すでに承認した計画書がある）
        const change = Boolean(
          one<{ id: string }>(
            ctx.db,
            "SELECT id FROM plans WHERE run_id = ? AND status = 'approved' AND id != ? LIMIT 1",
            r.id,
            req.planId ?? "",
          ),
        );
        if (input.decision === "approve") {
          const stepIds = new Set(input.approvalStepIds ?? []);
          const steps = all<{ id: string; seq: number; title: string }>(
            ctx.db,
            "SELECT id, seq, title FROM plan_steps WHERE plan_id = ? ORDER BY seq",
            req.planId ?? "",
          );
          for (const id of stepIds) {
            if (!steps.some((s) => s.id === id)) throw new OperationError("計画書にないステップが選ばれています");
          }
          for (const s of steps) {
            run(ctx.db, "UPDATE plan_steps SET needs_approval = ? WHERE id = ?", stepIds.has(s.id) ? 1 : 0, s.id);
          }
          run(
            ctx.db,
            "UPDATE plans SET status = 'approved', comment = ?, decided_at = ? WHERE id = ?",
            comment,
            now(),
            req.planId ?? "",
          );
          close("approved");
          setPhase(ctx, r.id, "running");
          const stages = steps.filter((s) => stepIds.has(s.id)).map((s) => `ステップ${s.seq}「${s.title}」`);
          const stageText = stages.length
            ? `CEOの承認が必要なステップ：${stages.join("、")}`
            : "CEOの承認が必要なステップはありません";
          say(`${at} ${change ? "計画の変更" : "計画書"}を承認しました。${stageText}。${comment}`.trim());
          addManagerEvent(
            ctx,
            r.id,
            "plan_approved",
            `CEOが${change ? "計画の変更" : "計画書"}を承認しました。${stageText}。${comment ? `CEOのコメント：${comment}。` : ""}${change ? "完了していない最初のステップ" : "ステップ1"}から request_work でメンバーに依頼してください。`,
          );
        } else if (input.decision === "return") {
          needComment();
          run(
            ctx.db,
            "UPDATE plans SET status = 'returned', comment = ?, decided_at = ? WHERE id = ?",
            comment,
            now(),
            req.planId ?? "",
          );
          close("returned");
          if (change) {
            setPhase(ctx, r.id, "running");
            say(`${at} 計画の変更を差し戻します。${comment}`);
            addManagerEvent(
              ctx,
              r.id,
              "plan_returned",
              `CEOが計画の変更を差し戻しました。指摘：${comment}\nいまの計画書のまま進めるか、指摘を反映して submit_plan で出し直してください。`,
            );
          } else {
            setPhase(ctx, r.id, "planning");
            say(`${at} 計画書を差し戻します。${comment}`);
            addManagerEvent(
              ctx,
              r.id,
              "plan_returned",
              `CEOが計画書を差し戻しました。指摘：${comment}\n指摘を反映した計画書を submit_plan で出し直してください。`,
            );
          }
        } else throw new OperationError("計画の確認では、承認か差し戻しを選んでください");
        break;
      }
      case "stage_approval": {
        const step = one<{ id: string; seq: number; title: string }>(
          ctx.db,
          "SELECT id, seq, title FROM plan_steps WHERE id = ?",
          req.stepId ?? "",
        );
        if (!step) throw new OperationError("ステップが見つかりません", 404);
        if (input.decision === "approve") {
          run(ctx.db, "UPDATE plan_steps SET status = 'done' WHERE id = ?", step.id);
          close("approved");
          syncApprovalPhase(ctx, r.id);
          say(`${at} ステップ${step.seq}「${step.title}」を承認しました。${comment}`.trim());
          const plan = currentPlan(ctx.db, r.id);
          addManagerEvent(
            ctx,
            r.id,
            "stage_approved",
            `CEOがステップ${step.seq}「${step.title}」を承認しました。${comment ? `コメント：${comment}。` : ""}${plan ? nextStepsAdvice(ctx.db, plan) : "次のステップに進んでください。"}`,
          );
        } else if (input.decision === "return") {
          needComment();
          run(
            ctx.db,
            "UPDATE plan_steps SET status = 'in_progress', return_count = return_count + 1 WHERE id = ?",
            step.id,
          );
          close("returned");
          syncApprovalPhase(ctx, r.id);
          say(`${at} ステップ${step.seq}「${step.title}」を差し戻します。${comment}`);
          addManagerEvent(
            ctx,
            r.id,
            "stage_returned",
            `CEOがステップ${step.seq}「${step.title}」を差し戻しました。指摘：${comment}\n指摘をもとに request_work でやり直しを依頼し、確認してから complete_step で出し直してください。`,
          );
        } else if (input.decision === "cancel") {
          close("withdrawn");
          cancelledRun = cancelInTx(ctx, r.project_id, comment);
        } else throw new OperationError("承認・差し戻し・中止から選んでください");
        break;
      }
      case "completion_approval": {
        if (input.decision === "approve") {
          close("approved");
          say(`${at} 完了を承認しました。${comment}`.trim());
          finishRun(ctx, r.id, "completed");
        } else if (input.decision === "return") {
          needComment();
          close("returned");
          setPhase(ctx, r.id, "running");
          say(`${at} 完了の報告を差し戻します。${comment}`);
          addManagerEvent(
            ctx,
            r.id,
            "completion_returned",
            `CEOが完了の報告を差し戻しました。指摘：${comment}\n直す作業が要るなら、ステップを足した計画書を submit_plan で出し直し（完了したステップは carry_over で引き継ぐ）、CEOの承認を得てから依頼してください。終わったら report_completion で報告し直してください。`,
          );
        } else throw new OperationError("承認か差し戻しを選んでください");
        break;
      }
      case "question": {
        if (input.decision !== "answer") throw new OperationError("回答を入力してください");
        if (!comment) throw new OperationError("回答を入力してください");
        close("answered");
        say(`${at} ${comment}`);
        addManagerEvent(
          ctx,
          r.id,
          "ceo_answer",
          `CEOから回答がありました：${comment}\n回答を踏まえて作業を進めてください。`,
        );
        break;
      }
      case "report": {
        close("acknowledged");
        break;
      }
      case "decision": {
        const perm = one<{ id: string }>(
          ctx.db,
          "SELECT id FROM permission_requests WHERE ceo_request_id = ? AND status = 'escalated'",
          requestId,
        );
        if (input.decision === "return") {
          needComment();
          close("returned");
          if (perm)
            run(ctx.db, "UPDATE permission_requests SET status = 'open', ceo_request_id = NULL WHERE id = ?", perm.id);
          say(`${at} 決裁依頼「${req.title}」を差し戻します。${comment}`);
          addManagerEvent(
            ctx,
            r.id,
            "decision_returned",
            `CEOが決裁依頼「${req.title}」を差し戻しました。指摘：${comment}\n指摘を踏まえて、選択肢を見直して request_decision で出し直すか、あなたの判断で進めてください。`,
          );
          break;
        }
        if (input.decision !== "choose") throw new OperationError("選択肢を選ぶか、差し戻してください");
        const option = typeof input.choice === "number" ? req.options[input.choice] : undefined;
        if (!option || input.choice === undefined) throw new OperationError("選択肢を選んでください");
        // 権限の追加の依頼（Q111）：選んだ先に持たせる。いまの仕組みに移る前の依頼（許可する／許可しない）は、プロジェクトの間だけ持たせる
        const ask = permissionAskOf(ctx, requestId);
        const scope: PermissionScope | null =
          ask || perm
            ? req.options.length >= 4
              ? ((["run", "employee", "department"] as const)[input.choice] ?? null)
              : input.choice === 0
                ? "run"
                : null
            : null;
        run(
          ctx.db,
          "UPDATE ceo_requests SET status = 'decided', decided_device = ?, choice = ?, comment = ?, decided_at = ?, version = version + 1 WHERE id = ?",
          ctx.device ?? null,
          input.choice,
          comment,
          now(),
          requestId,
        );
        say(`${at} 決裁：「${option.label}」とします。${comment}`.trim());
        if (perm) settlePermission(ctx, perm.id, scope !== null, ceo, comment, scope ?? "run");
        else if (ask && scope) {
          grantCapability(ctx, {
            scope,
            runId: r.id,
            employeeId: ask.employeeId,
            departmentId: r.department_id,
            capability: ask.capability,
          });
          addHistory(ctx, {
            kind: "permission_approved",
            summary: `${capabilityLabel(ask.capability)}の追加をCEOが承認（${scopeLabel(scope)}）`,
            actorId: ceo,
            runId: r.id,
            data: { capability: ask.capability, employeeId: ask.employeeId, scope, requestId },
          });
        }
        // 接続の操作の承認（版の印。Q112）
        const operation = operationDecisionText(
          JSON.parse(
            one<{ data: string }>(ctx.db, "SELECT data FROM ceo_requests WHERE id = ?", requestId)?.data ?? "{}",
          ),
          input.choice,
        );
        addManagerEvent(
          ctx,
          r.id,
          "decision_made",
          `CEOが決裁依頼「${req.title}」に「${option.label}」を選びました（影響：${option.impact}）。${comment ? `コメント：${comment}。` : ""}${perm ? "申請したメンバーには AIDC が結果を伝え、作業を再開させます。" : ask && scope ? `「${capabilityLabel(ask.capability)}」が使えるようになりました（${scopeLabel(scope)}）。次の作業から使えます。` : (operation ?? "決裁に沿って進めてください。")}`,
        );
        break;
      }
      case "application": {
        const app = req.application;
        if (!app) throw new OperationError("申請の内容が見つかりません", 404);
        const type = applicationType(app);
        if (type !== "install" && input.decision !== "return" && !externalAllowed(ctx.db))
          throw new OperationError(
            "設定 › アクセス権限で外部サービスへの送信を止めているため承認できません。差し戻すか、設定を変えてください",
            409,
          );
        if (input.decision === "return") {
          needComment();
          close("returned");
          say(`${at} ${APPLICATION_TYPE_LABEL[type]}の申請「${app.service}」を差し戻します。${comment}`);
          addManagerEvent(
            ctx,
            r.id,
            "application_returned",
            `CEOが${APPLICATION_TYPE_LABEL[type]}の申請「${app.service}」を差し戻しました。指摘：${comment}\n指摘を反映して submit_application で出し直すか、使わずに進める計画にしてください。`,
          );
          break;
        }
        if (type !== "service") {
          if (input.decision !== "approve") throw new OperationError("承認か差し戻しを選んでください");
          const approved: ApplicationData = { ...app };
          let told: string;
          if (type === "install") {
            // 入ったかは AIDC が確かめる（decideRequest）。確かめずにここへ来たものは受け付けない
            if (!checked?.found || !app.install)
              throw new OperationError(checked?.problem ?? "入ったことを確かめられませんでした", 409);
            const where = [checked.version, checked.path].filter(Boolean).join("、");
            approved.install = { ...app.install, path: checked.path, version: checked.version };
            approved.approvedScope = `この Mac に入っていることを確かめました（${where}）`;
            told = `「${app.service}」がこの Mac に入り、AIDC が確かめました（${where}）。メンバーのコマンドから「${app.install.command}」で使えます。`;
          } else {
            // 通信できる範囲を広げる操作のため、PC でだけ承認する（Q118・Q114）
            pcOnly(ctx, "置き場の追加の承認");
            if (app.language) {
              const on = settingValue(ctx.db, "access.packages").split(",");
              applySetting(
                ctx,
                "access.packages",
                PACKAGE_LANGUAGES.map((l) => l.id as string)
                  .filter((l) => l === app.language || on.includes(l))
                  .join(","),
              );
            } else {
              const on = settingValue(ctx.db, "access.packageHosts").split(",").filter(Boolean);
              applySetting(ctx, "access.packageHosts", [...new Set([...on, ...app.domains])].join(","));
            }
            approved.approvedScope = "アプリ全体のライブラリの取得の置き場に足しました。設定 › アクセス権限で外せます";
            told = `「${app.service}」をライブラリの取得の置き場に足しました。ライブラリの取得とコマンド実行の権限を持つメンバーの、次の作業から通信できます。`;
            ctx.bus.emit({ topic: "settings" });
          }
          run(
            ctx.db,
            "UPDATE ceo_requests SET status = 'approved', decided_device = ?, comment = ?, data = ?, decided_at = ?, version = version + 1 WHERE id = ?",
            ctx.device ?? null,
            comment,
            JSON.stringify(approved),
            now(),
            requestId,
          );
          const label = APPLICATION_TYPE_LABEL[type];
          const doc = saveDocument(ctx, {
            departmentId: r.department_id,
            runId: r.id,
            title: `利用申請書：${app.service}`,
            kind: "application",
            authorId: req.fromId,
            body: applicationRecord(approved, manager?.name ?? "", now()),
          });
          say(`${at} ${told}${comment ? `\n${comment}` : ""}`);
          addManagerEvent(
            ctx,
            r.id,
            "application_approved",
            `CEOが${label}の申請「${app.service}」に対応しました。${told}${comment ? `CEOのコメント：${comment}。` : ""}\nこれを待っていたステップがあれば、request_work で同じメンバーに依頼し直してください（前の作業の続きから進みます）。`,
          );
          addHistory(ctx, {
            kind: "application_approved",
            summary: `${label}「${app.service}」を承認（${approved.approvedScope}）`,
            actorId: ceo,
            departmentId: r.department_id,
            projectId: r.project_id,
            runId: r.id,
            data: { requestId, documentId: doc.id },
          });
          break;
        }
        if (!app.paid) {
          if (input.decision !== "approve") throw new OperationError("承認か差し戻しを選んでください");
          if (!comment) throw new OperationError("承認範囲（使ってよい用途・量・期間）を入力してください");
          const approved = { ...app, approvedScope: comment };
          run(
            ctx.db,
            "UPDATE ceo_requests SET status = 'approved', decided_device = ?, comment = ?, data = ?, decided_at = ?, version = version + 1 WHERE id = ?",
            ctx.device ?? null,
            comment,
            JSON.stringify(approved),
            now(),
            requestId,
          );
          const doc = saveDocument(ctx, {
            departmentId: r.department_id,
            runId: r.id,
            title: `利用申請書：${app.service}`,
            kind: "application",
            authorId: req.fromId,
            body: applicationRecord(approved, manager?.name ?? "", now()),
          });
          say(`${at} 利用申請「${app.service}」を承認します。承認範囲：${comment}`);
          addManagerEvent(
            ctx,
            r.id,
            "application_approved",
            `CEOが利用申請「${app.service}」を承認しました。承認範囲：${comment}\n申請書は資料室に保管しました。この範囲の中でだけ使えます。メンバーに使わせるときは request_work の grant に service:${app.service} を入れてください。`,
          );
          addHistory(ctx, {
            kind: "application_approved",
            summary: `利用申請「${app.service}」を承認（${comment}）`,
            actorId: ceo,
            departmentId: r.department_id,
            projectId: r.project_id,
            runId: r.id,
            data: { requestId, documentId: doc.id },
          });
          break;
        }
        // 有料のもの：代案の採用、プロジェクトの変更、破棄から選ぶ（初版では有料のものは使わない）
        const choices = { adopt_alternative: 0, change_project: 1, discard: 2 } as const;
        if (!(input.decision in choices))
          throw new OperationError("代案の採用、プロジェクトの変更、破棄から選んでください");
        const choice = choices[input.decision as keyof typeof choices];
        if (input.decision === "change_project" && !comment) throw new OperationError("どう変えるかを入力してください");
        run(
          ctx.db,
          "UPDATE ceo_requests SET status = 'decided', decided_device = ?, choice = ?, comment = ?, decided_at = ?, version = version + 1 WHERE id = ?",
          ctx.device ?? null,
          choice,
          comment,
          now(),
          requestId,
        );
        if (input.decision === "adopt_alternative") {
          say(`${at} 「${app.service}」は使わず、無料の代案で進めてください。${comment}`.trim());
          addManagerEvent(
            ctx,
            r.id,
            "application_alternative",
            `CEOが有料の「${app.service}」の代わりに、無料の代案（${app.freeAlternative ?? ""}）で進めるよう決めました。${comment ? `コメント：${comment}。` : ""}計画が変わるなら submit_plan で出し直してください。`,
          );
        } else if (input.decision === "change_project") {
          say(`${at} 「${app.service}」が要らないように、プロジェクトを変えます。${comment}`);
          addManagerEvent(
            ctx,
            r.id,
            "application_change",
            `CEOが有料の「${app.service}」を使わずに済むよう、プロジェクトを変えると決めました。変更：${comment}\n変更に合わせて計画を見直し、submit_plan で出し直してください。`,
          );
        } else {
          say(`${at} 「${app.service}」が要るため、このプロジェクトは破棄します。${comment}`.trim());
          cancelledRun = cancelInTx(ctx, r.project_id, comment || `有料の「${app.service}」が要るため破棄`);
        }
        break;
      }
      case "staffing": {
        // 人員の追加依頼：CEOは雇用・配置してから「追加を終える」か、雇用せずに進めるよう指示する
        const data = req.staffing;
        const added = all<{ id: string; name: string; handle: string; role: string }>(
          ctx.db,
          `SELECT e.id, e.name, e.handle, r.name AS role FROM assignments a JOIN employees e ON e.id = a.employee_id
             JOIN roles r ON r.id = e.role_id
            WHERE a.department_id = ? AND a.position = 'member' AND a.started_at >= ? AND a.ended_at IS NULL
            ORDER BY a.started_at`,
          r.department_id,
          req.createdAt,
        );
        const steps = data?.steps.length ? `（ステップ${data.steps.join("・")}）` : "";
        if (input.decision === "approve") {
          if (added.length === 0)
            throw new OperationError(
              "まだメンバーを追加していません。雇用・配置してから追加を終えるか、「雇用せずに進める」を選んでください",
              409,
            );
          run(
            ctx.db,
            "UPDATE ceo_requests SET status = 'approved', decided_device = ?, comment = ?, data = ?, decided_at = ?, version = version + 1 WHERE id = ?",
            ctx.device ?? null,
            comment,
            JSON.stringify({ ...data, added: added.map((a) => a.id) }),
            now(),
            requestId,
          );
          const names = added.map((a) => `@${a.handle}（${a.role}）`).join("、");
          say(`${at} 人員を追加しました：${names}。${comment}`.trim());
          addManagerEvent(
            ctx,
            r.id,
            "staffing_done",
            `CEOが人員の追加依頼「${data?.role ?? ""}」${steps}に対応し、${names} を部署に配属しました。${comment ? `コメント：${comment}。` : ""}人員待ちだったステップの担当を決め、計画を変えるなら submit_plan で出し直してから、request_work で依頼してください。`,
          );
        } else if (input.decision === "proceed") {
          close("answered");
          say(`${at} 人員は追加せず、いまのメンバーで進めてください。${comment}`.trim());
          addManagerEvent(
            ctx,
            r.id,
            "staffing_declined",
            `CEOは人員の追加依頼「${data?.role ?? ""}」${steps}に対し、雇用せずに進めるよう指示しました。${comment ? `コメント：${comment}。` : ""}既存のメンバーに作業を割り当て直し、submit_plan で計画書を更新してください。`,
          );
        } else {
          throw new OperationError("人員の追加依頼には「追加を終える」か「雇用せずに進める」で答えてください");
        }
        break;
      }
    }
    addHistory(ctx, {
      kind: "ceo_decision",
      summary: `${req.title}：${
        {
          approve: "承認",
          return: "差し戻し",
          answer: "回答",
          acknowledge: "確認",
          cancel: "中止",
          choose: `「${req.options[input.choice ?? -1]?.label ?? ""}」`,
          adopt_alternative: "代案を採用",
          change_project: "プロジェクトを変更",
          discard: "破棄",
          proceed: "雇用せずに進める",
        }[input.decision] ?? input.decision
      }`,
      actorId: ceo,
      departmentId: r.department_id,
      projectId: r.project_id,
      runId: r.id,
      data: { requestId, comment },
    });
    ctx.bus.emit({ topic: "inbox" }, { topic: "projects", projectId: r.project_id });
  });
  if (cancelledRun) ctx.abortRun?.(cancelledRun);
  return result;
}

/** 承認された利用申請書（資料室の申請書の置き場に保管する） */
function applicationRecord(a: ApplicationData, managerName: string, at: string) {
  return [
    `# 利用申請書：${a.service}`,
    "",
    `- 申請者：${managerName}（部長）`,
    `- 承認日：${at.slice(0, 10)}`,
    "",
    "## 申請の内容",
    ...(applicationType(a) === "service"
      ? [
          `- ツール・サービス：${a.service}`,
          `- 用途：${a.purpose}`,
          `- 利用量の見込み：${a.usage}`,
          `- 期間：${a.period}`,
          `- 費用：${a.paid ? "有料" : "無料"}`,
        ]
      : [`- 種類：${APPLICATION_TYPE_LABEL[applicationType(a)]}`, `- 対象：${a.service}`, `- 理由：${a.purpose}`]),
    ...(a.install ? [`- 入れ方：${a.install.how}`, `- 確かめるコマンド：${a.install.command}`] : []),
    ...(a.domains.length ? [`- 使う場所：${a.domains.join("、")}`] : []),
    "",
    applicationType(a) === "service" ? "## 承認範囲（CEO）" : "## 結果",
    a.approvedScope ?? "",
    "",
  ].join("\n");
}

/** 依頼済みで進行中の回（中止を受け付けたものを除く）を取り出す */
function runningRun(ctx: Ctx, projectId: string) {
  const p = projectRow(ctx.db, projectId);
  const r = latestRun(ctx.db, projectId);
  if (!p || !r || !ACTIVE_PHASES.includes(r.phase)) throw new OperationError("進行中のプロジェクトではありません", 409);
  if (r.cancel_requested_at) throw new OperationError("このプロジェクトは中止を受け付けています", 409, true);
  const dept = one<{ manager_id: string | null }>(
    ctx.db,
    "SELECT manager_id FROM departments WHERE id = ?",
    r.department_id,
  );
  return { p, r, managerId: dept?.manager_id ?? null };
}

function bumpProject(ctx: Ctx, projectId: string, runId: string) {
  run(ctx.db, "UPDATE projects SET version = version + 1, updated_at = ? WHERE id = ?", now(), projectId);
  run(ctx.db, "UPDATE project_runs SET version = version + 1 WHERE id = ?", runId);
}

/**
 * プロジェクトを中断する。新しい作業を始めず、実行中の作業は結果を受け取ってから止める（一時停止）。
 * 部署と社員は「中断中」になる
 */
export function pauseProject(ctx: Ctx, projectId: string, version: unknown) {
  let abortNow: string | undefined;
  tx(ctx.db, () => {
    const cur = projectRow(ctx.db, projectId);
    checkVersion(cur?.version, version);
    // 定期プロジェクトは予定も止める（中断中に来た予定回はスキップ）。回の合間なら予定だけを止める
    if (cur?.schedule && cur.status === "requested") {
      if (cur.paused_at) throw new OperationError("すでに中断しています", 409, true);
      run(ctx.db, "UPDATE projects SET paused_at = ? WHERE id = ?", now(), projectId);
      if (!isRunning(ctx, projectId)) {
        run(ctx.db, "UPDATE projects SET version = version + 1, updated_at = ? WHERE id = ?", now(), projectId);
        addHistory(ctx, {
          kind: "project_paused",
          summary: `定期プロジェクト「${cur.title}」を中断（予定を止めました）`,
          actorId: ceoId(ctx),
          departmentId: cur.department_id,
          projectId,
        });
        ctx.bus.emit({ topic: "projects", projectId }, { topic: "org" });
        return;
      }
    }
    const { p, r, managerId } = runningRun(ctx, projectId);
    if (r.paused_at) throw new OperationError("すでに中断しています", 409, true);
    run(ctx.db, "UPDATE project_runs SET paused_at = ? WHERE id = ?", now(), r.id);
    bumpProject(ctx, projectId, r.id);
    // 設定 › 実行管理の「中断したときの実行中の作業」
    abortNow = settingValue(ctx.db, "run.onPause") === "now" ? r.id : undefined;
    postMessage(ctx, {
      departmentId: r.department_id,
      runId: r.id,
      senderId: ceoId(ctx),
      kind: "system",
      body: abortNow
        ? "CEOがプロジェクトを中断しました。新しい作業は始めず、実行中の作業もすぐに止めます。再開すると、止めたところから状況を確かめて続けます。"
        : "CEOがプロジェクトを中断しました。新しい作業は始めません。実行中の作業は結果を受け取ってから止めます。",
      mentions: managerId ? [managerId] : [],
    });
    addHistory(ctx, {
      kind: "project_paused",
      summary: `プロジェクト「${p.title}」を中断`,
      actorId: ceoId(ctx),
      departmentId: r.department_id,
      projectId,
      runId: r.id,
    });
    ctx.bus.emit(
      { topic: "projects", projectId },
      { topic: "org" },
      { topic: "messages", departmentId: r.department_id },
    );
  });
  if (abortNow) ctx.abortRun?.(abortNow);
}

/** 回でAIを動かした時間の合計（分）。最後に再開してからの分だけを数える（設定 › 実行管理の総実行時間） */
export function usedMinutes(db: Ctx["db"], runId: string): number {
  const since =
    one<{ at: string | null }>(
      db,
      "SELECT max(at) AS at FROM history WHERE run_id = ? AND kind = 'project_resumed'",
      runId,
    )?.at ?? "";
  return (
    one<{ m: number | null }>(
      db,
      `SELECT sum((julianday(coalesce(ended_at, ?)) - julianday(started_at)) * 1440) AS m
         FROM agent_runs WHERE run_id = ? AND started_at > ?`,
      now(),
      runId,
      since,
    )?.m ?? 0
  );
}

/**
 * AIDC がプロジェクトを中断する（総実行時間の上限・起動したときの再開の設定）。進行中で中断していない回だけ。
 * 中断したら true
 */
export function holdRun(
  ctx: Ctx,
  runId: string,
  why: { message: string; summary: string; report?: { title: string; body: string } },
): boolean {
  return tx(ctx.db, () => {
    const r = one<{
      project_id: string;
      department_id: string;
      phase: string;
      paused_at: string | null;
      cancel_requested_at: string | null;
    }>(
      ctx.db,
      "SELECT project_id, department_id, phase, paused_at, cancel_requested_at FROM project_runs WHERE id = ?",
      runId,
    );
    if (!r || !ACTIVE_PHASES.includes(r.phase as never) || r.paused_at || r.cancel_requested_at) return false;
    run(ctx.db, "UPDATE project_runs SET paused_at = ? WHERE id = ?", now(), runId);
    bumpProject(ctx, r.project_id, runId);
    const managerId = one<{ manager_id: string | null }>(
      ctx.db,
      "SELECT manager_id FROM departments WHERE id = ?",
      r.department_id,
    )?.manager_id;
    postMessage(ctx, {
      departmentId: r.department_id,
      runId,
      senderId: managerId ?? ceoId(ctx),
      kind: "system",
      body: why.message,
    });
    if (why.report && managerId)
      createCeoRequest(ctx, {
        runId,
        departmentId: r.department_id,
        fromId: managerId,
        kind: "report",
        ...why.report,
      });
    addHistory(ctx, {
      kind: "project_paused",
      summary: why.summary,
      departmentId: r.department_id,
      projectId: r.project_id,
      runId,
    });
    ctx.bus.emit(
      { topic: "projects", projectId: r.project_id },
      { topic: "org" },
      { topic: "messages", departmentId: r.department_id },
    );
    return true;
  });
}

/** 総実行時間の上限に達した回を中断して、CEOに知らせる */
export function pauseForBudget(ctx: Ctx, runId: string, limit: number, used: number) {
  const title =
    one<{ title: string }>(
      ctx.db,
      "SELECT p.title FROM project_runs r JOIN projects p ON p.id = r.project_id WHERE r.id = ?",
      runId,
    )?.title ?? "";
  const minutes = Math.round(used);
  return holdRun(ctx, runId, {
    message: `総実行時間の上限（${limit}分）に達したため、AIDCがプロジェクトを中断しました（この回でAIを動かした時間：約${minutes}分）。続けるときは「再開」を押してください。再開すると、そこから数え直します。`,
    summary: `プロジェクト「${title}」を中断（総実行時間の上限 ${limit}分に達しました）`,
    report: {
      title: `総実行時間の上限で中断しました：${title}`,
      body: `この回でAIを動かした時間が約${minutes}分になり、設定 › 実行管理の総実行時間の上限（${limit}分）に達したため中断しました。\n続けるときは部署の部屋かプロジェクトの詳細で「再開」を押してください。上限は設定 › 実行管理で変えられます。`,
    },
  });
}

/** 中断したプロジェクトを再開する。中断前の状態から続ける */
export function resumeProject(ctx: Ctx, projectId: string, version: unknown) {
  tx(ctx.db, () => {
    const cur = projectRow(ctx.db, projectId);
    checkVersion(cur?.version, version);
    if (cur?.schedule && cur.paused_at) {
      run(ctx.db, "UPDATE projects SET paused_at = NULL WHERE id = ?", projectId);
      if (!isRunning(ctx, projectId)) {
        run(ctx.db, "UPDATE projects SET version = version + 1, updated_at = ? WHERE id = ?", now(), projectId);
        addHistory(ctx, {
          kind: "project_resumed",
          summary: `定期プロジェクト「${cur.title}」を再開（予定を再開しました）`,
          actorId: ceoId(ctx),
          departmentId: cur.department_id,
          projectId,
        });
        // 待機中の回があり、部署が空いていれば始める
        if (cur.department_id) startWaiting(ctx, cur.department_id);
        ctx.bus.emit({ topic: "projects", projectId }, { topic: "org" });
        return;
      }
    }
    const { p, r } = runningRun(ctx, projectId);
    if (!r.paused_at) throw new OperationError("中断していません", 409, true);
    run(ctx.db, "UPDATE project_runs SET paused_at = NULL WHERE id = ?", r.id);
    bumpProject(ctx, projectId, r.id);
    postMessage(ctx, {
      departmentId: r.department_id,
      runId: r.id,
      senderId: ceoId(ctx),
      kind: "system",
      body: "CEOがプロジェクトを再開しました。中断前の状態から続けます。",
    });
    addHistory(ctx, {
      kind: "project_resumed",
      summary: `プロジェクト「${p.title}」を再開`,
      actorId: ceoId(ctx),
      departmentId: r.department_id,
      projectId,
      runId: r.id,
    });
    ctx.bus.emit(
      { topic: "projects", projectId },
      { topic: "org" },
      { topic: "messages", departmentId: r.department_id },
    );
  });
  ctx.kick();
}

/**
 * プロジェクトを中止する（画面で確認のうえ）。依頼中の作業を取り消し、CEOへの未対応の依頼を取り下げ、
 * 実行中のAIに終了を求める。部長が中止時点の実績書を作って資料室に保管すると、回が中止になる。
 * 中止したプロジェクトは再開できない
 */
export function cancelProject(ctx: Ctx, projectId: string, version: unknown, reason?: unknown) {
  const runId = tx(ctx.db, () => {
    checkVersion(projectRow(ctx.db, projectId)?.version, version);
    return cancelInTx(ctx, projectId, optional(reason));
  });
  if (runId) ctx.abortRun?.(runId);
  return runId;
}

/** 回が進行中か（中止を受け付けたものを含む） */
function isRunning(ctx: Ctx, projectId: string) {
  const r = latestRun(ctx.db, projectId);
  return Boolean(r && ACTIVE_PHASES.includes(r.phase));
}

/**
 * 中止する。定期プロジェクトの中止はプロジェクト全体の中止とし、進行中の回を止めて、以後の回も始めない。
 * 回の合間（待機中を含む）なら、その場で中止にする。進行中の回がなければ undefined を返す
 */
function cancelInTx(ctx: Ctx, projectId: string, reason: string): string | undefined {
  const cur = projectRow(ctx.db, projectId);
  if (cur?.schedule && cur.status === "requested") {
    stopSchedule(ctx, projectId);
    if (!isRunning(ctx, projectId)) {
      run(
        ctx.db,
        "UPDATE projects SET status = 'cancelled', paused_at = NULL, updated_at = ?, version = version + 1 WHERE id = ?",
        now(),
        projectId,
      );
      addHistory(ctx, {
        kind: "project_cancelled",
        summary: `定期プロジェクト「${cur.title}」を中止しました（以後の回は始めません）${reason ? `。理由：${reason}` : ""}`,
        actorId: ceoId(ctx),
        departmentId: cur.department_id,
        projectId,
      });
      ctx.bus.emit({ topic: "projects", projectId }, { topic: "org" });
      return undefined;
    }
  }
  const { p, r, managerId } = runningRun(ctx, projectId);
  const t = now();
  run(
    ctx.db,
    "UPDATE tasks SET status = 'cancelled', updated_at = ? WHERE run_id = ? AND status IN ('queued', 'running', 'reported')",
    t,
    r.id,
  );
  run(
    ctx.db,
    "UPDATE ceo_requests SET status = 'withdrawn', version = version + 1 WHERE run_id = ? AND status = 'open'",
    r.id,
  );
  run(ctx.db, "UPDATE manager_events SET handled_at = ? WHERE run_id = ? AND handled_at IS NULL", t, r.id);
  run(ctx.db, "UPDATE project_runs SET cancel_requested_at = ?, paused_at = NULL WHERE id = ?", t, r.id);
  bumpProject(ctx, projectId, r.id);
  addHistory(ctx, {
    kind: "project_cancel_requested",
    summary: `プロジェクト「${p.title}」の中止${reason ? `（理由：${reason}）` : ""}`,
    actorId: ceoId(ctx),
    departmentId: r.department_id,
    projectId,
    runId: r.id,
  });
  const manager = managerId ? employeeById(ctx.db, managerId) : undefined;
  if (!manager) {
    finishCancelled(ctx, r.id, ceoId(ctx));
    return r.id;
  }
  postMessage(ctx, {
    departmentId: r.department_id,
    runId: r.id,
    senderId: ceoId(ctx),
    kind: "text",
    body: `@${manager.handle} プロジェクトを中止します。${reason ? `理由：${reason}。` : ""}中止時点の実績書を作ってください。`,
    mentions: [manager.id],
  });
  addManagerEvent(
    ctx,
    r.id,
    "cancel_requested",
    `CEOがプロジェクトを中止しました。${reason ? `理由：${reason}。` : ""}メンバーへの依頼はAIDCが取り消しました。新しい作業は行わず、report_cancellation で中止時点のプロジェクト実績書（行ったこと、終わったステップと成果物、途中のもの、残った課題）を出してください。`,
  );
  ctx.bus.emit({ topic: "projects", projectId }, { topic: "org" }, { topic: "inbox" });
  return r.id;
}

/** CEOが部署の部屋に投稿する。CEOの投稿は部長が受け取る */
export function postCeoMessage(ctx: Ctx, departmentId: string, body: unknown) {
  const text = required(body, "メッセージ");
  const dept = one<{ id: string; manager_id: string | null; status: string }>(
    ctx.db,
    "SELECT id, manager_id, status FROM departments WHERE id = ?",
    departmentId,
  );
  if (!dept) throw new OperationError("部署が見つかりません", 404);
  if (dept.status !== "active") throw new OperationError("解体した部署の部屋には送信できません（読み取り専用）", 409);
  const r = activeRun(ctx.db, departmentId);
  const id = postMessage(ctx, {
    departmentId,
    runId: r?.id,
    senderId: ceoId(ctx),
    kind: "text",
    body: text,
    mentions: dept.manager_id ? [dept.manager_id] : [],
  });
  addHistory(ctx, {
    kind: "ceo_message",
    summary: `CEOの指示：${text.length > 120 ? `${text.slice(0, 120)}…` : text}`,
    actorId: ceoId(ctx),
    departmentId,
    runId: r?.id,
  });
  if (r) {
    // 続けて失敗して止まった対応は、CEOの指示をきっかけにやり直す（T3）
    run(
      ctx.db,
      "UPDATE manager_events SET failed_at = NULL, tries = 0, not_before = NULL, error = '' WHERE run_id = ? AND failed_at IS NOT NULL AND handled_at IS NULL",
      r.id,
    );
    addManagerEvent(
      ctx,
      r.id,
      "ceo_message",
      `CEOが部屋に投稿しました：${text}\n必要なら計画や作業に反映し、message_ceo で返答してください。`,
    );
  }
  return id;
}

export { latestRun };

/** 決裁依頼が権限の追加の依頼なら、その中身（Q111） */
function permissionAskOf(ctx: Ctx, requestId: string): PermissionAsk | undefined {
  const row = one<{ data: string }>(ctx.db, "SELECT data FROM ceo_requests WHERE id = ?", requestId);
  try {
    const p = (JSON.parse(row?.data ?? "{}") as { permission?: PermissionAsk }).permission;
    return p?.employeeId && p.capability ? p : undefined;
  } catch {
    return undefined;
  }
}

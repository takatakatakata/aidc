import type { DecisionInput, ProjectInput } from "@aidc/shared";
import {
  addHistory,
  addManagerEvent,
  type Ctx,
  ceoId,
  finishCancelled,
  finishRun,
  latestRun,
  postMessage,
  setPhase,
} from "./ops.ts";
import { ACTIVE_PHASES, activeRun, employeeById, projectRow, requests } from "./queries.ts";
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

function readInput(input: ProjectInput) {
  return {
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
  const id = newId("prj");
  run(
    ctx.db,
    `INSERT INTO projects (id, title, body, goal, completion_approval, refs, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    p.title,
    p.body,
    p.goal,
    p.completionApproval ? 1 : 0,
    p.refs,
    p.notes,
    now(),
    now(),
  );
  addHistory(ctx, {
    kind: "project_created",
    summary: `プロジェクト「${p.title}」を作成`,
    actorId: ceoId(ctx),
    projectId: id,
  });
  ctx.bus.emit({ topic: "projects", projectId: id });
  return id;
}

export function updateProject(ctx: Ctx, id: string, input: ProjectInput & { version: number }) {
  const cur = projectRow(ctx.db, id);
  checkVersion(cur?.version, input?.version);
  if (cur?.status !== "draft") throw new OperationError("依頼済みのプロジェクトは編集できません", 409);
  const p = readInput(input);
  run(
    ctx.db,
    `UPDATE projects SET title = ?, body = ?, goal = ?, completion_approval = ?, refs = ?, notes = ?,
       updated_at = ?, version = version + 1 WHERE id = ?`,
    p.title,
    p.body,
    p.goal,
    p.completionApproval ? 1 : 0,
    p.refs,
    p.notes,
    now(),
    id,
  );
  ctx.bus.emit({ topic: "projects", projectId: id });
}

/** 未依頼のプロジェクトを削除する。完了・中止したプロジェクトの削除（資料の扱いを選ぶ）は M4 */
export function deleteProject(ctx: Ctx, id: string, version: unknown) {
  const cur = projectRow(ctx.db, id);
  checkVersion(cur?.version, version);
  if (cur?.status !== "draft") throw new OperationError("削除できるのは未依頼のプロジェクトです", 409);
  run(ctx.db, "DELETE FROM projects WHERE id = ?", id);
  addHistory(ctx, { kind: "project_deleted", summary: `プロジェクト「${cur.title}」を削除`, actorId: ceoId(ctx) });
  ctx.bus.emit({ topic: "projects", projectId: id });
}

/** プロジェクトを部署に依頼する。部屋にCEOから部長へのメンションとして投稿され、部長が計画書を作る */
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
    if (activeRun(ctx.db, dept.id)) {
      throw new OperationError(`${dept.name}では別のプロジェクトが進行中のため依頼できません`, 409);
    }
    const manager = employeeById(ctx.db, dept.manager_id);
    const runId = newId("run");
    run(
      ctx.db,
      "INSERT INTO project_runs (id, project_id, seq, department_id, phase) VALUES (?, ?, 1, ?, 'planning')",
      runId,
      id,
      dept.id,
    );
    run(
      ctx.db,
      "UPDATE projects SET status = 'requested', department_id = ?, updated_at = ?, version = version + 1 WHERE id = ?",
      dept.id,
      now(),
      id,
    );
    postMessage(ctx, {
      departmentId: dept.id,
      runId,
      senderId: ceoId(ctx),
      kind: "request",
      body: `@${manager?.handle} プロジェクト「${cur.title}」をお願いします。計画書を作って確認を依頼してください。`,
    });
    addHistory(ctx, {
      kind: "project_requested",
      summary: `プロジェクト「${cur.title}」を${dept.name}に依頼`,
      actorId: ceoId(ctx),
      departmentId: dept.id,
      projectId: id,
      runId,
    });
    addManagerEvent(
      ctx,
      runId,
      "project_requested",
      "CEOからプロジェクトが依頼されました。プロジェクトの記載を読み、計画書を作って submit_plan で提出してください。",
    );
    ctx.bus.emit({ topic: "projects", projectId: id }, { topic: "org" });
    return runId;
  });
}

/** CEOへの依頼（受信箱）に答える：承認・差し戻し・回答・確認済み */
export function decide(ctx: Ctx, requestId: string, input: DecisionInput) {
  let cancelledRun: string | undefined;
  const result = tx(ctx.db, () => {
    const req = requests(ctx.db, { id: requestId })[0];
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
        "UPDATE ceo_requests SET status = ?, comment = ?, decided_at = ?, version = version + 1 WHERE id = ?",
        status,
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
          setPhase(ctx, r.id, "running");
          say(`${at} ステップ${step.seq}「${step.title}」を承認しました。${comment}`.trim());
          addManagerEvent(
            ctx,
            r.id,
            "stage_approved",
            `CEOがステップ${step.seq}「${step.title}」を承認しました。${comment ? `コメント：${comment}。` : ""}次のステップに進んでください。すべて終わっていれば report_completion で完了を報告してください。`,
          );
        } else if (input.decision === "return") {
          needComment();
          run(
            ctx.db,
            "UPDATE plan_steps SET status = 'in_progress', return_count = return_count + 1 WHERE id = ?",
            step.id,
          );
          close("returned");
          setPhase(ctx, r.id, "running");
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
    }
    addHistory(ctx, {
      kind: "ceo_decision",
      summary: `${req.title}：${{ approve: "承認", return: "差し戻し", answer: "回答", acknowledge: "確認", cancel: "中止" }[input.decision] ?? input.decision}`,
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
  tx(ctx.db, () => {
    checkVersion(projectRow(ctx.db, projectId)?.version, version);
    const { p, r, managerId } = runningRun(ctx, projectId);
    if (r.paused_at) throw new OperationError("すでに中断しています", 409, true);
    run(ctx.db, "UPDATE project_runs SET paused_at = ? WHERE id = ?", now(), r.id);
    bumpProject(ctx, projectId, r.id);
    postMessage(ctx, {
      departmentId: r.department_id,
      runId: r.id,
      senderId: ceoId(ctx),
      kind: "system",
      body: "CEOがプロジェクトを中断しました。新しい作業は始めません。実行中の作業は結果を受け取ってから止めます。",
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
}

/** 中断したプロジェクトを再開する。中断前の状態から続ける */
export function resumeProject(ctx: Ctx, projectId: string, version: unknown) {
  tx(ctx.db, () => {
    checkVersion(projectRow(ctx.db, projectId)?.version, version);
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
  ctx.abortRun?.(runId);
  return runId;
}

function cancelInTx(ctx: Ctx, projectId: string, reason: string) {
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
  if (dept?.status !== "active") throw new OperationError("部署が見つかりません", 404);
  const r = activeRun(ctx.db, departmentId);
  const id = postMessage(ctx, {
    departmentId,
    runId: r?.id,
    senderId: ceoId(ctx),
    kind: "text",
    body: text,
    mentions: dept.manager_id ? [dept.manager_id] : [],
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

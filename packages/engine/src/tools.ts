import { existsSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import {
  addHistory,
  addManagerEvent,
  type Ctx,
  ceoId,
  createCeoRequest,
  finishRun,
  postMessage,
  saveDocument,
  setPhase,
  workspaceDir,
} from "./ops.ts";
import { currentPlan, employeeByHandle, employeeById, employeeRows, projectRow } from "./queries.ts";
import { newId, now, one, run, tx } from "./util.ts";

// AIDC が部長とメンバーに渡す道具（MCP）。AIの操作はすべてここを通し、AIDC が状態と権限を確かめる。
// 道具の入力には AIDC が作った識別子を使わず、ステップの番号で指す（記録した応答を再生しても同じ結果になる）。

export type Caller = {
  agentRunId: string;
  employeeId: string;
  runId: string;
  role: "manager" | "member";
  taskId?: string;
};

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ToolResult {
  text: string;
  isError?: boolean;
}

/** 道具の使い方の誤りなど、AIに直してもらうためのエラー */
class ToolError extends Error {}

const str = { type: "string" };
const stepNo = { type: "integer", minimum: 1, description: "計画書のステップの番号（1から）" };

export const MANAGER_TOOLS: ToolDef[] = [
  {
    name: "submit_plan",
    description:
      "計画書をCEOに提出し、確認を依頼する。やることをステップとして順に並べる。CEOが承認するまで作業は始められない。実行中に計画を変える（ステップを足す・直す）ときも、変更後の計画書全体を出し直す。完了したステップは carry_over で引き継ぐ。",
    inputSchema: {
      type: "object",
      properties: {
        summary: { ...str, description: "計画の概要。目標・合格条件の確認方法、人員の過不足、前提を含める" },
        steps: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: {
              title: { ...str, description: "ステップの名前（例：調査）" },
              detail: { ...str, description: "やること" },
              assignee: { ...str, description: "依頼するメンバーの@ID" },
              deliverable: { ...str, description: "成果物（ファイル名と形式）" },
              check_method: { ...str, description: "成果の確認方法" },
              carry_over: {
                type: "integer",
                minimum: 1,
                description:
                  "計画の変更のときだけ使う。いまの計画書で完了したステップの番号を書くと、その成果を引き継ぎ、完了として扱う",
              },
            },
            required: ["title", "detail", "assignee", "deliverable", "check_method"],
          },
        },
      },
      required: ["summary", "steps"],
    },
  },
  {
    name: "request_work",
    description:
      "承認された計画書のステップをメンバーに依頼する。前のステップが終わっていないと依頼できない。依頼はすぐに受け付けられ、メンバーの報告はあとで届く。",
    inputSchema: {
      type: "object",
      properties: {
        step: stepNo,
        instruction: {
          ...str,
          description: "依頼文。目的、前のステップの成果（ファイル名と要点）、成果物の形式とファイル名、確認方法を書く",
        },
      },
      required: ["step", "instruction"],
    },
  },
  {
    name: "review_work",
    description: "メンバーから報告された成果を確認し、受理するか差し戻す。差し戻すと同じメンバーにやり直しを依頼する。",
    inputSchema: {
      type: "object",
      properties: {
        step: stepNo,
        decision: { type: "string", enum: ["accept", "return"] },
        comment: { ...str, description: "確認の観点と結果。差し戻すときは直すべき点と直し方" },
      },
      required: ["step", "decision", "comment"],
    },
  },
  {
    name: "complete_step",
    description:
      "受理した成果でステップを終える。CEOの承認が必要なステップは、AIDCがCEOに確認を依頼し、承認されるまで次に進めない。",
    inputSchema: {
      type: "object",
      properties: {
        step: stepNo,
        summary: { ...str, description: "成果の要点と根拠（CEOが確認するときに読む）" },
      },
      required: ["step", "summary"],
    },
  },
  {
    name: "save_document",
    description: "成果物や途中資料を部署の資料室に保存する。作業フォルダのファイルか、本文を渡す。",
    inputSchema: {
      type: "object",
      properties: {
        title: { ...str, description: "資料の名前" },
        kind: { type: "string", enum: ["deliverable", "working"], description: "deliverable=成果物、working=途中資料" },
        file: { ...str, description: "作業フォルダの中のファイル名（本文の代わり）" },
        body: { ...str, description: "資料の本文（Markdown）" },
      },
      required: ["title", "kind"],
    },
  },
  {
    name: "message_ceo",
    description: "部署の部屋でCEOにメンションして連絡する。CEOの判断や回答が必要なら question を true にする。",
    inputSchema: {
      type: "object",
      properties: {
        body: { ...str, description: "連絡の内容。判断を求めるときは選択肢と影響を書く" },
        question: { type: "boolean", description: "CEOの回答が必要か" },
      },
      required: ["body"],
    },
  },
  {
    name: "report_completion",
    description:
      "すべてのステップを終えたら、目標・合格条件の達成状況と根拠、プロジェクト実績書を出して完了を報告する。",
    inputSchema: {
      type: "object",
      properties: {
        summary: { ...str, description: "成果の要約" },
        assessment: { ...str, description: "目標・合格条件ごとの達成状況と根拠。確認できなかった項目と残課題" },
        record: { ...str, description: "プロジェクト実績書（Markdown）" },
      },
      required: ["summary", "assessment", "record"],
    },
  },
];

export const MEMBER_TOOLS: ToolDef[] = [
  {
    name: "submit_report",
    description: "部長に作業の結果を報告する。成果物は作業フォルダにファイルとして保存し、files にファイル名を入れる。",
    inputSchema: {
      type: "object",
      properties: {
        summary: { ...str, description: "何をしたか、確認したこと、残った懸念" },
        files: { type: "array", items: str, description: "成果物のファイル名（作業フォルダの中）" },
      },
      required: ["summary"],
    },
  },
];

const text = (v: unknown, label: string) => {
  if (typeof v !== "string" || !v.trim()) throw new ToolError(`${label}を入れてください`);
  return v.trim();
};

/** 作業フォルダの中のファイルだけを読む（外を指す名前は断る） */
function readWorkspaceFile(ctx: Ctx, runId: string, file: string) {
  const root = realpathSync(workspaceDir(ctx, runId));
  const target = resolve(root, file);
  if (!existsSync(target)) throw new ToolError(`作業フォルダに ${file} がありません`);
  const rel = relative(root, realpathSync(target));
  if (rel.startsWith("..") || isAbsolute(rel)) throw new ToolError("作業フォルダの外のファイルは扱えません");
  return readFileSync(join(root, rel), "utf8");
}

export function callTool(ctx: Ctx, caller: Caller, name: string, input: Record<string, unknown>): ToolResult {
  const allowed = (caller.role === "manager" ? MANAGER_TOOLS : MEMBER_TOOLS).some((t) => t.name === name);
  if (!allowed) return { text: `この道具は使えません：${name}`, isError: true };
  try {
    const res = tx(ctx.db, () => dispatch(ctx, caller, name, input ?? {}));
    addHistory(ctx, {
      kind: `tool:${name}`,
      summary: res.slice(0, 200),
      actorId: caller.employeeId,
      runId: caller.runId,
      taskId: caller.taskId,
      data: { input },
    });
    return { text: res };
  } catch (e) {
    if (e instanceof ToolError) return { text: e.message, isError: true };
    throw e;
  }
}

function dispatch(ctx: Ctx, caller: Caller, name: string, input: Record<string, unknown>): string {
  const r = one<{ id: string; project_id: string; department_id: string; phase: string }>(
    ctx.db,
    "SELECT id, project_id, department_id, phase FROM project_runs WHERE id = ?",
    caller.runId,
  );
  if (!r) throw new ToolError("プロジェクトが見つかりません");
  if (r.phase === "completed" || r.phase === "cancelled") throw new ToolError("このプロジェクトは終了しています");
  const me = employeeById(ctx.db, caller.employeeId);
  const ceo = ceoId(ctx);
  const ceoHandle = employeeById(ctx.db, ceo)?.handle ?? "ceo";
  const say = (
    kind: Parameters<typeof postMessage>[1]["kind"],
    body: string,
    extra: Partial<Parameters<typeof postMessage>[1]> = {},
  ) =>
    postMessage(ctx, { departmentId: r.department_id, runId: r.id, senderId: caller.employeeId, kind, body, ...extra });
  const plan = () => currentPlan(ctx.db, r.id);
  const approvedStep = (n: unknown) => {
    const p = plan();
    if (p?.status !== "approved") throw new ToolError("計画書がまだ承認されていません");
    const s = p.steps.find((x) => x.seq === n);
    if (!s) throw new ToolError(`ステップ${String(n)}は計画書にありません（1〜${p.steps.length}）`);
    return { plan: p, step: s };
  };
  const latestTask = (stepId: string) =>
    one<{ id: string; status: string; assignee_id: string; attempt: number; instruction: string; report: string }>(
      ctx.db,
      "SELECT * FROM tasks WHERE step_id = ? ORDER BY attempt DESC LIMIT 1",
      stepId,
    );

  switch (name) {
    case "submit_plan": {
      const change = r.phase === "running";
      if (!change && r.phase !== "planning") {
        throw new ToolError(
          r.phase === "plan_review"
            ? "計画書はCEOの確認待ちです。CEOの判断を待ってください"
            : "いまは計画書を出せません。CEOの承認を待っています",
        );
      }
      const before = change ? plan() : null;
      if (change) {
        const busy = one<{ n: number }>(
          ctx.db,
          "SELECT count(*) AS n FROM tasks WHERE run_id = ? AND status IN ('queued', 'running', 'reported')",
          r.id,
        );
        if (busy?.n) {
          throw new ToolError(
            "メンバーに依頼中の作業があります。報告を受けて review_work で確認してから、計画を変更してください",
          );
        }
      }
      const summary = text(input.summary, "summary（計画の概要）");
      const steps = Array.isArray(input.steps) ? (input.steps as Record<string, unknown>[]) : [];
      if (steps.length === 0) throw new ToolError("steps にステップを1つ以上入れてください");
      const members = employeeRows(ctx.db).filter(
        (e) => e.department_id === r.department_id && e.position === "member" && e.status === "active",
      );
      const resolved = steps.map((s, i) => {
        const handle = text(s.assignee, `ステップ${i + 1}の assignee`).replace(/^@/, "");
        const m = members.find((x) => x.handle === handle);
        if (!m) {
          throw new ToolError(
            `ステップ${i + 1}の @${handle} はこの部署のメンバーではありません（メンバー：${members.map((x) => `@${x.handle}（${x.role_name}）`).join("、")}）`,
          );
        }
        return {
          title: text(s.title, `ステップ${i + 1}の title`),
          detail: text(s.detail, `ステップ${i + 1}の detail`),
          assignee: m,
          deliverable: text(s.deliverable, `ステップ${i + 1}の deliverable`),
          check: text(s.check_method, `ステップ${i + 1}の check_method`),
          carried: carriedStep(s.carry_over, i),
        };
      });
      function carriedStep(n: unknown, i: number) {
        if (n === undefined || n === null) return undefined;
        if (!before) throw new ToolError("carry_over は、実行中に計画を変更するときだけ使えます");
        const old = before.steps.find((x) => x.seq === n);
        if (!old) throw new ToolError(`ステップ${i + 1}の carry_over：いまの計画書にステップ${String(n)}はありません`);
        if (old.status !== "done") {
          throw new ToolError(`ステップ${i + 1}の carry_over：いまの計画書のステップ${old.seq}はまだ終わっていません`);
        }
        return old;
      }
      const carriedSeqs = resolved.flatMap((s) => (s.carried ? [s.carried.seq] : []));
      if (new Set(carriedSeqs).size !== carriedSeqs.length) {
        throw new ToolError("同じステップを2回以上 carry_over で引き継いでいます");
      }
      const firstNew = resolved.findIndex((s) => !s.carried);
      if (firstNew === -1) throw new ToolError("これから行うステップがありません。新しいステップを入れてください");
      if (resolved.slice(firstNew).some((s) => s.carried)) {
        throw new ToolError("引き継ぐステップ（carry_over）は、これから行うステップより前に並べてください");
      }
      const revision =
        (one<{ n: number }>(ctx.db, "SELECT count(*) AS n FROM plans WHERE run_id = ?", r.id)?.n ?? 0) + 1;
      const planId = newId("plan");
      run(
        ctx.db,
        "INSERT INTO plans (id, run_id, revision, summary, status) VALUES (?, ?, ?, ?, 'submitted')",
        planId,
        r.id,
        revision,
        summary,
      );
      resolved.forEach((s, i) => {
        run(
          ctx.db,
          `INSERT INTO plan_steps (id, plan_id, seq, title, detail, assignee_id, deliverable, check_method, status, return_count)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          newId("step"),
          planId,
          i + 1,
          s.title,
          s.detail,
          s.assignee.id,
          s.deliverable,
          s.check,
          s.carried ? "done" : "pending",
          s.carried?.returnCount ?? 0,
        );
      });
      const title = projectRow(ctx.db, r.project_id)?.title ?? "";
      const reqId = createCeoRequest(ctx, {
        runId: r.id,
        departmentId: r.department_id,
        fromId: caller.employeeId,
        kind: "plan_review",
        title: `${change ? "計画の変更" : "計画書"}の確認：${title}${revision > 1 ? `（第${revision}版）` : ""}`,
        body: summary,
        planId,
      });
      setPhase(ctx, r.id, "plan_review");
      say(
        "ceo_request",
        `@${ceoHandle} ${change ? "計画を変更したいので、" : ""}計画書${revision > 1 ? `（第${revision}版）` : ""}を${change ? "出し直しました" : "作りました"}。確認をお願いします。\n${summary}\n${resolved
          .map((s, i) => `${i + 1}. ${s.title}（@${s.assignee.handle}）${s.carried ? "：完了済み（引き継ぎ）" : ""}`)
          .join("\n")}`,
        { requestId: reqId },
      );
      return `計画書（第${revision}版、${resolved.length}ステップ${carriedSeqs.length ? `、うち${carriedSeqs.length}ステップは完了済みとして引き継ぎ` : ""}）をCEOに提出しました。CEOの確認を待ってください。承認されるまで、いまの計画書のまま止まります。今回の作業はここで終えてください。`;
    }

    case "request_work": {
      if (r.phase !== "running") {
        throw new ToolError(
          {
            planning: "計画書がまだ承認されていません。submit_plan で計画書を出してください",
            plan_review: "計画書のCEOの確認待ちです。承認されるまで依頼できません",
            awaiting_approval: "承認段階でCEOの承認待ちです。承認されるまで次の依頼はできません",
            completion_review: "完了の承認待ちです",
          }[r.phase] ?? "いまは依頼できません",
        );
      }
      const { plan: p, step } = approvedStep(input.step);
      const instruction = text(input.instruction, "instruction（依頼文）");
      const blocking = p.steps.find((s) => s.seq < step.seq && s.status !== "done");
      if (blocking) {
        throw new ToolError(
          `ステップ${blocking.seq}「${blocking.title}」が終わっていないため、ステップ${step.seq}はまだ依頼できません${blocking.status === "awaiting_approval" ? "（CEOの承認待ち）" : ""}`,
        );
      }
      if (step.status === "done") throw new ToolError(`ステップ${step.seq}はすでに終わっています`);
      if (step.status === "awaiting_approval") throw new ToolError(`ステップ${step.seq}はCEOの承認待ちです`);
      const last = latestTask(step.id);
      if (last && ["queued", "running", "reported"].includes(last.status)) {
        throw new ToolError(
          last.status === "reported"
            ? `ステップ${step.seq}の報告が届いています。先に review_work で確認してください`
            : `ステップ${step.seq}はすでに依頼済みで、作業中です`,
        );
      }
      const assignee = step.assigneeId ? employeeById(ctx.db, step.assigneeId) : undefined;
      if (!assignee) throw new ToolError(`ステップ${step.seq}の担当が見つかりません`);
      const taskId = newId("task");
      const attempt = (last?.attempt ?? 0) + 1;
      run(
        ctx.db,
        "INSERT INTO tasks (id, run_id, step_id, assignee_id, requester_id, attempt, instruction, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        taskId,
        r.id,
        step.id,
        assignee.id,
        caller.employeeId,
        attempt,
        instruction,
        now(),
        now(),
      );
      run(ctx.db, "UPDATE plan_steps SET status = 'in_progress' WHERE id = ?", step.id);
      say("request", `@${assignee.handle} ステップ${step.seq}「${step.title}」をお願いします。\n${instruction}`, {
        taskId,
        mentions: [assignee.id],
      });
      ctx.bus.emit({ topic: "projects", projectId: r.project_id }, { topic: "org" });
      ctx.kick();
      return `ステップ${step.seq}を @${assignee.handle} に依頼しました（${attempt}回目）。報告が届いたらお知らせします。今回の作業はここで終えてください。`;
    }

    case "review_work": {
      const { step } = approvedStep(input.step);
      const decision = input.decision;
      const comment = text(input.comment, "comment（確認の結果）");
      const last = latestTask(step.id);
      if (last?.status !== "reported") throw new ToolError(`ステップ${step.seq}に確認待ちの報告はありません`);
      const assignee = employeeById(ctx.db, last.assignee_id);
      if (decision === "accept") {
        run(
          ctx.db,
          "UPDATE tasks SET status = 'accepted', review = ?, updated_at = ? WHERE id = ?",
          comment,
          now(),
          last.id,
        );
        say("review", `@${assignee?.handle} ステップ${step.seq}の成果を受理しました。${comment}`, { taskId: last.id });
        ctx.bus.emit({ topic: "projects", projectId: r.project_id }, { topic: "org" });
        return `ステップ${step.seq}の成果を受理しました。complete_step でステップを終えてください。`;
      }
      if (decision !== "return") throw new ToolError("decision は accept か return です");
      run(
        ctx.db,
        "UPDATE tasks SET status = 'returned', review = ?, updated_at = ? WHERE id = ?",
        comment,
        now(),
        last.id,
      );
      run(ctx.db, "UPDATE plan_steps SET return_count = return_count + 1 WHERE id = ?", step.id);
      const taskId = newId("task");
      run(
        ctx.db,
        "INSERT INTO tasks (id, run_id, step_id, assignee_id, requester_id, attempt, instruction, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        taskId,
        r.id,
        step.id,
        last.assignee_id,
        caller.employeeId,
        last.attempt + 1,
        `${last.instruction}\n\n【差し戻し（${last.attempt}回目の成果への指摘）】\n${comment}`,
        now(),
        now(),
      );
      say("review", `@${assignee?.handle} ステップ${step.seq}を差し戻します。${comment}`, {
        taskId,
        mentions: last.assignee_id ? [last.assignee_id] : [],
      });
      ctx.bus.emit({ topic: "projects", projectId: r.project_id }, { topic: "org" });
      ctx.kick();
      return `ステップ${step.seq}を差し戻し、@${assignee?.handle} にやり直しを依頼しました。報告が届いたらお知らせします。今回の作業はここで終えてください。`;
    }

    case "complete_step": {
      const { plan: p, step } = approvedStep(input.step);
      const summary = text(input.summary, "summary（成果の要点と根拠）");
      if (step.status === "done") throw new ToolError(`ステップ${step.seq}はすでに終わっています`);
      if (step.status === "awaiting_approval") throw new ToolError(`ステップ${step.seq}はCEOの承認待ちです`);
      const last = latestTask(step.id);
      if (last?.status !== "accepted")
        throw new ToolError(`ステップ${step.seq}の成果がまだ受理されていません。review_work で受理してください`);
      if (!step.needsApproval) {
        run(ctx.db, "UPDATE plan_steps SET status = 'done' WHERE id = ?", step.id);
        ctx.bus.emit({ topic: "projects", projectId: r.project_id }, { topic: "org" });
        const next = p.steps.find((s) => s.seq > step.seq && s.status !== "done");
        return next
          ? `ステップ${step.seq}を終えました。次はステップ${next.seq}「${next.title}」を request_work で依頼してください。`
          : `ステップ${step.seq}を終えました。すべてのステップが終わりました。report_completion で完了を報告してください。`;
      }
      run(ctx.db, "UPDATE plan_steps SET status = 'awaiting_approval' WHERE id = ?", step.id);
      const reqId = createCeoRequest(ctx, {
        runId: r.id,
        departmentId: r.department_id,
        fromId: caller.employeeId,
        kind: "stage_approval",
        title: `ステップ${step.seq}「${step.title}」の承認`,
        body: summary,
        stepId: step.id,
      });
      setPhase(ctx, r.id, "awaiting_approval");
      say(
        "ceo_request",
        `@${ceoHandle} ステップ${step.seq}「${step.title}」が終わりました。承認をお願いします。\n${summary}`,
        {
          requestId: reqId,
        },
      );
      return `ステップ${step.seq}の承認をCEOに依頼しました。承認されるまで次のステップは始められません。今回の作業はここで終えてください。`;
    }

    case "save_document": {
      const title = text(input.title, "title（資料の名前）");
      const kind = input.kind === "working" ? "working" : "deliverable";
      const body =
        typeof input.file === "string" && input.file.trim()
          ? readWorkspaceFile(ctx, r.id, input.file.trim())
          : text(input.body, "file か body");
      const doc = saveDocument(ctx, {
        departmentId: r.department_id,
        runId: r.id,
        title,
        kind,
        authorId: caller.employeeId,
        body,
      });
      if (doc.unchanged)
        return `資料室の「${title}」（第${doc.version}版）と同じ内容のため、新しい版は作りませんでした。`;
      ctx.bus.emit({ topic: "projects", projectId: r.project_id });
      return `資料室に「${title}」（第${doc.version}版）を保存しました。`;
    }

    case "message_ceo": {
      const body = text(input.body, "body（連絡の内容）");
      if (input.question === true) {
        // 止まったあとのやり直しで同じ質問を二重に出さない（T3）
        const same = one<{ id: string }>(
          ctx.db,
          "SELECT id FROM ceo_requests WHERE run_id = ? AND kind = 'question' AND status = 'open' AND body = ?",
          r.id,
          body,
        );
        if (same) return "同じ質問をすでにCEOに出しています。回答が届いたらお知らせします。";
        const reqId = createCeoRequest(ctx, {
          runId: r.id,
          departmentId: r.department_id,
          fromId: caller.employeeId,
          kind: "question",
          title: `質問：${body.slice(0, 40)}`,
          body,
        });
        say("ceo_request", `@${ceoHandle} ${body}`, { requestId: reqId });
        return "CEOに質問しました。回答が届いたらお知らせします。回答が必要な作業はここで止めてください。";
      }
      const text_ = `@${ceoHandle} ${body}`;
      const lastSaid = one<{ body: string }>(
        ctx.db,
        "SELECT body FROM messages WHERE run_id = ? AND sender_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
        r.id,
        caller.employeeId,
      );
      if (lastSaid?.body === text_) return "同じ内容をすでにCEOに連絡しています。";
      say("text", text_, { mentions: [ceo] });
      return "CEOに連絡しました。";
    }

    case "report_completion": {
      const p = plan();
      if (p?.status !== "approved") throw new ToolError("計画書がまだ承認されていません");
      const left = p.steps.filter((s) => s.status !== "done");
      if (left.length)
        throw new ToolError(`終わっていないステップがあります：${left.map((s) => `ステップ${s.seq}`).join("、")}`);
      if (r.phase !== "running") throw new ToolError("いまは完了を報告できません");
      const summary = text(input.summary, "summary（成果の要約）");
      const assessment = text(input.assessment, "assessment（達成状況と根拠）");
      const record = text(input.record, "record（プロジェクト実績書）");
      const project = projectRow(ctx.db, r.project_id);
      const doc = saveDocument(ctx, {
        departmentId: r.department_id,
        runId: r.id,
        title: `プロジェクト実績書：${project?.title ?? ""}`,
        kind: "record",
        authorId: caller.employeeId,
        body: record,
      });
      const body = `${summary}\n\n【目標・合格条件の達成状況】\n${assessment}`;
      if (project?.completion_approval === 1) {
        const reqId = createCeoRequest(ctx, {
          runId: r.id,
          departmentId: r.department_id,
          fromId: caller.employeeId,
          kind: "completion_approval",
          title: `完了の承認：${project.title}`,
          body,
        });
        setPhase(ctx, r.id, "completion_review");
        say("ceo_request", `@${ceoHandle} すべてのステップが終わりました。完了の承認をお願いします。\n${body}`, {
          requestId: reqId,
          documentId: doc.id,
        });
        return "完了の承認をCEOに依頼しました。実績書を資料室に保存しました。今回の作業はここで終えてください。";
      }
      say("report", `@${ceoHandle} プロジェクトが完了しました。\n${body}`, { documentId: doc.id, mentions: [ceo] });
      createCeoRequest(ctx, {
        runId: r.id,
        departmentId: r.department_id,
        fromId: caller.employeeId,
        kind: "report",
        title: `完了の報告：${project?.title ?? ""}`,
        body,
      });
      finishRun(ctx, r.id, "completed");
      return "完了を報告しました。プロジェクトは完了です。";
    }

    case "submit_report": {
      if (!caller.taskId) throw new ToolError("報告する作業がありません");
      const task = one<{ id: string; status: string; step_id: string }>(
        ctx.db,
        "SELECT id, status, step_id FROM tasks WHERE id = ?",
        caller.taskId,
      );
      if (task?.status !== "running") throw new ToolError("この作業はすでに報告済みか、取り消されています");
      const summary = text(input.summary, "summary（報告の内容）");
      const files = Array.isArray(input.files) ? input.files.filter((f): f is string => typeof f === "string") : [];
      for (const f of files) readWorkspaceFile(ctx, r.id, f);
      const step = one<{ seq: number; title: string }>(
        ctx.db,
        "SELECT seq, title FROM plan_steps WHERE id = ?",
        task.step_id,
      );
      const report = `${summary}${files.length ? `\n成果物：${files.join("、")}` : ""}`;
      run(
        ctx.db,
        "UPDATE tasks SET status = 'reported', report = ?, updated_at = ? WHERE id = ?",
        report,
        now(),
        task.id,
      );
      const manager = one<{ manager_id: string }>(
        ctx.db,
        "SELECT manager_id FROM departments WHERE id = ?",
        r.department_id,
      );
      const managerHandle = manager ? employeeById(ctx.db, manager.manager_id)?.handle : undefined;
      say("report", `@${managerHandle} ステップ${step?.seq}「${step?.title}」の報告です。\n${report}`, {
        taskId: task.id,
      });
      addManagerEvent(
        ctx,
        r.id,
        "task_reported",
        `@${me?.handle} からステップ${step?.seq}「${step?.title}」の報告が届きました。\n${report}\n成果物を読んで確認し、review_work で受理するか差し戻してください。`,
      );
      ctx.bus.emit({ topic: "projects", projectId: r.project_id }, { topic: "org" });
      return "部長に報告しました。作業はここで終えてください。";
    }
  }
  throw new ToolError(`不明な道具：${name}`);
}

export { employeeByHandle };

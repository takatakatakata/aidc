import { afterLabel, type Plan, type Task, waitingFor } from "@aidc/shared";
import { when } from "./labels.ts";

// フロー図の札の状態（要件 Q078、docs/proposals/parallel-development.md 4-8-2）。画面の部品（PlanFlow.tsx）から分け、単体試験で確かめる。

type Step = Plan["steps"][number];

/** 札の状態。working 作業中、queued 着手待ち、reviewing 部長が確認中、review 部長の確認待ち、ready 依頼待ち、waiting 前のステップ待ち、
 * approval CEOの承認待ち、attention 手詰まり・失敗・確認待ち、staffing 人員待ち、done 完了、stopped 中断中・中止、planned 計画（状態なし） */
export type FlowState =
  | "working"
  | "queued"
  | "reviewing"
  | "review"
  | "ready"
  | "waiting"
  | "approval"
  | "attention"
  | "staffing"
  | "done"
  | "stopped"
  | "planned";

export interface StepView {
  step: Step;
  task: Task | undefined;
  state: FlowState;
  /** 札に出す状態の言葉 */
  label: string;
  /** 状態に添えること（担当と時間、待っているステップ、理由など） */
  note: string;
}

const minutes = (iso: string, now: number) => Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000));
const elapsed = (m: number) => (m < 60 ? `${m}分` : `${Math.floor(m / 60)}時間${m % 60 ? `${m % 60}分` : ""}`);

/**
 * ステップの状態を決める。tasks がなければ計画だけ（計画書の確認）の表示。
 * stopped は中断中・中止（終わっていないステップを止まった表示にする）
 */
export function stepView(
  step: Step,
  steps: Step[],
  tasks: Task[] | undefined,
  opts: { stopped?: string; now: number },
): StepView {
  const task = tasks?.filter((t) => t.stepId === step.id).at(-1);
  const v = (state: FlowState, label: string, note = ""): StepView => ({ step, task, state, label, note });
  if (!tasks) return step.status === "done" ? v("done", "完了", "引き継ぎ") : v("planned", afterLabel(step.after));
  if (step.status === "done") return v("done", "完了", task ? when(task.updatedAt) : "");
  if (opts.stopped) return v("stopped", opts.stopped);
  if (step.status === "awaiting_approval") return v("approval", "CEOの承認待ち", "上の「CEOの対応」で確認");
  if (step.status === "pending") {
    const waits = waitingFor(step, steps);
    if (waits.length) return v("waiting", "待ち", `待ち：${waits.join("・")}`);
    if (!step.assigneeId) return v("staffing", "人員待ち", "CEOの人員の追加待ち");
    return v("ready", "依頼待ち", "部長の依頼待ち");
  }
  if (!task) return v("ready", "依頼待ち", "部長の依頼待ち");
  if (task.status === "failed") return v("attention", "失敗", task.stateReason ?? "");
  if (task.blocker && task.status !== "running") return v("attention", "手詰まり", "部長の対応待ち");
  // 部長が自分で起動して確かめると数分かかるため、待っているだけの状態と分けて示す
  if (task.reviewingSince) {
    return v("reviewing", "部長が確認中", elapsed(minutes(task.reviewingSince, opts.now)));
  }
  // 報告が届いたステップは、実行管理の状態でも「確認待ち（部長）」になる。部長の確認待ちとして示す
  if (task.status === "reported") return v("review", "部長の確認待ち", `報告 ${when(task.updatedAt)}`);
  if (task.status === "accepted") return v("review", "部長の確認待ち", "受理済み・完了の処理待ち");
  if (task.state === "確認待ち") {
    return v("attention", "確認待ち", `${task.stateOwner ? `${task.stateOwner}：` : ""}${task.stateReason ?? ""}`);
  }
  if (task.status === "running") {
    return v("working", "作業中", `${elapsed(minutes(task.updatedAt, opts.now))}・${task.attempt}回目`);
  }
  if (task.status === "queued") {
    return v(
      "queued",
      "着手待ち",
      task.stateReason || (task.attempt > 1 ? `差し戻し・${task.attempt}回目` : "順番待ち"),
    );
  }
  return v("ready", "依頼待ち", "部長の依頼待ち");
}

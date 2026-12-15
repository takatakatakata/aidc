// 計画書のステップの進み具合を、部長に伝える言葉にする（要件 Q024・Q115）。
// ステップを終えたとき、承認段階が承認されたときなどに、「次は何を依頼できるか」を同じ言い方で返す。

import type { DatabaseSync } from "node:sqlite";
import { type Plan, startableSteps, stepList } from "@aidc/shared";
import { employeeById } from "./queries.ts";

type Step = Plan["steps"][number];

function who(db: DatabaseSync, s: Step) {
  return s.assigneeId ? `@${employeeById(db, s.assigneeId)?.handle ?? "?"}` : "人員待ち";
}

/** いま依頼できるステップ（担当が決まっているもの）と、人員待ちで依頼できないもの */
export function readySteps(plan: Plan) {
  const ready = startableSteps(plan.steps);
  return { ready: ready.filter((s) => s.assigneeId), staffing: ready.filter((s) => !s.assigneeId) };
}

/** ステップの一覧を「ステップ3「画面」（@ren）、ステップ4「保存」（@aoi）」にする */
export function describeSteps(db: DatabaseSync, steps: Step[]) {
  return steps.map((s) => `ステップ${s.seq}「${s.title}」（${who(db, s)}）`).join("、");
}

/** 次にすること。すべて終わっていれば完了の報告、依頼できるステップがあれば依頼、なければ報告を待つ */
export function nextStepsAdvice(db: DatabaseSync, plan: Plan): string {
  if (plan.steps.every((s) => s.status === "done")) {
    return "すべてのステップが終わりました。report_completion で完了を報告してください。";
  }
  const { ready, staffing } = readySteps(plan);
  const staff = staffing.length ? `${stepList(staffing.map((s) => s.seq))}は人員待ちのため、まだ依頼できません。` : "";
  if (ready.length) {
    return `いま依頼できるステップ：${describeSteps(db, ready)}。request_work で依頼してください${ready.length > 1 ? "（1回の作業で続けて依頼できます）" : ""}。${staff}`;
  }
  const working = plan.steps.filter((s) => s.status === "in_progress");
  const approval = plan.steps.filter((s) => s.status === "awaiting_approval");
  return [
    "いま依頼できるステップはありません。",
    working.length ? `作業中のステップ（${stepList(working.map((s) => s.seq))}）の報告を待ってください。` : "",
    approval.length ? `${stepList(approval.map((s) => s.seq))}はCEOの承認待ちです。` : "",
    staff,
  ].join("");
}

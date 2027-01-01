import type { Plan, Task } from "@aidc/shared";
import { describe, expect, it } from "vitest";
import { stepView } from "../src/plan-flow-state.ts";

type Step = Plan["steps"][number];

const step = (seq: number, after: number[], status: Step["status"], assigneeId: string | null = "e1"): Step => ({
  id: `s${seq}`,
  seq,
  title: `ステップ${seq}`,
  detail: "",
  assigneeId,
  deliverable: "",
  checkMethod: "",
  needsApproval: false,
  approvalHint: false,
  status,
  returnCount: 0,
  after,
  area: "",
  branch: "",
  workdir: "",
  deniedWrites: [],
  needs: null,
});
const task = (stepId: string, over: Partial<Task>): Task => ({
  id: `t-${stepId}`,
  stepId,
  assigneeId: "e1",
  attempt: 1,
  instruction: "",
  status: "running",
  state: "実行中",
  tries: 0,
  waitReason: "",
  blocker: "",
  grants: [],
  report: "",
  review: "",
  createdAt: "2026-12-15T00:00:00.000Z",
  updatedAt: "2026-12-15T00:00:00.000Z",
  ...over,
});
const now = new Date("2026-12-15T00:12:00.000Z").getTime();

describe("フロー図の札の状態（Q078）", () => {
  const steps = [
    step(1, [], "done"),
    step(2, [1], "in_progress"),
    step(3, [1], "in_progress"),
    step(4, [1], "pending"),
    step(5, [2, 3], "pending"),
    step(6, [1], "pending", null),
    step(7, [1], "awaiting_approval"),
    step(8, [1], "in_progress"),
    step(9, [1], "in_progress"),
    step(10, [1], "in_progress"),
  ];
  const tasks = [
    task("s1", { status: "accepted" }),
    task("s2", { status: "running" }),
    task("s3", { status: "reported", state: "確認待ち", stateOwner: "部長", stateReason: "報告の確認" }),
    task("s8", { status: "queued", state: "確認待ち", stateOwner: "CEO", stateReason: "ログインが必要" }),
    task("s9", { status: "queued", state: "待機", attempt: 2 }),
    task("s10", { status: "reported", state: "確認待ち", stateOwner: "部長", blocker: "資料が足りない" }),
  ];
  const view = (n: number, stopped?: string) => stepView(steps[n - 1] as Step, steps, tasks, { now, stopped });

  it("作業中・部長の確認待ち・依頼待ち・待ち・人員待ち・承認待ち・注意・着手待ち・完了を分ける", () => {
    expect(view(1)).toMatchObject({ state: "done", label: "完了" });
    expect(view(2)).toMatchObject({ state: "working", label: "作業中", note: "12分・1回目" });
    expect(view(3)).toMatchObject({ state: "review", label: "部長の確認待ち" });
    expect(view(4)).toMatchObject({ state: "ready", label: "依頼待ち" });
    expect(view(5)).toMatchObject({ state: "waiting", note: "待ち：2・3" });
    expect(view(6)).toMatchObject({ state: "staffing", label: "人員待ち" });
    expect(view(7)).toMatchObject({ state: "approval", label: "CEOの承認待ち" });
    expect(view(8)).toMatchObject({ state: "attention", label: "確認待ち", note: "CEO：ログインが必要" });
    expect(view(9)).toMatchObject({ state: "queued", label: "着手待ち", note: "差し戻し・2回目" });
    expect(view(10)).toMatchObject({ state: "attention", label: "手詰まり" });
  });

  it("部長が確かめている最中のステップは、確認待ちと分けて、確かめ始めてからの時間を示す", () => {
    const at = { reviewingSince: "2026-12-15T00:09:00.000Z" };
    const of = (t: Task) => stepView(steps[2] as Step, steps, [t], { now });
    const shown = { state: "reviewing", label: "部長が確認中", note: "3分" };
    expect(of(task("s3", { status: "reported", state: "確認待ち", ...at }))).toMatchObject(shown);
    // 受理してから、ステップを終えるまで
    expect(of(task("s3", { status: "accepted", state: "完了", ...at }))).toMatchObject(shown);
    expect(of(task("s3", { status: "accepted", state: "完了" }))).toMatchObject({ state: "review" });
  });

  it("中断中は終わっていないステップを止まった表示にし、完了はそのまま", () => {
    expect(view(2, "中断中")).toMatchObject({ state: "stopped", label: "中断中" });
    expect(view(1, "中断中")).toMatchObject({ state: "done" });
  });

  it("計画だけ（計画書の確認）では状態を出さず、引き継いだステップは完了", () => {
    const plan = stepView(steps[3] as Step, steps, undefined, { now });
    expect(plan).toMatchObject({ state: "planned", label: "ステップ1のあと" });
    expect(stepView(steps[0] as Step, steps, undefined, { now })).toMatchObject({ state: "done", note: "引き継ぎ" });
  });
});

import { describe, expect, it } from "vitest";
import { initialApprovals } from "../src/plan-approval.ts";

const step = (id: string, title: string, o: { status?: string; needs?: boolean; hint?: boolean } = {}) => ({
  id,
  title,
  status: o.status ?? "pending",
  needsApproval: o.needs ?? false,
  approvalHint: o.hint ?? false,
});

describe("計画書の確認で、はじめから付ける承認の印（要件 Q060、v0.128）", () => {
  it("部長が勧めたステップに付ける。設定がオフなら付けない", () => {
    const steps = [step("a", "開発"), step("b", "CEO 承認", { hint: true })];
    expect([...initialApprovals(steps, undefined, true)]).toEqual([["b", "hint"]]);
    expect(initialApprovals(steps, undefined, false).size).toBe(0);
  });

  it("計画の変更では、前の版でCEOが選んだまだ終わっていないステップを、番号が変わっても題で引き継ぐ", () => {
    const before = [
      step("o1", "第4回 CEO 承認", { status: "done", needs: true }),
      step("o2", "第5回 CEO が遊ぶ", { needs: true }),
      step("o3", "第5回 CEO 承認（最後の版）", { needs: true }),
      step("o4", "第5回 試験"),
    ];
    const after = [
      step("n1", "第4回 CEO 承認", { status: "done" }),
      step("n2", "第5回 操作の直し"),
      step("n3", "第5回 CEO が遊ぶ"),
      step("n4", "第5回 CEO 承認（最後の版）", { hint: true }),
      step("n5", "第5回 試験"),
    ];
    // 設定によらず、前のバージョンタグは引き継ぐ。前の版と部長の推奨が重なれば「前の版から」とする
    expect([...initialApprovals(after, before, false)]).toEqual([
      ["n3", "previous"],
      ["n4", "previous"],
    ]);
    expect(initialApprovals(after, before, true).get("n4")).toBe("previous");
  });

  it("終わったステップ（引き継ぎ）には付けない", () => {
    const before = [step("o1", "調査", { needs: true })];
    const after = [step("n1", "調査", { status: "done", hint: true })];
    expect(initialApprovals(after, before, true).size).toBe(0);
  });
});

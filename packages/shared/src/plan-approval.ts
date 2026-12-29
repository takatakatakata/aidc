// 計画書の確認で、「CEOの承認」の印をはじめから付けるステップ（要件 Q060、v0.128。M24）

/** 印の出どころ。previous：前に承認した版でCEOが選んだ／hint：部長が勧めた */
export type ApprovalOrigin = "previous" | "hint";

type Step = { id: string; title: string; status: string; needsApproval: boolean; approvalHint: boolean };

/**
 * はじめから印を付けるステップと、その出どころを返す。終わったステップ（引き継ぎ）には付けない。
 * - 前の版：前に承認した版でCEOが選び、まだ終わっていないステップと同じ題のステップ。
 *   計画の変更ではステップの番号が振り直されるため、番号ではなく題で見分ける。設定によらず付ける
 * - 部長の推奨：設定（run.approvalHint）がオンのときだけ付ける
 */
export function initialApprovals(
  steps: readonly Step[],
  previous: readonly Step[] | undefined,
  useHints: boolean,
): Map<string, ApprovalOrigin> {
  const chosen = new Set(
    (previous ?? []).filter((s) => s.needsApproval && s.status !== "done").map((s) => s.title.trim()),
  );
  const out = new Map<string, ApprovalOrigin>();
  for (const s of steps) {
    if (s.status === "done") continue;
    if (chosen.has(s.title.trim())) out.set(s.id, "previous");
    else if (useHints && s.approvalHint) out.set(s.id, "hint");
  }
  return out;
}

export const APPROVAL_ORIGIN: Record<ApprovalOrigin, string> = {
  previous: "前の版から",
  hint: "部長の推奨",
};

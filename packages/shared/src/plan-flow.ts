// 計画書のステップの依存関係（要件 Q045・Q115）。実行サービス（道具の確かめ、部長への状況）と
// 画面（フロー図の並べ方）で同じ決まりを使うため、ここに置く。
//
// - after は「先に終える必要があるステップの番号」の一覧。自分より小さい番号だけを書ける（番号の順がそのまま
//   実行できる順になり、循環が起きない）。
// - 省いたステップは「1つ前のステップのあと」。空の一覧は「最初から始められる」。

export interface FlowStep {
  seq: number;
  after: number[];
}

/**
 * 計画書の after の入力を確かめ、番号の一覧（小さい順）にする。省いたときは1つ前のステップのあと。
 * 誤りがあれば、部長に返す文を投げる代わりに { error } を返す。
 */
export function parseAfter(value: unknown, seq: number): { after: number[] } | { error: string } {
  if (value === undefined || value === null) return { after: seq > 1 ? [seq - 1] : [] };
  if (!Array.isArray(value)) {
    return {
      error: `ステップ${seq}の after は、先に終えるステップの番号の一覧で書いてください（例：[2, 3]。最初から始められるなら []）`,
    };
  }
  const seen = new Set<number>();
  for (const n of value) {
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1) {
      return { error: `ステップ${seq}の after に、ステップの番号ではない値（${JSON.stringify(n)}）があります` };
    }
    if (n >= seq) {
      return {
        error: `ステップ${seq}の after に、自分以降のステップ${n}があります。after には自分より前（番号の小さい）のステップだけを書き、先に終えるステップを前に並べてください`,
      };
    }
    if (seen.has(n)) return { error: `ステップ${seq}の after で、ステップ${n}が重なっています` };
    seen.add(n);
  }
  return { after: [...seen].sort((a, b) => a - b) };
}

/**
 * フロー図の列（0から）。after のステップのうち、いちばん右の列の次に置く。
 * after のないステップは最初の列。同じ列のステップは同時に進められる。
 */
export function stepColumns(steps: FlowStep[]): Map<number, number> {
  const cols = new Map<number, number>();
  for (const s of [...steps].sort((a, b) => a.seq - b.seq)) {
    let col = 0;
    for (const a of s.after) {
      const c = cols.get(a);
      if (c !== undefined) col = Math.max(col, c + 1);
    }
    cols.set(s.seq, col);
  }
  return cols;
}

/** まだ終わっていない、先に終える必要があるステップの番号 */
export function waitingFor(step: FlowStep, steps: { seq: number; status: string }[]): number[] {
  return step.after.filter((n) => steps.find((s) => s.seq === n)?.status !== "done");
}

/** いま依頼を始められるステップ（未着手で、after のステップがすべて終わっている） */
export function startableSteps<T extends FlowStep & { status: string }>(steps: T[]): T[] {
  return steps.filter((s) => s.status === "pending" && waitingFor(s, steps).length === 0);
}

/** 「ステップ2・3のあと」「最初から」 */
export function afterLabel(after: number[]): string {
  return after.length ? `ステップ${after.join("・")}のあと` : "最初から";
}

/** 番号の一覧を「ステップ3・4」にする */
export function stepList(seqs: number[]): string {
  return `ステップ${seqs.join("・")}`;
}

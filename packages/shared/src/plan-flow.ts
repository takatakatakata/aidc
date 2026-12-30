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
      error: `ステップ${seq}の after は、先に完了するステップの番号の一覧で書いてください（例：[2, 3]。最初から始められるなら []）`,
    };
  }
  const seen = new Set<number>();
  for (const n of value) {
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1) {
      return { error: `ステップ${seq}の after に、ステップの番号ではない値（${JSON.stringify(n)}）があります` };
    }
    if (n >= seq) {
      return {
        error: `ステップ${seq}の after に、自分以降のステップ${n}があります。after には自分より前（番号の小さい）のステップだけを書き、先に完了するステップを前に並べてください`,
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

// 書いてよい場所（要件 Q045・Q115、開発計画 M13 段階C）。
// - area は作業フォルダの中のファイルかフォルダを「、」「,」か改行で区切って並べたもの（例：「src/ui/、index.html」）。
//   フォルダもファイルも、その場所とその下を指す。空なら作業フォルダ全体。
// - 同時に進みうるステップ（どちらも他方を先に終えるステップとしてたどれない）どうしは、場所を書き、重ならないようにする。

/** 書いてよい場所を読み、作業フォルダからの相対の一覧にする（フォルダは末尾に / を付けたまま）。外を指すものは誤り */
export function parseArea(value: string, seq: number): { paths: string[] } | { error: string } {
  const paths: string[] = [];
  for (const raw of value.split(/[、,，\n]/)) {
    let p = raw
      .trim()
      .replace(/\\/g, "/")
      .replace(/^(\.\/)+/, "");
    if (!p) continue;
    if (/^([/~]|[A-Za-z]:)/.test(p) || p.split("/").includes("..")) {
      return {
        error: `ステップ${seq}の area「${raw.trim()}」は作業フォルダの外を指しています。作業フォルダの中の相対の場所（例：src/ui/）で書いてください`,
      };
    }
    p = p.replace(/\/{2,}/g, "/");
    if (p === "." || p === "/") {
      return {
        error: `ステップ${seq}の area に作業フォルダ全体（${raw.trim()}）は書けません。省くと作業フォルダ全体になります`,
      };
    }
    if (!paths.includes(p)) paths.push(p);
  }
  return { paths };
}

/** 2つの場所が重なるか（同じ場所か、一方が他方の下にある） */
function within(child: string, parent: string) {
  const c = child.replace(/\/$/, "");
  const p = parent.replace(/\/$/, "");
  return c === p || c.startsWith(`${p}/`);
}

/** 2つの場所の一覧で、重なる組（なければ undefined） */
export function areaOverlap(a: string[], b: string[]): [string, string] | undefined {
  for (const x of a) for (const y of b) if (within(x, y) || within(y, x)) return [x, y];
  return undefined;
}

/** 各ステップの「先に終える必要がある」ステップをたどった全体 */
function ancestors(steps: FlowStep[]): Map<number, Set<number>> {
  const all = new Map<number, Set<number>>();
  for (const s of [...steps].sort((a, b) => a.seq - b.seq)) {
    const set = new Set<number>();
    for (const a of s.after) {
      set.add(a);
      for (const x of all.get(a) ?? []) set.add(x);
    }
    all.set(s.seq, set);
  }
  return all;
}

/** 同時に進みうるステップの組（番号の小さい順） */
export function concurrentPairs(steps: FlowStep[]): [number, number][] {
  const anc = ancestors(steps);
  const seqs = steps.map((s) => s.seq).sort((a, b) => a - b);
  const pairs: [number, number][] = [];
  for (const [i, a] of seqs.entries()) {
    for (const b of seqs.slice(i + 1)) {
      if (!anc.get(b)?.has(a) && !anc.get(a)?.has(b)) pairs.push([a, b]);
    }
  }
  return pairs;
}

/**
 * 計画書の書いてよい場所を確かめる。同時に進みうるステップに場所がない、または重なっていれば、部長に返す文。
 * 終わっている（引き継いだ）ステップは、もう書かないため確かめない
 */
export function areaProblem(steps: (FlowStep & { area: string[]; done?: boolean })[]): string | undefined {
  const live = steps.filter((s) => !s.done);
  const bySeq = new Map(live.map((s) => [s.seq, s]));
  for (const [a, b] of concurrentPairs(steps)) {
    const x = bySeq.get(a);
    const y = bySeq.get(b);
    if (!x || !y) continue;
    const missing = [x, y].filter((s) => s.area.length === 0).map((s) => s.seq);
    if (missing.length) {
      return `ステップ${a}とステップ${b}は同時に進みうるため、${stepList(missing)}にも書いてよい場所（area）を書き、互いに重ならないようにしてください（同時に進めないなら、after で順を決めてください）`;
    }
    const o = areaOverlap(x.area, y.area);
    if (o) {
      return `ステップ${a}とステップ${b}は同時に進みうるのに、書いてよい場所が重なっています（${o[0]} と ${o[1]}）。場所を分けるか、after で一方を他方のあとにしてください`;
    }
  }
  return undefined;
}

/** 同時に進んでいるほかのステップのうち、場所が分かっているもの（メンバーへの依頼に示す） */
export function concurrentWith(seq: number, steps: FlowStep[]): number[] {
  return concurrentPairs(steps).flatMap(([a, b]) => (a === seq ? [b] : b === seq ? [a] : []));
}

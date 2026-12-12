// 長い文章の変更前と変更後を行ごとに比べる（相談役の編集の案の確認に使う）

export type DiffLine = { kind: "same" | "del" | "add"; text: string };

/** 行ごとの違い。同じ行は残し、消えた行と足された行を示す（最長共通部分列） */
export function lineDiff(before: string, after: string): DiffLine[] {
  // 末尾の改行だけの違いは示さない（保存するときに除く）
  const a = before.replace(/\n+$/, "").split("\n");
  const b = after.replace(/\n+$/, "").split("\n");
  // 前後の同じ行は先に除き、表の大きさを抑える
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const x = a.slice(head, a.length - tail);
  const y = b.slice(head, b.length - tail);
  const n = x.length;
  const m = y.length;
  // len[i * (m + 1) + j]：x の i 行目以降と y の j 行目以降で共通する行の数
  const len = new Array<number>((n + 1) * (m + 1)).fill(0);
  const at = (i: number, j: number) => len[i * (m + 1) + j] ?? 0;
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      len[i * (m + 1) + j] = x[i] === y[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  const mid: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && x[i] === y[j]) {
      mid.push({ kind: "same", text: x[i] ?? "" });
      i++;
      j++;
    } else if (i < n && (j >= m || at(i + 1, j) >= at(i, j + 1))) {
      // 消えた行を先に示す
      mid.push({ kind: "del", text: x[i] ?? "" });
      i++;
    } else {
      mid.push({ kind: "add", text: y[j] ?? "" });
      j++;
    }
  }
  return [
    ...a.slice(0, head).map((text): DiffLine => ({ kind: "same", text })),
    ...mid,
    ...a.slice(a.length - tail).map((text): DiffLine => ({ kind: "same", text })),
  ];
}

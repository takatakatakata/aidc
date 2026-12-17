// 吹き出しの置き場所を決める（要件「Messageと直接話す動き」）。描画に依らない部分。
// しっぽがいつも話している社員の頭を指すように、左右は吹き出しの幅の中だけ、上は少しだけずらす。

/** 画面の長方形（x は中央、y は下端） */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 本来の置き場所からのずれ（lift は上げた高さ） */
export interface Shift {
  dx: number;
  lift: number;
}

/** 置きたい吹き出し。x は話している社員の頭の中央、y は本来の下端 */
export interface BubbleBox extends Box {
  /** 直前の置き場所（あれば、なるべく動かさない） */
  prev?: Shift | null;
}

export interface BubblePlace extends Shift {
  /** 吹き出しの中央と下端 */
  x: number;
  y: number;
  /** しっぽの位置（吹き出しの左端から） */
  tail: number;
}

/** 上げてよい高さの上限。これを超えるくらいなら、吹き出しどうしが少し重なるほうを選ぶ */
export const MAX_LIFT = 72;
/** しっぽを吹き出しの角の丸みにかけないための、端からの距離 */
const TAIL_EDGE = 14;
const STEP_X = 8;
const STEP_Y = 6;
/** 吹き出しどうしの間（しっぽと影の分） */
const GAP = 6;

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** 重なっている面積 */
export function overlap(a: Box, b: Box, gap = 0): number {
  const w = Math.min(a.x + a.w / 2, b.x + b.w / 2) - Math.max(a.x - a.w / 2, b.x - b.w / 2) + gap;
  const h = Math.min(a.y, b.y) - Math.max(a.y - a.h, b.y - b.h) + gap;
  return w > 0 && h > 0 ? w * h : 0;
}

/**
 * 吹き出しを置く。list は先に出たものから順に渡す（先に出た吹き出しは、あとから出た吹き出しに押されて動かない）。
 * avoid はなるべく隠したくないもの（ほかの社員の顔と名前の札）で、weight は隠したくない度合い。
 * width はオフィスの幅で、端からはみ出さないようにする。
 */
export function placeBubbles(
  list: BubbleBox[],
  width: number,
  avoid: (index: number) => (Box & { weight: number })[] = () => [],
): BubblePlace[] {
  const placed: BubblePlace[] = [];
  const boxes: Box[] = [];
  list.forEach((q, index) => {
    const half = q.w / 2;
    const reach = Math.max(0, Math.floor((half - TAIL_EDGE) / STEP_X));
    const things = avoid(index);
    let best: BubblePlace | null = null;
    let bestCost = Number.POSITIVE_INFINITY;
    for (let lift = 0; lift <= MAX_LIFT; lift += STEP_Y)
      for (let k = -reach; k <= reach; k++) {
        const dx = k * STEP_X;
        const moved = q.prev && (q.prev.dx !== dx || q.prev.lift !== lift) ? 60 : 0;
        let cost = Math.abs(dx) * 0.4 + lift * 3 + moved;
        if (cost >= bestCost) continue;
        const x = width > q.w + 8 ? clamp(q.x + dx, half + 4, width - half - 4) : width / 2;
        const box = { x, y: Math.max(q.h + 4, q.y - lift), w: q.w, h: q.h };
        for (const b of boxes) {
          const o = overlap(box, b, GAP);
          if (o) cost += 400 + o;
        }
        for (const t of things) cost += overlap(box, t) * t.weight;
        if (cost >= bestCost) continue;
        bestCost = cost;
        const edge = Math.min(TAIL_EDGE, half);
        best = { x, y: box.y, dx, lift, tail: clamp(q.x - (x - half), edge, q.w - edge) };
      }
    const p = best ?? { x: q.x, y: q.y, dx: 0, lift: 0, tail: half };
    placed.push(p);
    boxes.push({ x: p.x, y: p.y, w: q.w, h: q.h });
  });
  return placed;
}

// 指で社員を選ぶ（要件「タブレットからの操作」のオフィスの操作）。
// 全体の表示では社員の絵が44ptより小さくなるため、押した位置から44pt四方の範囲にいる最も近い社員を選ぶ。

/** 押せる範囲（画面の座標。社員の絵を囲む長方形） */
export interface PickTarget {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 指で押すときに選べる範囲の一辺（pt） */
export const TOUCH_BOX = 44;

/** 点から長方形までの距離（中にあれば 0） */
export function distToRect(px: number, py: number, r: Omit<PickTarget, "id">): number {
  const dx = Math.max(r.x - px, 0, px - (r.x + r.w));
  const dy = Math.max(r.y - py, 0, py - (r.y + r.h));
  return Math.hypot(dx, dy);
}

/**
 * 押した位置 (px, py) を中心にした一辺 box の正方形に重なる社員のうち、最も近い社員を返す。
 * 押した位置が絵の中なら距離は 0 で、絵の中に入る社員が複数あるときは絵の中心に近い社員を選ぶ。
 * 範囲に誰もいなければ undefined
 */
export function pickNearest(targets: PickTarget[], px: number, py: number, box = TOUCH_BOX): string | undefined {
  const half = box / 2;
  let best: { id: string; d: number; c: number } | undefined;
  for (const t of targets) {
    if (t.x > px + half || t.x + t.w < px - half || t.y > py + half || t.y + t.h < py - half) continue;
    const d = distToRect(px, py, t);
    const c = Math.hypot(t.x + t.w / 2 - px, t.y + t.h / 2 - py);
    if (!best || d < best.d || (d === best.d && c < best.c)) best = { id: t.id, d, c };
  }
  return best?.id;
}

/** 2本指の拡大・縮小：つまみ始めの位置と拡大率から、いまの拡大率と表示位置を求める（指の中点にある場所を指の下に保つ） */
export function pinchView(
  start: { s: number; panX: number; panY: number; mid: [number, number]; dist: number },
  mid: [number, number],
  dist: number,
  limits: [number, number],
): { s: number; panX: number; panY: number } {
  const s = Math.max(limits[0], Math.min(limits[1], start.s * (dist / Math.max(1, start.dist))));
  const wx = (start.mid[0] - start.panX) / start.s;
  const wy = (start.mid[1] - start.panY) / start.s;
  return { s, panX: mid[0] - wx * s, panY: mid[1] - wy * s };
}

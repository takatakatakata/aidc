// オフィスの配置（斜め見下ろしのドット絵）。描画に依らない座標・席・家具の置き場所・歩ける場所を決める。
// 画面のモック（aidc-ui-mock.html）のオフィスを移し、部署の数に合わせて奥の列を右に伸ばせるようにした（要件定義書 v0.62）。
// 部署の部屋の幅は、メンバーの人数に合う席の列の数で決まる（要件定義書 v0.92「部署の人数と席の配置」）。
// 床は1マス＝横20ドット。高さ（z）はキャラクター（24×40ドット）に合わせた単位で書き、K倍して描く。
// 奥の列に部署の部屋、廊下をはさんで手前の列にCEO室・人事の窓口・資料室を置く。

import { MIN_ROOMS, seatPosition } from "@aidc/shared";

export const K = 1.25;
export const TW = 20;
export const TH = 10;
/** 壁の高さ */
export const WH0 = 84;
export const WH = WH0 * K;
/** 低い仕切りの高さ */
export const LW0 = 20;
/** 部署の部屋の幅（メンバーの席が3列のとき）。列が1つ増えるごとに COL_W ずつ広げる */
export const RW = 10.5;
/** メンバーの席の列の間隔 */
export const COL_W = 3;
/** 部署の部屋と廊下の境目・廊下と手前の部屋の境目 */
export const BY = 13.5;
export const HY = 15.5;
/** 奥行き */
export const NY = 21.5;
/** CEO室・人事の窓口の右端（ここから右が資料室） */
const CEO_W = 12;
const HR_X1 = 19;

export type Pt = [number, number];

export interface DeskOpt {
  papers?: boolean;
  mug?: string;
  books?: boolean;
}

/** 席（机と椅子）。seat は座る位置 */
export interface Slot {
  x: number;
  y: number;
  /** 部署の部屋の番号。CEO室は -1 */
  room: number;
  boss: boolean;
  seat: Pt;
  opt: DeskOpt;
}

/** 席の番号（要件 Q133）の席。desks は行ごとに左から並ぶ。いまの列の数に収まらなければ null */
export function deskAt(room: Pick<RoomInfo, "desks" | "cols">, seat: number): Slot | null {
  const { row, col } = seatPosition(seat);
  return col < room.cols ? (room.desks[row * room.cols + col] ?? null) : null;
}

/** 部屋で立ち寄る場所 */
export interface Spots {
  coffee: Pt;
  books: Pt;
  window: Pt;
  /** 二人で本棚・窓に行くときの、もう一人の立ち位置 */
  books2: Pt;
  window2: Pt;
  /** ホワイトボードの前（メンバー・部長の位置） */
  wbM: Pt;
  wbB: Pt;
}

/** 家具。k は重ねる順の基準（奥から手前へ小さい順に描く） */
export type Prop =
  | { kind: "desk"; k: number; slot: Slot }
  | { kind: "shelf"; k: number; x0: number; y0: number; w: number; seed: number; area?: "library" }
  | { kind: "coffee"; k: number; x0: number; y0: number }
  | { kind: "plant"; k: number; x: number; y: number; big: boolean }
  | { kind: "partX"; k: number; x0: number; y: number; w: number }
  | { kind: "partY"; k: number; x: number; y0: number; d: number }
  | { kind: "hrCounter"; k: number; area: "hr" }
  | { kind: "libDesk"; k: number; area: "library" }
  | { kind: "cabinet"; k: number; x0: number; area: "library" };

export interface RoomInfo {
  /** 部署の id。空き部屋は null */
  deptId: string | null;
  index: number;
  x0: number;
  /** 部屋の幅と、メンバーの席の列の数 */
  w: number;
  cols: number;
  spots: Spots;
  boss: Slot;
  desks: Slot[];
}

/** オフィス上の物（人事の窓口・資料室）を押せる範囲。手前の列の部屋の床と、奥の壁に沿った家具の高さ */
export interface Area {
  kind: "hr" | "library";
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** 奥の壁に沿った家具のいちばん高いところ（z。キャラクターに合わせた単位） */
  h: number;
}

export interface Plaque {
  /** 部署の部屋は部署の id、手前の部屋は種類 */
  key: string;
  deptId: string | null;
  label: string;
  at: [number, number, number];
}

export interface Layout {
  rooms: number;
  NX: number;
  OX: number;
  OY: number;
  W: number;
  H: number;
  deptRooms: RoomInfo[];
  ceoSlot: Slot;
  advSlot: Slot;
  slots: Slot[];
  props: Prop[];
  plaques: Plaque[];
  /** 人事の窓口・資料室を押せる範囲 */
  areas: Area[];
  /** 廊下の出入口（左の壁） */
  door: Pt;
  /** 人事の窓口で待つ位置 */
  hrSpots: Pt[];
  /** 歩けない場所（0.5マス単位、[j][i]） */
  blocked: boolean[][];
  GW: number;
  GH: number;
}

export const frac = (v: number) => v - Math.floor(v);
export const hash = (a: number, b: number) => frac(Math.sin(a * 127.1 + b * 311.7) * 43758.5453);

/** 床の座標から画面の座標へ */
export function isoOf(L: Pick<Layout, "OX" | "OY">, x: number, y: number, z = 0): Pt {
  return [L.OX + (x - y) * TW, L.OY + (x + y) * TH - z * K];
}

const MUGS = ["#f4f1ea", "#8fb0d8", "#e0b863", "#c0717a", "#7da77a"];

/** 部屋の幅（席の列の数から） */
export const roomWidth = (cols: number) => RW + COL_W * (Math.max(3, cols) - 3);

/** 床の x の位置にある部署の部屋（奥の列の外なら最後の部屋） */
export function roomAt(L: Pick<Layout, "deptRooms">, x: number): RoomInfo {
  const rooms = L.deptRooms;
  return rooms.find((r) => x < r.x0 + r.w) ?? (rooms[rooms.length - 1] as RoomInfo);
}

/**
 * 奥の列の部屋（左から。null は空き部屋。3つに満たなければ空き部屋を足す）から配置を作る。cols はメンバーの席の列の数（省くと3列。
 * seatColumns でメンバーの人数から決める）
 */
export function buildLayout(depts: ({ id: string; name: string; cols?: number } | null)[]): Layout {
  const rooms = Math.max(MIN_ROOMS, depts.length);
  const widths = Array.from({ length: rooms }, (_, r) => roomWidth(depts[r]?.cols ?? 3));
  const lefts = widths.map((_, r) => widths.slice(0, r).reduce((a, b) => a + b, 0));
  const NX = widths.reduce((a, b) => a + b, 0);
  const OX = NY * TW + 8;
  const OY = Math.ceil(WH) + 12;
  const W = Math.ceil(OX + NX * TW) + 8;
  const H = Math.ceil(OY + (NX + NY) * TH) + 8;
  const GW = Math.ceil(NX * 2);
  const GH = Math.ceil(NY * 2);
  const blocked = Array.from({ length: GH }, (_, j) => Array.from({ length: GW }, (_, i) => i === 0 || j === 0));
  const blockRect = (x0: number, y0: number, w: number, d: number) => {
    for (let j = 0; j < GH; j++)
      for (let i = 0; i < GW; i++) {
        const a = i / 2;
        const b = j / 2;
        const row = blocked[j];
        if (row && a < x0 + w + 0.05 && a + 0.5 > x0 - 0.05 && b < y0 + d + 0.05 && b + 0.5 > y0 - 0.05) row[i] = true;
      }
  };
  const props: Prop[] = [];
  const mkSlot = (x: number, y: number, room: number, boss = false): Slot => {
    const n = Math.floor(hash(x * 3.1, y * 1.7) * 100);
    const opt: DeskOpt = boss
      ? { papers: true, mug: "#8fb0d8" }
      : n % 3 === 0
        ? { papers: true }
        : n % 3 === 1
          ? { mug: MUGS[n % MUGS.length] }
          : { books: true };
    const slot: Slot = { x, y, room, boss, seat: [x + 0.55, y - 0.6], opt };
    blockRect(x, y, 2.4, 1);
    props.push({ kind: "desk", k: x + 1.2 + y + 0.5, slot });
    return slot;
  };
  const addPlant = (x: number, y: number, big: boolean) => {
    props.push({ kind: "plant", k: x + y + 0.5, x, y, big });
    blockRect(x, y, 0.5, 0.5);
  };
  // 低い仕切り（0.5マスずつに分けて、人と正しく重なるようにする）
  const wallAlongX = (a: number, b: number, y: number) => {
    for (let s = a; s < b - 1e-6; s += 0.5) {
      const w = Math.min(0.5, b - s);
      props.push({ kind: "partX", k: s + w / 2 + y - 0.075, x0: s, y, w });
    }
    blockRect(a, y - 0.15, b - a, 0.15);
  };
  const wallAlongY = (a: number, b: number, x: number) => {
    for (let s = a; s < b - 1e-6; s += 0.5) {
      const d = Math.min(0.5, b - s);
      props.push({ kind: "partY", k: x - 0.075 + s + d / 2, x, y0: s, d });
    }
    blockRect(x - 0.15, a, 0.15, b - a);
  };

  // 部署の部屋：部長の席1つと、メンバーの席（3行。列の数は人数で変わり、広い部屋は右に伸びる）
  const deptRooms: RoomInfo[] = [];
  for (let r = 0; r < rooms; r++) {
    const x0 = lefts[r] as number;
    const w = widths[r] as number;
    const cols = Math.round((w - RW) / COL_W) + 3;
    /** 右に寄せる家具（ホワイトボード）のずれ */
    const shift = w - RW;
    const boss = mkSlot(x0 + w / 2 - 1.25, 2.5, r, true);
    const desks = [5.5, 8.5, 11.5].flatMap((y) =>
      Array.from({ length: cols }, (_, c) => mkSlot(x0 + 1.0 + COL_W * c, y, r)),
    );
    props.push({ kind: "shelf", k: x0 + 1.5 + 0.35, x0: x0 + 0.5, y0: 0, w: 2.0, seed: r * 5 });
    blockRect(x0 + 0.5, 0, 2.0, 0.7);
    props.push({ kind: "coffee", k: x0 + 3.25 + 0.33, x0: x0 + 2.6, y0: 0 });
    blockRect(x0 + 2.6, 0, 1.3, 0.65);
    addPlant(x0 + 0.2, 3.7, r % 3 !== 1);
    deptRooms.push({
      deptId: depts[r]?.id ?? null,
      index: r,
      x0,
      w,
      cols,
      boss,
      desks,
      spots: {
        coffee: [x0 + 3.25, 1.25],
        books: [x0 + 1.5, 1.25],
        window: [x0 + 5.6, 0.9],
        books2: [x0 + 2.2, 1.55],
        window2: [x0 + 6.3, 1.2],
        wbM: [x0 + shift + 8.1, 0.95],
        wbB: [x0 + shift + 9.3, 0.95],
      },
    });
  }
  const ceoSlot = mkSlot(2.0, 17.6, -1, true);
  const advSlot = mkSlot(6.6, 17.6, -1);

  // 仕切り：部署の部屋の間、部署の部屋と廊下の間（部署ごとに出入口）、廊下と手前の部屋の間、手前の部屋の間
  for (let r = 1; r < rooms; r++) wallAlongY(0, BY, lefts[r] as number);
  // 出入口は部屋の右端の手前（幅0.95）
  const doorAt = (r: number) => (lefts[r] as number) + (widths[r] as number) - 1.1;
  const segs: [number, number][] = [[0, doorAt(0)]];
  for (let r = 1; r < rooms; r++) segs.push([doorAt(r - 1) + 0.95, doorAt(r)]);
  segs.push([doorAt(rooms - 1) + 0.95, NX]);
  for (const [a, b] of segs) wallAlongX(a, b, BY);
  for (const [a, b] of [
    [0, 10.4],
    [11.4, 12.6],
    [13.6, NX],
  ] as const)
    wallAlongX(a, b, HY);
  wallAlongY(HY, NY, CEO_W);
  wallAlongY(HY, NY, HR_X1);

  // CEO室
  addPlant(0.25, 15.8, true);
  addPlant(11.0, 20.7, true);
  // 人事の窓口
  props.push({ kind: "hrCounter", k: 16.0 + 16.75, area: "hr" });
  blockRect(14.0, 16.4, 4.0, 0.7);
  addPlant(18.2, 20.7, false);
  // 資料室（部屋が増えたら本棚を足す）
  const cabX = NX - 1.2;
  for (let x = 19.4, i = 0; x + 2.5 <= cabX - 0.2; x += 2.7, i++) {
    props.push({
      kind: "shelf",
      k: x + 1.25 + HY + 0.45,
      x0: x,
      y0: HY + 0.1,
      w: 2.5,
      seed: i * 3 + 2,
      area: "library",
    });
    blockRect(x, HY + 0.1, 2.5, 0.7);
  }
  props.push({ kind: "libDesk", k: 23.2 + 19.2, area: "library" });
  blockRect(21.6, 18.6, 3.2, 1.2);
  props.push({ kind: "cabinet", k: cabX + 0.5 + HY + 0.4, x0: cabX, area: "library" });
  blockRect(cabX, HY + 0.1, 1.0, 0.6);
  addPlant(20.0, 20.7, true);

  const plaques: Plaque[] = [
    ...deptRooms.map((rm) => ({
      key: rm.deptId ?? `empty-${rm.index}`,
      deptId: rm.deptId,
      label: depts[rm.index]?.name ?? "空き部屋",
      at: [rm.x0 + 0.35, 0, WH0 - 4] as [number, number, number],
    })),
    { key: "ceo", deptId: null, label: "CEO室", at: [0.35, HY, LW0 + 4] },
    { key: "hr", deptId: null, label: "人事の窓口", at: [12.35, HY, LW0 + 4] },
    { key: "library", deptId: null, label: "資料室", at: [19.35, HY, LW0 + 4] },
  ];

  return {
    rooms,
    NX,
    OX,
    OY,
    W,
    H,
    deptRooms,
    ceoSlot,
    advSlot,
    slots: [...deptRooms.flatMap((r) => [r.boss, ...r.desks]), ceoSlot, advSlot],
    props,
    plaques,
    // 部屋の形に合わせる（家具を囲む長方形にすると、斜めに並ぶ本棚の上の廊下や部署の部屋まで押せてしまう）。
    // 高さは奥の壁に沿った家具（人事の窓口のカウンター、資料室の本棚）に合わせる
    areas: [
      { kind: "hr", x0: CEO_W, y0: HY, x1: HR_X1, y1: NY, h: 22 },
      { kind: "library", x0: HR_X1, y0: HY, x1: NX, y1: NY, h: 46 },
    ],
    door: [0.6, 14.5],
    hrSpots: [
      [14.4, 17.9],
      [15.6, 17.9],
      [16.8, 17.9],
      [14.4, 19.2],
      [15.6, 19.2],
      [16.8, 19.2],
      [18.0, 19.2],
      [13.2, 19.2],
    ],
    blocked,
    GW,
    GH,
  };
}

/**
 * 押せる範囲の形（画面の座標の凸多角形。時計回り）。床の4つの角と、奥の壁の辺を家具の高さまで上げた2つの角を囲む
 */
export function areaShape(L: Pick<Layout, "OX" | "OY">, a: Area): Pt[] {
  const pts: Pt[] = [
    isoOf(L, a.x0, a.y0),
    isoOf(L, a.x1, a.y0),
    isoOf(L, a.x1, a.y1),
    isoOf(L, a.x0, a.y1),
    isoOf(L, a.x0, a.y0, a.h),
    isoOf(L, a.x1, a.y0, a.h),
  ];
  return convexHull(pts);
}

/** 点が凸多角形（時計回り・反時計回りのどちらでもよい）の中にあるか */
export function insideShape(poly: Pt[], [x, y]: Pt): boolean {
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const [ax, ay] = poly[i] as Pt;
    const [bx, by] = poly[(i + 1) % poly.length] as Pt;
    const c = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    if (c === 0) continue;
    if (sign === 0) sign = Math.sign(c);
    else if (Math.sign(c) !== sign) return false;
  }
  return true;
}

function convexHull(points: Pt[]): Pt[] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: Pt[]) => {
    const h: Pt[] = [];
    for (const q of list) {
      while (h.length >= 2 && cross(h[h.length - 2] as Pt, h[h.length - 1] as Pt, q) <= 0) h.pop();
      h.push(q);
    }
    h.pop();
    return h;
  };
  return [...half(p), ...half([...p].reverse())];
}

const cellOf = (L: Layout, [x, y]: Pt): Pt => [
  Math.max(0, Math.min(L.GW - 1, Math.floor(x * 2))),
  Math.max(0, Math.min(L.GH - 1, Math.floor(y * 2))),
];
const isBlocked = (L: Layout, i: number, j: number) => L.blocked[j]?.[i] ?? true;
export const freeAt = (L: Layout, x: number, y: number) => {
  const [i, j] = cellOf(L, [x, y]);
  return !isBlocked(L, i, j);
};

const DIRS: Pt[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];

/** 歩く経路（家具と仕切りを避け、見通せるところは直線でつなぐ）。最後の点は to */
export function findPath(L: Layout, from: Pt, to: Pt): Pt[] {
  const [si, sj] = cellOf(L, from);
  const [ti, tj] = cellOf(L, to);
  const key = (i: number, j: number) => j * L.GW + i;
  const prev = new Map<number, Pt | null>([[key(si, sj), null]]);
  const q: Pt[] = [[si, sj]];
  for (let h = 0; h < q.length; h++) {
    const [i, j] = q[h] as Pt;
    if (i === ti && j === tj) break;
    for (const [di, dj] of DIRS) {
      const ni = i + di;
      const nj = j + dj;
      if (ni < 0 || nj < 0 || ni >= L.GW || nj >= L.GH || prev.has(key(ni, nj))) continue;
      if (isBlocked(L, ni, nj) && !(ni === ti && nj === tj)) continue;
      if (di && dj && (isBlocked(L, ni, j) || isBlocked(L, i, nj))) continue;
      prev.set(key(ni, nj), [i, j]);
      q.push([ni, nj]);
    }
  }
  const cells: Pt[] = [];
  let c: Pt | null | undefined = prev.has(key(ti, tj)) ? [ti, tj] : null;
  while (c) {
    cells.unshift(c);
    c = prev.get(key(c[0], c[1]));
  }
  const pts: Pt[] = cells.slice(1, -1).map(([i, j]) => [(i + 0.5) / 2, (j + 0.5) / 2]);
  pts.push([to[0], to[1]]);
  const clear = (a: Pt, b: Pt) => {
    const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.1);
    for (let k = 1; k < n; k++) {
      const t = k / n;
      if (!freeAt(L, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)) return false;
    }
    return true;
  };
  const out: Pt[] = [];
  let cur = from;
  let idx = 0;
  while (idx < pts.length) {
    let far = idx;
    for (let k = pts.length - 1; k > idx; k--)
      if (clear(cur, pts[k] as Pt)) {
        far = k;
        break;
      }
    const p = pts[far] as Pt;
    out.push(p);
    cur = p;
    idx = far + 1;
  }
  return out;
}

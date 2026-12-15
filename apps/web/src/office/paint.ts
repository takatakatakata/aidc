import {
  BY,
  COL_W,
  frac,
  HY,
  hash,
  isoOf,
  K,
  type Layout,
  LW0,
  NY,
  type Prop,
  type RoomInfo,
  RW,
  roomAt,
  type Slot,
  TH,
  TW,
  WH,
  WH0,
} from "./layout.ts";

// オフィスの床・壁・家具をドット単位で塗ったレイヤーを作る（画面のモックの描き方を移したもの）。
// 部署の部屋は3種類の床と壁を順に使う。

type Put = (sx: number, sy: number, col: string | null | undefined) => void;

export interface PaintLayer {
  c: HTMLCanvasElement;
  x: number;
  y: number;
  w: number;
  h: number;
}

const RGBC = new Map<string, [number, number, number]>();
export const toRgb = (h: string): [number, number, number] => {
  let v = RGBC.get(h);
  if (!v) {
    const n = Number.parseInt(h.slice(1), 16);
    v = [n >> 16, (n >> 8) & 255, n & 255];
    RGBC.set(h, v);
  }
  return v;
};
const rgbHex = (c: number[]) =>
  `#${c
    .map((v) =>
      Math.max(0, Math.min(255, Math.round(v)))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
const SHD = new Map<string, string>();
/** k が負なら暗く、正なら明るくした色 */
export const shd = (h: string, k: number) => {
  const key = h + k;
  let v = SHD.get(key);
  if (!v) {
    v = rgbHex(toRgb(h).map((c) => (k < 0 ? c * (1 + k) : c + (255 - c) * k)));
    SHD.set(key, v);
  }
  return v;
};

function canvasOf(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const x = c.getContext("2d");
  if (!x) throw new Error("Canvasを使えません");
  return { c, x };
}

/** 1ドットずつ塗るレイヤー（全体の大きさ） */
function fullLayer(W: number, H: number, fn: (put: Put) => void): HTMLCanvasElement {
  const { c, x } = canvasOf(W, H);
  const img = x.createImageData(W, H);
  const D = img.data;
  fn((sx, sy, col) => {
    if (!col || sx < 0 || sy < 0 || sx >= W || sy >= H) return;
    const v = toRgb(col);
    const i = (sy * W + sx) * 4;
    D[i] = v[0];
    D[i + 1] = v[1];
    D[i + 2] = v[2];
    D[i + 3] = 255;
  });
  x.putImageData(img, 0, 0);
  return c;
}

/** 1ドットずつ塗るレイヤー（塗った範囲だけの大きさ） */
function layer(fn: (put: Put) => void): PaintLayer | null {
  const pts: [number, number, string][] = [];
  let x0 = Number.POSITIVE_INFINITY;
  let y0 = Number.POSITIVE_INFINITY;
  let x1 = Number.NEGATIVE_INFINITY;
  let y1 = Number.NEGATIVE_INFINITY;
  fn((sx, sy, col) => {
    if (!col) return;
    pts.push([sx, sy, col]);
    if (sx < x0) x0 = sx;
    if (sx > x1) x1 = sx;
    if (sy < y0) y0 = sy;
    if (sy > y1) y1 = sy;
  });
  if (!pts.length) return null;
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  const { c, x } = canvasOf(w, h);
  const img = x.createImageData(w, h);
  const D = img.data;
  for (const [sx, sy, col] of pts) {
    const v = toRgb(col);
    const q = ((sy - y0) * w + sx - x0) * 4;
    D[q] = v[0];
    D[q + 1] = v[1];
    D[q + 2] = v[2];
    D[q + 3] = 255;
  }
  x.putImageData(img, 0, 0);
  return { c, x: x0, y: y0, w, h };
}

interface Box {
  x0: number;
  y0: number;
  w: number;
  d: number;
  h: number;
  z0?: number;
  top: string;
  left: string;
  right: string;
  edge?: string;
  topFn?: (x: number, y: number) => string | null;
  leftFn?: (x: number, z: number) => string | null;
  rightFn?: (y: number, z: number) => string | null;
}

export class Painter {
  constructor(readonly L: Layout) {}

  iso = (x: number, y: number, z = 0) => isoOf(this.L, x, y, z);

  /** 箱（机・棚など）を1ドットずつ塗る。見える面は上・手前左（y = Y）・手前右（x = X） */
  box(put: Put, b: Box) {
    const { OX, OY } = this.L;
    const { x0, y0, w, d } = b;
    const X = x0 + w;
    const Y = y0 + d;
    const z0 = (b.z0 ?? 0) * K;
    const zt = ((b.z0 ?? 0) + b.h) * K;
    const pts: [number, number][] = [];
    for (const x of [x0, X]) for (const y of [y0, Y]) for (const z of [z0, zt]) pts.push(this.iso(x, y, z / K));
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const minX = Math.floor(Math.min(...xs)) - 1;
    const maxX = Math.ceil(Math.max(...xs)) + 1;
    const minY = Math.floor(Math.min(...ys)) - 1;
    const maxY = Math.ceil(Math.max(...ys)) + 1;
    for (let sy = minY; sy <= maxY; sy++)
      for (let sx = minX; sx <= maxX; sx++) {
        const px = sx + 0.5;
        const py = sy + 0.5;
        const u = (px - OX) / TW;
        const v = (py - OY + zt) / TH;
        const x = (v + u) / 2;
        const y = (v - u) / 2;
        if (x >= x0 && x <= X && y >= y0 && y <= Y) {
          const e = 0.9 / TW;
          let c = b.topFn ? b.topFn(x, y) : null;
          if (!c) c = X - x < e || Y - y < e ? (b.edge ?? shd(b.top, 0.12)) : b.top;
          put(sx, sy, c);
          continue;
        }
        const xl = (px - OX) / TW + Y;
        const zl = OY + TH * (xl + Y) - py;
        if (xl >= x0 && xl <= X && zl >= z0 && zl < zt) {
          const c = b.leftFn ? b.leftFn(xl, (zl - z0) / K) : null;
          put(sx, sy, c || (zl - z0 < 1 ? shd(b.left, -0.3) : b.left));
          continue;
        }
        const yr = X - (px - OX) / TW;
        const zr = OY + TH * (X + yr) - py;
        if (yr >= y0 && yr <= Y && zr >= z0 && zr < zt) {
          const c = b.rightFn ? b.rightFn(yr, (zr - z0) / K) : null;
          put(sx, sy, c || (zr - z0 < 1 ? shd(b.right, -0.3) : b.right));
        }
      }
  }

  // ---------- 床と壁 ----------

  background(): HTMLCanvasElement {
    const { W, H, OX, OY, NX } = this.L;
    const bg = fullLayer(W, H, (put) => {
      for (let sy = 0; sy < H; sy++)
        for (let sx = 0; sx < W; sx++) {
          const px = sx + 0.5;
          const py = sy + 0.5;
          const u = (px - OX) / TW;
          const v = (py - OY) / TH;
          const x = (v + u) / 2;
          const y = (v - u) / 2;
          if (x >= 0 && x < NX && y >= 0 && y < NY) {
            put(sx, sy, floorCol(x, y, roomAt(this.L, x)));
            continue;
          }
          if (px <= OX) {
            const yy = (OX - px) / TW;
            const z = OY + yy * TH - py;
            if (yy >= 0 && yy <= NY && z >= 0 && z <= WH) put(sx, sy, leftWall(yy, z / K));
          } else {
            const xx = (px - OX) / TW;
            const z = OY + xx * TH - py;
            if (xx >= 0 && xx <= NX && z >= 0 && z <= WH) put(sx, sy, rightWall(xx, z / K, roomAt(this.L, xx)));
          }
        }
      for (let sy = Math.floor(OY - WH); sy < OY; sy++) put(OX, sy, "#cbbca5");
    });
    return bg;
  }

  /** 窓から差す光 */
  light(): PaintLayer | null {
    const { OX, OY, NX } = this.L;
    // 窓の左端（床の x）。広い部屋は窓が増える
    const windows = this.L.deptRooms.flatMap((rm) => windowsOf(rm).map((t) => rm.x0 + t));
    return layer((put) => {
      const [ax] = this.iso(0, 3.6);
      const [bx] = this.iso(NX, 0);
      const top = Math.floor(OY);
      const bottom = Math.ceil(this.iso(NX, 3.6)[1]);
      for (let sy = top; sy <= bottom; sy++)
        for (let sx = Math.floor(ax); sx <= bx; sx++) {
          const u = (sx + 0.5 - OX) / TW;
          const v = (sy + 0.5 - OY) / TH;
          const x = (v + u) / 2;
          const y = (v - u) / 2;
          if (y < 0 || y > 3.2) continue;
          for (const w0 of windows) {
            const a = w0 + 0.2 + y * 0.45;
            if (x >= a && x <= a + 2.6) {
              put(sx, sy, "#fff6dc");
              break;
            }
          }
        }
      const c0 = this.iso(0, 21.5);
      const c1 = this.iso(3.4, 16.5);
      for (let sy = Math.floor(this.iso(0, 16.5)[1]); sy <= Math.ceil(this.iso(3.4, 21)[1]); sy++)
        for (let sx = Math.floor(c0[0]); sx <= Math.ceil(c1[0]); sx++) {
          const u = (sx + 0.5 - OX) / TW;
          const v = (sy + 0.5 - OY) / TH;
          const x = (v + u) / 2;
          const y = (v - u) / 2;
          if (x >= 0 && x <= 3.2 && y >= 16.7 + x * 0.45 && y <= 19.3 + x * 0.45) put(sx, sy, "#fff6dc");
        }
    });
  }

  // ---------- 家具 ----------

  prop(p: Prop): PaintLayer | null {
    switch (p.kind) {
      case "desk":
        return this.desk(p.slot);
      case "shelf":
        return this.shelf(p.x0, p.y0, p.w, p.seed);
      case "coffee":
        return this.coffee(p.x0, p.y0);
      case "plant":
        return this.plant(p.x, p.y, p.big);
      case "partX":
        return layer((put) =>
          this.box(put, {
            x0: p.x0,
            y0: p.y - 0.15,
            w: p.w,
            d: 0.15,
            h: LW0,
            ...PART,
            leftFn: partFace,
            rightFn: partFace,
          }),
        );
      case "partY":
        return layer((put) =>
          this.box(put, {
            x0: p.x - 0.15,
            y0: p.y0,
            w: 0.15,
            d: p.d,
            h: LW0,
            ...PART,
            leftFn: partFace,
            rightFn: partFace,
          }),
        );
      case "hrCounter":
        return this.hrCounter();
      case "libDesk":
        return layer((put) => {
          this.box(put, { x0: 21.6, y0: 18.6, w: 3.2, d: 1.2, h: 12, ...DESK });
          this.box(put, { x0: 22.0, y0: 18.85, w: 0.6, d: 0.45, z0: 12, h: 1, ...PAPER });
          this.box(put, {
            x0: 23.4,
            y0: 18.9,
            w: 0.55,
            d: 0.32,
            z0: 12,
            h: 2,
            top: "#7da77a",
            left: "#6a9468",
            right: "#5b8059",
          });
        });
      case "cabinet": {
        const x0 = p.x0;
        return layer((put) =>
          this.box(put, {
            x0,
            y0: HY + 0.1,
            w: 1.0,
            d: 0.6,
            h: 30,
            top: "#a7b0b6",
            left: "#929ba2",
            right: "#7f878e",
            leftFn: (x, z) =>
              Math.abs(z - 10) < 0.6 || Math.abs(z - 20) < 0.6
                ? "#6f777d"
                : (Math.abs(z - 15) < 0.8 || Math.abs(z - 25) < 0.8 || Math.abs(z - 5) < 0.8) &&
                    Math.abs(x - (x0 + 0.5)) < 0.12
                  ? "#d6dbde"
                  : null,
          }),
        );
      }
    }
  }

  desk(sl: Slot): PaintLayer | null {
    const { x: x0, y: y0, opt } = sl;
    return layer((put) => {
      this.box(put, { x0, y0, w: 2.4, d: 1, h: 12, ...DESK });
      this.box(put, {
        x0: x0 + 0.85,
        y0: y0 + 0.12,
        w: 0.7,
        d: 0.28,
        z0: 12,
        h: 1,
        top: "#f0ede7",
        left: "#cfc9bf",
        right: "#bdb6aa",
        topFn: (x, y) => (Math.floor(x * 16) % 2 === 0 && Math.floor(y * 16) % 2 === 0 ? "#d9d4cb" : null),
      });
      this.box(put, {
        x0: x0 + 1.62,
        y0: y0 + 0.2,
        w: 0.1,
        d: 0.12,
        z0: 12,
        h: 1,
        top: "#f0ede7",
        left: "#cfc9bf",
        right: "#bdb6aa",
      });
      if (opt.papers) this.box(put, { x0: x0 + 0.15, y0: y0 + 0.35, w: 0.5, d: 0.45, z0: 12, h: 1, ...PAPER });
      if (opt.mug)
        this.box(put, {
          x0: x0 + 0.25,
          y0: y0 + 0.62,
          w: 0.14,
          d: 0.14,
          z0: 12,
          h: 4,
          top: "#6b4a33",
          left: opt.mug,
          right: shd(opt.mug, -0.15),
        });
      if (opt.books) {
        this.box(put, {
          x0: x0 + 0.12,
          y0: y0 + 0.55,
          w: 0.55,
          d: 0.32,
          z0: 12,
          h: 2,
          top: "#6f8fb5",
          left: "#5b7aa0",
          right: "#4e6a8c",
        });
        this.box(put, {
          x0: x0 + 0.16,
          y0: y0 + 0.58,
          w: 0.5,
          d: 0.28,
          z0: 14,
          h: 2,
          top: "#c0717a",
          left: "#a85e67",
          right: "#944f58",
        });
      }
      this.box(put, {
        x0: x0 + 1.95,
        y0: y0 + 0.24,
        w: 0.1,
        d: 0.06,
        z0: 12,
        h: 2,
        top: "#3a3a44",
        left: "#3a3a44",
        right: "#2c2c34",
      });
      this.box(put, {
        x0: x0 + 1.8,
        y0: y0 + 0.15,
        w: 0.45,
        d: 0.14,
        z0: 14,
        h: 15,
        top: "#5a5a66",
        left: "#3d3d48",
        right: "#2e2e36",
        edge: "#666672",
        leftFn: (x, z) => (Math.abs(x - (x0 + 2.02)) < 0.03 && z > 9 && z < 11 ? "#4b4b57" : null),
      });
    });
  }

  /** 本棚（本は手前左の面に並ぶ） */
  shelf(x0: number, y0: number, w: number, seed: number): PaintLayer | null {
    return layer((put) =>
      this.box(put, {
        x0,
        y0,
        w,
        d: 0.7,
        h: 44,
        top: "#7a5a3e",
        left: "#7a5a3e",
        right: "#5e432f",
        leftFn: (x, z) => {
          if (x - x0 < 0.06 || x0 + w - x < 0.06) return "#6a4d35";
          const lv = [2, 15, 28, 41];
          for (let i = 0; i < lv.length; i++) {
            const l = lv[i] as number;
            if (z >= l && z < l + 2) return "#8a6847";
            const next = lv[i + 1];
            if (next !== undefined && z >= l + 2 && z < next) {
              const t = (x - x0) * 7.2;
              const k = Math.floor(t) + seed;
              const top = l + 2 + 8 + ((k * 5 + i) % 4) - 1;
              if (z > top || (k * 3 + i) % 7 === 5) return "#4a3424";
              const c = BOOKS[(k * 7 + i * 3) % BOOKS.length] as string;
              return frac(t) < 0.16 ? shd(c, -0.25) : z > top - 2 && frac(t) > 0.4 && frac(t) < 0.6 ? shd(c, 0.3) : c;
            }
          }
          return "#6a4d35";
        },
      }),
    );
  }

  /** コーヒーを淹れる棚（奥の壁ぞい） */
  coffee(x0: number, y0: number): PaintLayer | null {
    return layer((put) => {
      this.box(put, {
        x0,
        y0,
        w: 1.3,
        d: 0.65,
        h: 18,
        top: "#ece6da",
        left: "#b9a07f",
        right: "#a98c6c",
        edge: "#f6f2ea",
        leftFn: (x, z) =>
          Math.abs(x - (x0 + 0.65)) < 0.04 || z > 16
            ? "#9a7d5f"
            : (Math.abs(x - (x0 + 0.5)) < 0.04 || Math.abs(x - (x0 + 0.8)) < 0.04) && z > 9 && z < 13
              ? "#e7dccb"
              : null,
      });
      this.box(put, {
        x0: x0 + 0.1,
        y0: y0 + 0.08,
        w: 0.55,
        d: 0.5,
        z0: 18,
        h: 17,
        top: "#4a4652",
        left: "#45404d",
        right: "#3a3440",
        leftFn: (x, z) =>
          x > x0 + 0.52 && x < x0 + 0.6 && z > 12 && z < 14
            ? "#e06a5a"
            : x > x0 + 0.22 && x < x0 + 0.4 && z > 3 && z < 9
              ? "#26222b"
              : null,
      });
      this.box(put, {
        x0: x0 + 0.8,
        y0: y0 + 0.3,
        w: 0.15,
        d: 0.15,
        z0: 18,
        h: 4,
        top: "#7a5236",
        left: "#f4f1ea",
        right: "#ddd8cf",
      });
      this.box(put, {
        x0: x0 + 1.05,
        y0: y0 + 0.22,
        w: 0.15,
        d: 0.15,
        z0: 18,
        h: 4,
        top: "#7a5236",
        left: "#8fb0d8",
        right: "#7896bc",
      });
    });
  }

  plant(x: number, y: number, big: boolean): PaintLayer | null {
    return layer((put) => {
      this.box(put, {
        x0: x,
        y0: y,
        w: 0.5,
        d: 0.5,
        h: 9,
        top: "#6b4a33",
        left: "#b0714a",
        right: "#9a603d",
        edge: "#c4845a",
      });
      const [cx, cy] = this.iso(x + 0.25, y + 0.25, 9);
      const R = Math.round((big ? 10 : 8) * K);
      const HH = Math.round((big ? 22 : 15) * K);
      for (let dy = -HH * 2; dy <= 1; dy++)
        for (let dx = -R - 2; dx <= R + 2; dx++) {
          const k = (dx / R) ** 2 + ((dy + HH) / (HH + 1)) ** 2;
          const n = hash(dx + x * 9, dy + y * 7);
          if (k < 1 - (n < 0.3 ? 0.18 : 0)) {
            let c = "#5f9a5c";
            if (n > 0.72) c = "#4c8150";
            if (dy < -HH * 1.1 && dx < 2 && n > 0.35) c = "#86bd7b";
            if (dx > R * 0.4 && n > 0.5) c = "#477a4a";
            put(Math.round(cx + dx), Math.round(cy + dy), c);
          }
        }
    });
  }

  hrCounter(): PaintLayer | null {
    return layer((put) => {
      this.box(put, {
        x0: 14.0,
        y0: 16.4,
        w: 4.0,
        d: 0.7,
        h: 18,
        top: "#ece6da",
        left: "#b9a07f",
        right: "#a98c6c",
        edge: "#f6f2ea",
        leftFn: (x, z) => (z > 16 ? "#9a7d5f" : Math.abs(frac(x - 14.0) - 0.5) < 0.03 && z > 3 ? "#a98c6c" : null),
      });
      this.box(put, { x0: 14.3, y0: 16.55, w: 0.6, d: 0.45, z0: 18, h: 1, ...PAPER });
      this.box(put, {
        x0: 15.4,
        y0: 16.6,
        w: 0.16,
        d: 0.16,
        z0: 18,
        h: 3,
        top: "#3a3440",
        left: "#45404d",
        right: "#3a3440",
      });
      this.box(put, {
        x0: 16.3,
        y0: 16.5,
        w: 1.1,
        d: 0.12,
        z0: 18,
        h: 9,
        top: "#f7f4ec",
        left: "#f7f4ec",
        right: "#d8d2c6",
        leftFn: (x, z) =>
          z > 3 && z < 7 && x > 16.45 && x < 17.25 && Math.floor((x - 16.45) * 14) % 3 !== 2 ? "#5e7f74" : null,
      });
    });
  }
}

// ---------- 色 ----------

const DESK = { top: "#c99a68", left: "#a87b4f", right: "#8e6540", edge: "#d8ad7e" };
const PAPER = { top: "#fbfaf6", left: "#dedad2", right: "#d2cdc4" };
const BOOKS = ["#c0717a", "#6f8fb5", "#e0b863", "#7da77a", "#9a7fb8", "#d99a6c"];
const PART = { top: "#d9ccb6", left: "#e6dccb", right: "#d6cab5", edge: "#d9ccb6" };
const partFace = (_t: number, z: number) => (z < 3 ? "#8f7356" : z >= LW0 - 2.5 ? "#c9b9a0" : null);

const PLANK: Record<"pr" | "ceo", [string[], string]> = {
  pr: [["#dbc6a3", "#d5bf99", "#dfcbaa"], "#c4ab85"],
  ceo: [["#c99f70", "#c19566", "#cda677"], "#a97f54"],
};
function planks(x: number, y: number, [F, seam]: [string[], string]) {
  const pj = y * 3;
  const j = Math.floor(pj);
  if (pj - j < 0.1 || frac(x / 2.5 + j * 0.37) < 0.02) return seam;
  return F[((j % 3) + 3) % 3] as string;
}
function tiles(x: number, y: number, a: string, b: string, grout: string, s: number) {
  const fx = frac(x / s);
  const fy = frac(y / s);
  if (fx < 0.05 || fy < 0.05) return grout;
  return (Math.floor(x / s) + Math.floor(y / s)) % 2 ? a : b;
}
function floorCol(x: number, y: number, room: RoomInfo): string {
  let c: string;
  if (y < BY) {
    const r = room.index % 3;
    c =
      r === 0
        ? planks(x, y, PLANK.pr)
        : r === 1
          ? tiles(x, y, "#c6cfca", "#bec8c2", "#aab5ae", 1)
          : tiles(x, y, "#d3cfda", "#cbc6d3", "#b8b2c2", 0.75);
    return y < 0.22 || x < 0.22 ? shd(c, -0.1) : c;
  }
  if (y < HY) {
    c = tiles(x, y, "#dcd8cf", "#d6d1c7", "#c5bfb3", 0.5);
    return x < 0.22 ? shd(c, -0.1) : c;
  }
  if (x < 12) {
    if (x >= 1 && x <= 10.2 && y >= 16.4 && y <= 21) {
      const bx = Math.min(x - 1, 10.2 - x);
      const by = Math.min(y - 16.4, 21 - y);
      if (bx < 0.16 || by < 0.16) return "#6d3d37";
      if (bx < 0.28 || by < 0.28) return "#d9b77a";
      return (Math.floor(x * 2) + Math.floor(y * 2)) % 2 ? "#8a5048" : "#93564d";
    }
    c = planks(x, y, PLANK.ceo);
    return x < 0.22 ? shd(c, -0.1) : c;
  }
  if (x < 19) return tiles(x, y, "#e2ddd3", "#dbd5ca", "#c8c0b2", 0.5);
  return hash(Math.floor(x * 20), Math.floor(y * 20)) > 0.85 ? "#ad9a7a" : "#b8a586";
}
const WALLS: [string, string][] = [
  ["#e9dfcf", "#b79a78"],
  ["#e3ebe5", "#a99a80"],
  ["#ebe6f0", "#b39f88"],
];
const WALL_HALL: [string, string] = ["#e6e2da", "#ab9578"];
const WALL_CEO: [string, string] = ["#efe5d3", "#9b7350"];
function wallBase(t: number, z: number, [paper, wood]: [string, string]) {
  if (z >= WH0 - 3) return "#d6c8b2";
  if (z < 3) return shd(wood, -0.3);
  if (z < 20) {
    if (z >= 18) return shd(wood, -0.1);
    return frac(t * 2) < 0.05 ? shd(wood, -0.08) : wood;
  }
  return Math.floor(t * 4) % 2 ? paper : shd(paper, -0.025);
}
/** 窓（t：1.3〜4.3） */
function windowPx(t: number, z: number): string | null {
  if (t >= 1.3 && t <= 4.3 && z >= 28 && z <= 30) return "#c8b090";
  if (t >= 1.4 && t <= 4.2 && z >= 30 && z <= 72) {
    if (t < 1.48 || t > 4.12 || z < 32 || z > 70 || Math.abs(t - 2.8) < 0.05 || Math.abs(z - 51) < 1) return "#7a5f46";
    if (z < 37 + 2 * Math.sin(t * 9)) return (t * 7) % 2 < 1 ? "#8dbb8b" : "#9cc59a";
    const cl = ((t - 2.1) * 16) ** 2 / 60 + (z - 62) ** 2 / 9 < 1 || ((t - 3.6) * 16) ** 2 / 40 + (z - 57) ** 2 / 6 < 1;
    if (cl) return "#ffffff";
    return z > 51 ? "#a9d3e8" : "#c4e2ef";
  }
  return null;
}
/** ホワイトボード（t：6.5〜9.1） */
function boardPx(t: number, z: number): string | null {
  if (!(t >= 6.5 && t <= 9.1 && z >= 28 && z <= 62)) return null;
  if (z < 30) return t > 6.7 && t < 8.9 ? "#9a958d" : null;
  if (t < 6.56 || t > 9.04 || z < 31 || z > 61) return "#9a958d";
  const ln = (a: number, b: number, c: number, col: string) => (t >= a && t <= b && Math.abs(z - c) < 0.7 ? col : null);
  const r = ln(6.8, 8.0, 56, "#4f74a8") || ln(6.8, 8.6, 52, "#3a3440") || ln(6.8, 7.9, 49, "#3a3440");
  if (r) return r;
  if (t >= 6.8 && t <= 7.5 && z >= 36 && z <= 45 && (t < 6.86 || t > 7.44 || z < 37 || z > 44)) return "#c25b5b";
  if (t >= 7.6 && t <= 8.1 && Math.abs(z - 40.5) < 0.7) return "#c25b5b";
  if (t >= 8.3 && t <= 8.8 && z >= 39 && z <= 46) return "#f2dc7e";
  if (t >= 8.3 && t <= 8.8 && z >= 32 && z <= 38) return "#f3c4c4";
  return "#f7f6f2";
}
/** 時計の文字盤（針は毎回描く） */
function clockPx(dt: number, z: number): string | null {
  const r = Math.hypot(dt * 16, z - 62);
  return r < 6 ? "#fbfaf6" : r < 7.5 ? "#6b5a4c" : null;
}
/** ドア（t：0.9〜2.1） */
function doorPx(t: number, z: number): string | null {
  if (!(t >= 0.9 && t <= 2.1 && z <= 56)) return null;
  if (t < 0.98 || t > 2.02 || z > 53) return "#7a5f46";
  if (t > 1.8 && t < 1.9 && z > 25 && z < 29) return "#e0c27a";
  const inPanel = t > 1.12 && t < 1.7 && ((z > 8 && z < 26) || (z > 31 && z < 48));
  if (inPanel) return t < 1.17 || z < 9.5 || (z > 31 && z < 32.5) ? "#93704f" : "#b08a63";
  return "#a9825c";
}
/** 掲示板（t：6.8〜8.6） */
function pinPx(t: number, z: number): string | null {
  if (!(t >= 6.8 && t <= 8.6 && z >= 34 && z <= 58)) return null;
  if (t < 6.88 || t > 8.52 || z < 35.5 || z > 56.5) return "#8f6e4c";
  const papers: [number, number, number, number, string][] = [
    [7.0, 7.5, 42, 54, "#fbfaf6"],
    [7.6, 8.0, 46, 55, "#fbf3c9"],
    [8.05, 8.42, 38, 51, "#dfeaf5"],
    [7.1, 7.55, 37, 41, "#f6dcdc"],
  ];
  for (const [a, b, c, e, col] of papers)
    if (t >= a && t <= b && z >= c && z <= e) {
      if (t > a + 0.08 && t < b - 0.08 && Math.round(z) % 3 === 0 && z < e - 2 && z > c + 2) return "#b9b2a6";
      return col;
    }
  return hash(Math.floor(t * 16), Math.floor(z)) > 0.8 ? "#bb935f" : "#c9a26f";
}
/**
 * 部屋の窓の左端（部屋の左端からの床の x）。3列の部屋は1つ。広い部屋は、時計とホワイトボードの間に
 * 列が増えた分だけ窓を並べる
 */
export function windowsOf(room: Pick<RoomInfo, "w">): number[] {
  const n = 1 + Math.round((room.w - RW) / COL_W);
  return Array.from({ length: n }, (_, i) => 4.1 + i * COL_W);
}
/** 奥の壁（y = 0）：部署ごとに窓・ホワイトボード・時計。ホワイトボードは部屋の右端に寄せる */
function rightWall(x: number, z: number, room: RoomInfo): string {
  const lx = x - room.x0;
  for (const w0 of windowsOf(room)) {
    const c = windowPx(lx - w0 + 1.3, z);
    if (c) return c;
  }
  return (
    boardPx(lx - 1.0 - (room.w - RW), z) ||
    clockPx(lx - 3.3, z) ||
    wallBase(x, z, WALLS[room.index % 3] as [string, string])
  );
}
/** 左の壁（x = 0）：最初の部屋の掲示板、廊下の出入口、CEO室の窓 */
function leftWall(y: number, z: number): string {
  if (y < BY) return pinPx(y, z) || wallBase(y, z, WALLS[0] as [string, string]);
  if (y < HY) return doorPx(y - 13.0, z) || wallBase(y, z, WALL_HALL);
  return windowPx(y - 15.2, z) || wallBase(y, z, WALL_CEO);
}

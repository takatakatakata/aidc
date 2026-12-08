import {
  ACCENT,
  type Appearance,
  BANG_SET,
  BANGS,
  LOOK,
  mix,
  OUTFIT_COL,
  rng,
  SPRITE_H,
  SPRITE_W,
  shade,
  tint,
} from "./look.ts";

// オフィスの社員（24×40ドット）。アイコンと同じ見た目の生成の部品で、向きとポーズを描き分ける。
// 輪郭線のぶん、まわりに2ドットの余白を足した 28×44 の色の並びを返す（画面のモックの buildSprite を移したもの）

/** オフィスでのポーズ */
export type OfficeAct =
  | "stand"
  | "walk"
  | "type"
  | "rest"
  | "look"
  | "read"
  | "hold"
  | "talk"
  | "reach"
  | "stretch"
  | "cheer"
  | "drink"
  | "think";

export interface OfficePose {
  act: OfficeAct;
  /** 後ろ姿 */
  back?: boolean;
  /** 座っている（脚を描かない） */
  seated?: boolean;
  /** 動きのコマ（歩く：0〜3、ほかは 0・1） */
  frame?: number;
  blink?: boolean;
  /** 口：0 閉じる／1 開く（小）／2 開く（大） */
  mouth?: 0 | 1 | 2;
}

export const OFFICE_PAD = 2;
export const OFFICE_SPRITE_W = SPRITE_W + OFFICE_PAD * 2;
export const OFFICE_SPRITE_H = SPRITE_H + OFFICE_PAD * 2;

const BOOKS = ["#c0717a", "#6f8fb5", "#e0b863", "#7da77a", "#9a7fb8", "#d99a6c"];
const SHORT_STYLES = [
  "短髪",
  "七三分け",
  "センター分け",
  "マッシュ",
  "ポニーテール",
  "おだんご",
  "ツインテール",
  "ショート",
];

const pick = <T>(list: readonly T[], r: number): T => list[Math.floor(r * list.length)] as T;

/** 見た目から色と部品を決める（アイコンの spritePixels と同じ順で乱数を引き、同じ人に見えるようにする） */
function partsOf(look: Appearance) {
  const rnd = rng(look.seed || 1);
  const fem = look.gender === "女性";
  const tn = look.tone ?? {};
  const S = tn.skin || LOOK.skin[look.skin] || "#f2caa6";
  const Hc = tn.hair || LOOK.hairColor[look.hairColor] || "#2b2832";
  const E = tn.eye || LOOK.eye[look.eye] || "#7a4b2e";
  const O = pick(OUTFIT_COL[look.outfit] ?? (OUTFIT_COL.シャツ as string[]), rnd());
  const acc = pick(ACCENT, rnd());
  const bangKey = pick(BANG_SET[look.style] ?? ["soft"], rnd());
  const pin = fem && look.style !== "ツインテール" && rnd() < 0.4;
  const blushM = rnd() < 0.3;
  const tie = look.outfit === "スーツ" && !fem ? pick(ACCENT.slice(0, 3), rnd()) : (ACCENT[0] as string);
  const skirt = fem && (look.outfit === "ブラウス" || look.outfit === "スーツ" || rnd() < 0.4);
  return {
    fem,
    S,
    Ss: mix(S, "#b5604c", 0.28),
    Hc,
    Hs: shade(Hc, 0.32),
    Hh: tint(Hc, 0.38),
    Hb: shade(Hc, 0.45),
    E,
    Ed: shade(E, 0.5),
    El: tint(E, 0.35),
    O,
    Os: shade(O, 0.25),
    Oh: tint(O, 0.22),
    acc,
    bangKey,
    pin,
    blushM,
    tie,
    skirt,
    book: BOOKS[(look.seed || 1) % BOOKS.length] as string,
    Pn: look.outfit === "スーツ" ? shade(O, 0.15) : fem ? "#5a5f78" : "#3c3f4c",
  };
}

/** オフィスの社員の色の並び（[y][x]、28×44。色がない点は null） */
export function officeSpritePixels(look: Appearance, o: OfficePose): (string | null)[][] {
  const CW = OFFICE_SPRITE_W;
  const CH = OFFICE_SPRITE_H;
  const PAD = OFFICE_PAD;
  const G: (string | null)[][] = Array.from({ length: CH }, () => Array<string | null>(CW).fill(null));
  const px = (x: number, y: number, c: string | null) => {
    const row = G[y + PAD];
    if (row && x + PAD >= 0 && x + PAD < CW) row[x + PAD] = c;
  };
  const at = (x: number, y: number) => G[y + PAD]?.[x + PAD] ?? null;
  const hl = (y: number, x0: number, x1: number, c: string | null) => {
    for (let x = x0; x <= x1; x++) px(x, y, c);
  };
  const sym = (y: number, x0: number, x1: number, c: string) => {
    hl(y, x0, x1, c);
    hl(y, 23 - x1, 23 - x0, c);
  };
  const vl = (x: number, y0: number, y1: number, c: string) => {
    for (let y = y0; y <= y1; y++) px(x, y, c);
  };
  const vsym = (x: number, y0: number, y1: number, c: string) => {
    vl(x, y0, y1, c);
    vl(23 - x, y0, y1, c);
  };
  const k = partsOf(look);
  const { fem, S, Ss, Hc, Hs, Hh, Hb, E, Ed, El, O, Os, Oh, acc } = k;
  const Lc = "#2a1c24";
  const Wt = "#fbfaf7";
  const W2 = "#eef0f2";
  const Sh = "#3a2e2a";
  const st = look.style;
  const a = o.act;
  const f = o.frame ?? 0;
  const back = Boolean(o.back);
  const seated = Boolean(o.seated);
  const bottom = 31;
  const Pn = k.Pn;
  const Pd = shade(Pn, 0.25);
  const raised = !back && (a === "stretch" || a === "cheer" || a === "drink" || a === "think");
  const short = SHORT_STYLES.includes(st);

  // 1. 後ろ髪（正面のとき）
  if (!back) {
    if (st === "ロング") for (let y = 8; y <= 29; y++) hl(y, y > 19 ? 4 : 2, y > 19 ? 19 : 21, Hb);
    if (st === "ボブ") for (let y = 8; y <= 19; y++) hl(y, 3, 20, Hb);
    if (st === "ショート") for (let y = 8; y <= 18; y++) hl(y, 4, 19, Hb);
    if (st === "ウルフ") for (let y = 8; y <= 21; y++) hl(y, 4, 19, Hb);
    if (st === "ポニーテール") {
      hl(4, 19, 21, Hs);
      hl(5, 19, 21, acc);
      for (let y = 6; y <= 18; y++) hl(y, 19, y < 9 || y > 15 ? 21 : 22, y % 4 === 0 ? Hs : Hc);
      hl(19, 20, 21, Hc);
      px(21, 20, Hs);
    }
  }
  // 2. 脚
  if (!seated) {
    const lift = a === "walk" ? (f === 1 ? "R" : f === 3 ? "L" : "") : "";
    const leg = (x0: number, x1: number, inner: number, up: number) => {
      if (k.skirt) {
        for (let y = 35; y <= 38 - up; y++) hl(y, x0 + 1, x1 - 1, S);
        hl(39 - up, x0, x1, Sh);
      } else {
        for (let y = 33; y <= 38 - up; y++) {
          hl(y, x0, x1, Pn);
          px(inner, y, Pd);
        }
        hl(39 - up, x0 - (inner > x0 ? 1 : 0), x1 + (inner < x1 ? 1 : 0), Sh);
      }
    };
    if (k.skirt) {
      hl(32, 7, 16, Pn);
      hl(33, 7, 16, Pn);
      hl(34, 7, 16, Pd);
      leg(8, 11, 10, lift === "L" ? 1 : 0);
      leg(12, 15, 13, lift === "R" ? 1 : 0);
      px(10, 35, Ss);
      px(13, 35, Ss);
    } else {
      hl(32, 8, 15, Pn);
      leg(8, 10, 10, lift === "L" ? 1 : 0);
      leg(13, 15, 13, lift === "R" ? 1 : 0);
    }
  } else {
    hl(32, 5, 18, Pn);
    hl(33, 5, 18, Pd);
  }
  // 3. 体と首
  vl(10, 20, 20, Ss);
  hl(20, 10, 13, Ss);
  hl(21, 7, 16, O);
  for (let y = 22; y <= bottom; y++) hl(y, 6, 17, O);
  vsym(7, 23, bottom - 1, Os);
  hl(bottom, 6, 17, Os);
  if (!back) {
    hl(22, 7, 8, Oh);
    px(6, 23, Oh);
    if (look.outfit === "スーツ") {
      hl(21, 10, 13, W2);
      hl(22, 10, 13, W2);
      hl(23, 10, 13, W2);
      hl(24, 11, 12, W2);
      hl(25, 11, 12, W2);
      sym(22, 9, 9, Oh);
      sym(23, 9, 9, Oh);
      sym(24, 10, 10, Oh);
      sym(25, 10, 10, Oh);
      if (!fem) {
        const T = k.tie;
        px(11, 22, T);
        px(12, 22, T);
        for (let y = 23; y <= 27; y++) {
          px(11, y, T);
          px(12, y, shade(T, 0.25));
        }
      } else {
        px(11, 23, acc);
        px(12, 23, acc);
      }
      px(10, 28, Os);
      px(10, 30, Os);
    } else if (look.outfit === "シャツ") {
      const C = tint(O, 0.55);
      sym(21, 8, 10, C);
      sym(22, 9, 10, C);
      for (let y = 23; y <= bottom; y++) px(12, y, Os);
      px(11, 24, shade(O, 0.4));
      px(11, 27, shade(O, 0.4));
    } else if (look.outfit === "ブラウス") {
      sym(21, 8, 10, Wt);
      hl(21, 10, 13, acc);
      hl(22, 9, 14, acc);
      px(11, 22, shade(acc, 0.3));
      px(12, 22, shade(acc, 0.3));
      px(10, 23, acc);
      px(13, 23, acc);
      px(10, 24, shade(acc, 0.2));
      px(13, 24, shade(acc, 0.2));
    } else if (look.outfit === "カーディガン") {
      hl(21, 9, 14, W2);
      for (let y = 22; y <= bottom; y++) hl(y, 10, 13, W2);
      hl(22, 11, 12, "#d9dce0");
      vsym(9, 22, bottom, Os);
      px(9, 24, "#efe6d2");
      px(9, 27, "#efe6d2");
    } else if (look.outfit === "パーカー") {
      sym(20, 8, 9, Os);
      sym(21, 7, 9, Os);
      hl(21, 10, 13, Os);
      vl(10, 22, 25, W2);
      vl(13, 22, 25, W2);
      px(10, 26, "#c9ccd2");
      px(13, 26, "#c9ccd2");
      hl(29, 9, 14, Os);
    }
  } else {
    // 背中
    vl(11, 24, bottom - 1, Os);
    if (look.outfit === "パーカー") {
      hl(20, 8, 15, Os);
      hl(21, 8, 15, Os);
      hl(22, 9, 14, Os);
      hl(23, 10, 13, shade(O, 0.35));
    }
    if (look.outfit === "スーツ") {
      const c = shade(O, 0.35);
      px(11, 29, c);
      px(11, 30, c);
      px(12, 29, c);
      px(12, 30, c);
    }
  }
  // 4. 手（体の前）
  const sideHands = (dl = 0, dr = 0) => {
    px(6, 31 + dl, S);
    px(17, 31 + dr, S);
    px(6, 32 + dl, Ss);
    px(17, 32 + dr, Ss);
  };
  if (back) {
    if (a === "reach") {
      vl(6, 24, 27, Os);
      vl(17, 24, 27, Os);
    } else if (a === "walk") sideHands(f === 1 ? -1 : 0, f === 3 ? -1 : 0);
    else sideHands();
  } else {
    switch (a) {
      case "type": {
        const up = f === 0;
        hl(up ? 24 : 25, 6, 7, S);
        hl(up ? 25 : 24, 16, 17, S);
        px(6, up ? 25 : 26, Ss);
        px(17, up ? 26 : 25, Ss);
        break;
      }
      case "rest":
      case "look":
        if (seated) {
          hl(25, 6, 7, S);
          hl(25, 16, 17, S);
        } else sideHands();
        break;
      case "read": {
        const B = k.book;
        for (let y = 24; y <= 29; y++) hl(y, 6, 17, B);
        hl(24, 7, 16, Wt);
        hl(25, 7, 16, "#e9e4da");
        vl(11, 24, 29, shade(B, 0.3));
        vl(12, 24, 29, shade(B, 0.3));
        px(6, 26, S);
        px(17, 26, S);
        px(6, 27, Ss);
        px(17, 27, Ss);
        break;
      }
      case "hold":
        for (let y = 22; y <= 30; y++) hl(y, 1, 6, Wt);
        hl(24, 2, 5, "#9aa6b5");
        hl(26, 2, 5, "#9aa6b5");
        hl(28, 2, 4, "#9aa6b5");
        px(6, 25, S);
        px(7, 25, S);
        px(6, 26, Ss);
        sideHands();
        px(6, 31, null);
        break;
      case "talk": {
        const u = f ? 1 : 0;
        hl(23 - u, 6, 7, S);
        px(6, 24 - u, Ss);
        px(17, 31, S);
        px(17, 32, Ss);
        break;
      }
      case "walk":
        sideHands(f === 1 ? -1 : 0, f === 3 ? -1 : 0);
        break;
      case "stretch":
      case "cheer":
      case "drink":
      case "think":
        if (a === "drink" || a === "think") {
          if (seated) hl(25, 16, 17, S);
          else {
            px(17, 31, S);
            px(17, 32, Ss);
          }
        }
        break;
      default:
        sideHands();
    }
  }
  if (!back) {
    // 5. 顔
    for (let y = 8; y <= 16; y++) hl(y, 5, 18, S);
    hl(17, 6, 17, S);
    hl(18, 7, 16, S);
    hl(19, 9, 14, S);
    sym(17, 6, 6, Ss);
    sym(18, 7, 7, Ss);
    px(9, 19, Ss);
    px(14, 19, Ss);
    vsym(4, 12, 14, S);
    px(4, 13, Ss);
    px(19, 13, Ss);
    if (!fem) sym(10, 7, 9, Hb);
    else sym(10, 7, 8, Hs);
    if (a === "cheer" || a === "stretch") sym(10, 7, 9, Hb);
    if (o.blink || a === "stretch") {
      sym(14, 7, 9, Lc);
      if (fem) sym(13, 6, 6, Lc);
    } else if (a === "read") {
      sym(13, 7, 9, Lc);
      sym(14, 7, 9, Ed);
      if (fem) sym(13, 6, 6, Lc);
    } else if (a === "cheer") {
      sym(13, 7, 9, Lc);
      sym(12, 8, 8, Lc);
      px(7, 14, null);
      sym(14, 7, 7, Lc);
      sym(14, 9, 9, Lc);
    } else {
      sym(12, fem ? 6 : 7, 9, Lc);
      hl(13, 7, 9, Ed);
      hl(13, 14, 16, Ed);
      px(7, 13, Wt);
      px(14, 13, Wt);
      hl(14, 7, 9, E);
      hl(14, 14, 16, E);
      if (fem) {
        hl(15, 7, 9, El);
        hl(15, 14, 16, El);
        px(9, 15, Wt);
        px(16, 15, Wt);
      }
    }
    if (fem || k.blushM) sym(16, 6, 7, mix(S, "#ec6f80", fem ? 0.38 : 0.22));
    const MC = mix(S, "#9a3d3d", fem ? 0.45 : 0.55);
    if (o.mouth === 2) {
      hl(17, 10, 13, "#6e2a32");
      hl(18, 11, 12, "#d0717a");
    } else if (o.mouth === 1 || a === "cheer") {
      hl(17, 10, 13, MC);
      px(10, 16, MC);
      px(13, 16, MC);
    } else hl(17, 11, 12, MC);
    px(12, 15, Ss);
    if (look.glasses === "あり") {
      const F = "#4a3a40";
      sym(11, 6, 10, F);
      sym(16, 6, 10, F);
      vsym(6, 12, 15, F);
      vsym(10, 12, 15, F);
      hl(13, 11, 12, F);
      if (!o.blink) px(8, 14, tint(E, 0.15));
    }
    // 6. 髪（頭頂と横）
    hl(2, 8, 15, Hc);
    hl(3, 6, 17, Hc);
    hl(4, 5, 18, Hc);
    for (let y = 5; y <= 7; y++) hl(y, 4, 19, Hc);
    if (st === "短髪") {
      px(8, 1, Hc);
      px(11, 1, Hc);
      px(15, 1, Hc);
      hl(2, 7, 16, Hc);
    }
    if (st === "ウルフ") {
      px(7, 1, Hc);
      px(10, 1, Hc);
      px(14, 1, Hc);
    }
    if (st === "おだんご") {
      hl(0, 10, 13, Hc);
      hl(1, 9, 14, Hc);
      px(10, 1, Hh);
      px(11, 0, Hh);
      hl(2, 9, 14, Hs);
    }
    hl(5, 6, 8, Hh);
    hl(4, 9, 10, Hh);
    hl(4, 14, 15, Hh);
    hl(5, 16, 17, Hh);
    sym(7, 4, 4, Hs);
    sym(6, 4, 4, Hs);
    const side = (y0: number, y1: number, x0: number, x1: number) => {
      for (let y = y0; y <= y1; y++) sym(y, x0, x1, Hc);
      vsym(x1, y0 + 1, y1, Hs);
    };
    if (st === "ロング") {
      side(8, 26, 3, 5);
      sym(27, 4, 5, Hs);
      sym(28, 4, 4, Hs);
    } else if (st === "ボブ") {
      side(8, 17, 3, 5);
      sym(18, 4, 6, Hc);
      sym(19, 5, 6, Hs);
    } else if (st === "ショート") {
      side(8, 15, 4, 5);
      sym(16, 5, 5, Hs);
    } else if (st === "ポニーテール" || st === "おだんご") {
      side(8, 13, 4, 5);
      sym(14, 5, 5, Hs);
      sym(15, 5, 5, Hs);
    } else if (st === "ツインテール") side(8, 13, 4, 5);
    else if (st === "短髪") side(8, 10, 4, 4);
    else if (st === "七三分け") side(8, 12, 4, 5);
    else if (st === "センター分け") side(8, 14, 4, 5);
    else if (st === "マッシュ") {
      side(8, 13, 4, 5);
      sym(14, 5, 5, Hs);
    } else if (st === "ウルフ") {
      side(8, 16, 4, 5);
      sym(17, 5, 5, Hs);
    }
    const bg = BANGS[k.bangKey] ?? (BANGS.soft as string[]);
    const bang = (i: number, j: number) => bg[j]?.[i] === "h";
    for (let j = 0; j < 4; j++) for (let i = 0; i < 14; i++) if (bang(i, j)) px(5 + i, 8 + j, Hc);
    for (let j = 0; j < 4; j++)
      for (let i = 0; i < 14; i++) {
        const x = 5 + i;
        const y = 8 + j;
        if (at(x, y) === Hc && (j === 3 || !bang(i, j + 1))) {
          px(x, y, Hs);
          if (at(x, y + 1) === S) px(x, y + 1, Ss);
        }
      }
    if (st === "ツインテール") {
      for (let y = 6; y <= 22; y++) {
        const w = y < 8 || y > 19 ? 1 : 2;
        sym(y, 3 - w, 3, y % 5 === 0 ? Hs : Hc);
      }
      sym(23, 2, 2, Hs);
      sym(6, 3, 4, acc);
    }
    if (k.pin) {
      px(16, 8, acc);
      px(17, 8, tint(acc, 0.3));
    }
  } else {
    // 後ろ姿の頭
    if (short) {
      px(4, 13, S);
      px(19, 13, S);
      px(4, 12, Ss);
      px(19, 12, Ss);
      hl(19, 9, 14, Ss);
      hl(20, 10, 13, Ss);
    }
    hl(2, 8, 15, Hc);
    hl(3, 6, 17, Hc);
    hl(4, 5, 18, Hc);
    for (let y = 5; y <= 16; y++) hl(y, 4, 19, Hc);
    hl(17, 5, 18, Hc);
    hl(18, 6, 17, Hs);
    if (st === "短髪") {
      px(8, 1, Hc);
      px(11, 1, Hc);
      px(15, 1, Hc);
      hl(2, 7, 16, Hc);
      hl(16, 5, 18, Hs);
      hl(17, 6, 17, Hs);
      hl(18, 6, 17, null);
    }
    if (st === "ウルフ") {
      px(7, 1, Hc);
      px(10, 1, Hc);
      px(14, 1, Hc);
      for (let y = 17; y <= 21; y++) hl(y, 5, 18, Hc);
      for (const x of [6, 9, 12, 15, 17]) px(x, 22, Hs);
    }
    if (st === "ロング") {
      for (let y = 8; y <= 28; y++) hl(y, y > 20 ? 4 : 3, y > 20 ? 19 : 20, Hc);
      hl(29, 5, 18, Hs);
      for (const x of [7, 11, 12, 16]) vl(x, 18, 28, Hs);
    }
    if (st === "ボブ") {
      for (let y = 8; y <= 18; y++) hl(y, 3, 20, Hc);
      hl(19, 4, 19, Hs);
    }
    if (st === "ショート") {
      for (let y = 8; y <= 17; y++) hl(y, 4, 19, Hc);
      hl(18, 5, 18, Hs);
    }
    if (st === "ポニーテール") {
      hl(7, 10, 13, k.acc);
      for (let y = 8; y <= 21; y++) hl(y, y > 18 ? 11 : 10, y > 18 ? 12 : 13, y % 4 === 0 ? Hs : Hc);
      px(11, 22, Hs);
    }
    if (st === "おだんご") {
      hl(0, 10, 13, Hc);
      hl(1, 9, 14, Hc);
      hl(2, 9, 14, Hs);
    }
    if (st === "ツインテール") {
      for (let y = 6; y <= 22; y++) {
        const w = y < 8 || y > 19 ? 1 : 2;
        sym(y, 3 - w, 3, y % 5 === 0 ? Hs : Hc);
      }
      sym(6, 3, 4, acc);
    }
    hl(4, 8, 12, Hh);
    hl(5, 6, 8, Hh);
    hl(5, 15, 17, Hh);
    for (const x of [8, 12, 15]) vl(x, 8, 14, Hs);
  }
  // 7. 上げた腕（髪より手前）
  if (raised) {
    if (a === "stretch" || a === "cheer") {
      const u = a === "cheer" && f ? 1 : 0;
      for (let y = 6 + u; y <= 22; y++) {
        hl(y, 4, 5, O);
        hl(y, 18, 19, O);
      }
      vl(4, 8 + u, 22, Os);
      vl(19, 8 + u, 22, Os);
      hl(4 + u, 4, 5, S);
      hl(5 + u, 4, 5, S);
      hl(4 + u, 18, 19, S);
      hl(5 + u, 18, 19, S);
    } else if (a === "drink") {
      const s = f ? 1 : 0;
      for (let y = 20; y <= 23; y++) hl(y, 5, 6, O);
      for (let y = 14 - s; y <= 18 - s; y++) hl(y, 1, 4, "#f4f1ea");
      hl(14 - s, 1, 4, "#7a5236");
      vl(0, 15 - s, 17 - s, "#f4f1ea");
      hl(18 - s, 4, 6, S);
      hl(19 - s, 5, 6, Ss);
    } else if (a === "think") {
      for (let y = 20; y <= 23; y++) hl(y, 6, 7, O);
      hl(19, 7, 9, Ss);
      hl(18, 8, 9, S);
    }
  }
  // 8. 輪郭線（外側だけ、隣の色を暗くした色）
  return G.map((row, y) =>
    row.map((c, x) => {
      if (c) return c;
      const n = G[y - 1]?.[x] || G[y + 1]?.[x] || row[x - 1] || row[x + 1];
      return n ? mix(n, "#1a1016", 0.62) : null;
    }),
  );
}

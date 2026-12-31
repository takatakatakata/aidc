import { type LookParts, mix, NO_BANGS, NO_BOTTOM, type PartKey, SMALL_PIN, shade, tint } from "./look.ts";

// 社員のドット絵（要件定義書「キャラクターの描き方」）。パーツと色の組み合わせから、24×40ドットの絵を描く。
// 正面・後ろ姿・オフィスでの動き・パーツ単体の絵を、すべてここで描く。画面（Canvas）と実行サービスの
// どちらでも使えるよう、画素の色の並びだけを作る。

export const SPRITE_W = 24;
export const SPRITE_H = 40;
/** 長い耳のための、頭の上の余白 */
export const HEADROOM = 4;
/** 頭の上の余白まで使う見た目か（使うときは、その高さ） */
export const headroom = (look: LookParts) => (look.head === "うさ耳" ? HEADROOM : 0);
/** 輪郭線や上げた手のための、まわりの余白 */
export const PAD = 2;
/** 上の余白（輪郭線と、長い耳のぶん） */
export const PAD_TOP = PAD + HEADROOM;
/** 色の並び（[y][x]、色がない点は null）。余白を含む */
export type Grid = (string | null)[][];

/** 描き方。act はオフィスでの動き（office-sprite.ts の OfficeAct） */
export interface PaintPose {
  act?: string;
  back?: boolean;
  seated?: boolean;
  frame?: number;
  blink?: boolean;
  mouth?: 0 | 1 | 2;
  /** 脚と手を描かない（アイコン） */
  bust?: boolean;
  /** 読む本の色を決める数 */
  seed?: number;
}

const BANG: Record<string, string[]> = {
  ふんわり: ["hhhhhhhhhhhhhh", "hhhhhhhhhhhhhh", "hh.hhh..hhh.hh", "h...h....h...h"],
  ぱっつん: ["hhhhhhhhhhhhhh", "hhhhhhhhhhhhhh", "hhhhhhhhhhhhhh", "h.h........h.h"],
  ななめ: ["hhhhhhhhhhhhhh", "hhhhhhhhhh...h", "hhhhhh.......h", "hhh..........."],
  まんなか分け: ["hhhhhh..hhhhhh", "hhhhh....hhhhh", "hhhh......hhhh", "hh..........hh"],
  センター分け: ["hhhhhh..hhhhhh", "hhhh......hhhh", "hh..........hh", ".............."],
  七三: ["hhhhhhhhhhhhhh", "hhhhhhhhh....h", "hhhhh........h", "h............."],
  重め: ["hhhhhhhhhhhhhh", "hhhhhhhhhhhhhh", "hhhhhhhhhhhhhh", "hh.hhh..hhh.hh"],
  すき: ["hhhhhhhhhhhhhh", "hhhhhhhhhhhhhh", "hh.hh.hhh.hh.h", ".h...h...h..h."],
  短め: ["hhhhhhhhhhhhhh", "hh.hhhhhhhh.hh", ".h..h.hh.h..h.", ".............."],
  M字: ["hhhhhhhhhhhhhh", "hhh..hhhh..hhh", "hh....hh....hh", "h.....hh.....h"],
  両わき長め: [
    "hhhhh....hhhhh",
    "hhh........hhh",
    "hh..........hh",
    "hh..........hh",
    "hh..........hh",
    "hh..........hh",
    "h............h",
    "h............h",
  ],
  片目かくれ: [
    "hhhhhhhhhhhhhh",
    "hhhh.hhhhhhhhh",
    "hh....hhhhhhhh",
    "h......hhhhhhh",
    "........hhhhhh",
    "........hhhhhh",
    ".........hhhhh",
    "..........hh.h",
  ],
};
const BOOKS = ["#c0717a", "#6f8fb5", "#e0b863", "#7da77a", "#9a7fb8", "#d99a6c"];
/** パーツ単体の絵で使う、灰色の人形の色 */
const DOLL = { skin: "#dedad2", skinS: "#d0cbc1", cloth: "#eceae4", clothS: "#e0ddd5", line: "#bdb8ad" };
const WHITE = "#fbfaf7";
const SHIRT = "#eef0f2";
const SHOE = "#3a2e2a";
const LINE = "#2a1c24";

/** アフロの形（行、左端、右端） */
const AFRO: [y: number, x0: number, x1: number][] = [
  [0, 7, 16],
  [1, 5, 18],
  [2, 3, 20],
  [3, 2, 21],
  [4, 1, 22],
  [5, 1, 22],
  [6, 0, 23],
  [7, 0, 23],
  [8, 0, 23],
  [9, 0, 23],
  [10, 0, 23],
  [11, 0, 23],
  [12, 1, 22],
  [13, 1, 22],
  [14, 2, 21],
  [15, 3, 20],
];
/** ツンツン・パーマの頭頂、ツインおだんごの形 */
const SPIKES = [
  "....h...h....h....",
  "..h.hh.hhh..hh.h..",
  "..hhhhhhhhhhhhhh..",
  "h.hhhhhhhhhhhhhh.h",
  "hhhhhhhhhhhhhhhhhh",
  ".hhhhhhhhhhhhhhhh.",
  "hhhhhhhhhhhhhhhhhh",
];
const CURLS = [
  ".....hhh.hhh......",
  "...hhhhhhhhhhhh...",
  "..hhhhhhhhhhhhhh..",
  ".hhhhhhhhhhhhhhhh.",
  "hhhhhhhhhhhhhhhhhh",
  "hhhhhhhhhhhhhhhhhh",
];
const BUN = [".hhh.", "hHhhh", "hhhhh", "hhhhs", ".sss."];

/** 描く道具と色 */
function canvas(look: LookParts, o: PaintPose, part?: PartKey) {
  const G: Grid = Array.from({ length: SPRITE_H + PAD_TOP + PAD }, () =>
    Array<string | null>(SPRITE_W + PAD * 2).fill(null),
  );
  const at = (x: number, y: number) => G[y + PAD_TOP]?.[x + PAD] ?? null;
  const px = (x: number, y: number, c: string | null) => {
    const row = G[y + PAD_TOP];
    if (row && x + PAD >= 0 && x + PAD < row.length) row[x + PAD] = c;
  };
  const hl = (y: number, x0: number, x1: number, c: string | null) => {
    for (let x = x0; x <= x1; x++) px(x, y, c);
  };
  /** 左右対称の横線 */
  const sym = (y: number, x0: number, x1: number, c: string) => {
    hl(y, x0, x1, c);
    hl(y, 23 - x1, 23 - x0, c);
  };
  const vl = (x: number, y0: number, y1: number, c: string) => {
    for (let y = y0; y <= y1; y++) px(x, y, c);
  };
  /** 左右対称の縦線 */
  const vsym = (x: number, y0: number, y1: number, c: string) => {
    vl(x, y0, y1, c);
    vl(23 - x, y0, y1, c);
  };
  const box = (x0: number, y0: number, x1: number, y1: number, c: string) => {
    for (let y = y0; y <= y1; y++) hl(y, x0, x1, c);
  };
  /** 文字の並びで描く。both は左右反対にも描く */
  const art = (x0: number, y0: number, rows: string[], col: Record<string, string>, both = false) => {
    rows.forEach((r, j) => {
      [...r].forEach((ch, i) => {
        const c = col[ch];
        if (!c) return;
        px(x0 + i, y0 + j, c);
        if (both) px(23 - x0 - i, y0 + j, c);
      });
    });
  };
  const doll = Boolean(part);
  const Hc = look.hair;
  const O = look.outfitColor;
  const S = doll ? DOLL.skin : look.skin;
  return {
    G,
    at,
    px,
    hl,
    sym,
    vl,
    vsym,
    box,
    art,
    look,
    o,
    part,
    doll,
    /** そのパーツに色を付けて描くか */
    on: (p: PartKey) => !part || part === p,
    st: look.style,
    // 肌
    S,
    Ss: doll ? DOLL.skinS : mix(look.skin, "#b5604c", 0.28),
    // 髪：地、陰、つや、後ろ髪、刈り上げ
    Hc,
    Hs: shade(Hc, 0.32),
    Hh: tint(Hc, 0.38),
    Hb: shade(Hc, 0.45),
    shaved: mix(S, Hc, 0.5),
    // 服：地、陰、濃い陰、明るいところ、差し色
    O,
    Os: shade(O, 0.25),
    Od: shade(O, 0.4),
    Oh: tint(O, 0.22),
    A: look.accent,
    As: shade(look.accent, 0.25),
  };
}
type Canvas = ReturnType<typeof canvas>;

/** 後ろ髪（正面のとき） */
function backHair(c0: Canvas) {
  const { px, hl, part, on, st, Hc, Hs, Hb, A } = c0;
  if (on("style") || part === "bangs") {
    const hair = part !== "bangs";
    const h = (y: number, x0: number, x1: number, c = Hb) => hair && hl(y, x0, x1, c);
    if (st === "ロング" || st === "姫カット") for (let y = 8; y <= 29; y++) h(y, y > 19 ? 4 : 2, y > 19 ? 19 : 21);
    if (st === "ウェーブ") for (let y = 8; y <= 29; y++) h(y, 2 + (y % 4 < 2 ? 0 : 1), 21 - (y % 4 < 2 ? 1 : 0));
    if (st === "ミディアム") for (let y = 8; y <= 23; y++) h(y, y > 21 ? 4 : 3, y > 21 ? 19 : 20);
    if (st === "ボブ" || st === "外はねボブ") for (let y = 8; y <= 19; y++) h(y, 3, 20);
    if (st === "ショート" || st === "パーマ") for (let y = 8; y <= 18; y++) h(y, 4, 19);
    if (st === "ウルフ") for (let y = 8; y <= 21; y++) h(y, 4, 19);
    if (st === "アフロ") {
      for (const [y, a, b] of AFRO) h(y, a, b, Hc);
    }
    if (hair && st === "ポニーテール") {
      hl(4, 19, 21, Hs);
      hl(5, 19, 21, A);
      for (let y = 6; y <= 18; y++) hl(y, 19, y < 9 || y > 15 ? 21 : 22, y % 4 === 0 ? Hs : Hc);
      hl(19, 20, 21, Hc);
      px(21, 20, Hs);
    }
  }
}

/** 脚。座っているときは、ひざの上だけを描く */
function legs(c0: Canvas) {
  const { px, hl, vl, look, o, part, doll, on, S, Ss, O } = c0;
  const whole = on("outfit") && NO_BOTTOM.has(look.outfit);
  const color = whole ? O : !doll || part === "bottom" ? look.bottomColor : DOLL.cloth;
  const dark = color === DOLL.cloth ? DOLL.clothS : shade(color, 0.25);
  if (o.seated) {
    hl(32, 5, 18, color);
    hl(33, 5, 18, dark);
    return;
  }
  const kind = whole
    ? { ワンピース: "スカート", 和服: "和服" }[look.outfit]
    : doll && part !== "bottom"
      ? "ズボン"
      : look.bottom;
  // 歩くときは、左右の足を交互に上げる
  // つかまれているときは、ぶら下がった足を交互にけり上げる（丈の長い服は少しだけ）
  const kick = o.act === "held" ? (kind === "ロングスカート" || kind === "和服" ? 1 : 3) : 0;
  const upL = kick ? ([0, 1, kick, 1][o.frame ?? 0] ?? 0) : o.act === "walk" && o.frame === 3 ? 1 : 0;
  const upR = kick ? ([kick, 1, 0, 1][o.frame ?? 0] ?? 0) : o.act === "walk" && o.frame === 1 ? 1 : 0;
  /** けり上げた足先は外へ開く */
  const outL = kick > 1 && upL > 1 ? 1 : 0;
  const outR = kick > 1 && upR > 1 ? 1 : 0;
  const shoe = doll ? DOLL.clothS : kind === "和服" ? "#f4f1ea" : SHOE;
  /** 素足と靴 */
  const bare = (y0: number) => {
    for (let y = y0; y <= 38 - upL; y++) hl(y, 9, 10, S);
    for (let y = y0; y <= 38 - upR; y++) hl(y, 13, 14, S);
    px(10, y0, Ss);
    px(13, y0, Ss);
    hl(39 - upL, 8 - outL, 10 - outL, shoe);
    hl(39 - upR, 13 + outR, 15 + outR, shoe);
  };
  if (kind === "スカート") {
    hl(32, 7, 16, color);
    hl(33, 7, 16, color);
    hl(34, 7, 16, dark);
    bare(35);
  } else if (kind === "ロングスカート") {
    for (let y = 32; y <= 36; y++) hl(y, y > 34 ? 6 : 7, y > 34 ? 17 : 16, color);
    vl(10, 33, 36, dark);
    vl(14, 34, 36, dark);
    hl(37, 6, 17, dark);
    bare(38);
  } else if (kind === "和服") {
    for (let y = 32; y <= 37; y++) hl(y, 7, 16, color);
    vl(13, 32, 37, dark);
    hl(38, 7, 16, dark);
    hl(39 - upL, 8 - outL, 10 - outL, shoe);
    hl(39 - upR, 13 + outR, 15 + outR, shoe);
  } else {
    const end = kind === "ハーフパンツ" ? 34 : 38;
    hl(32, 8, 15, color);
    for (let y = 33; y <= 38; y++) {
      const skin = y > end;
      if (y <= 38 - upL) {
        hl(y, skin ? 9 : 8, 10, skin ? S : color);
        px(10, y, skin ? Ss : dark);
      }
      if (y <= 38 - upR) {
        hl(y, 13, skin ? 14 : 15, skin ? S : color);
        px(13, y, skin ? Ss : dark);
      }
    }
    hl(39 - upL, 7 - outL, 10 - outL, shoe);
    hl(39 - upR, 13 + outR, 16 + outR, shoe);
  }
}

/** 体・首・服 */
function body(c0: Canvas) {
  const { px, hl, sym, vl, vsym, art, look, o, on, S, Ss, O, Os, Od, Oh, A, As } = c0;
  vl(10, 20, 20, Ss);
  hl(20, 10, 13, Ss);
  if (!on("outfit")) {
    hl(21, 7, 16, DOLL.cloth);
    for (let y = 22; y <= 31; y++) hl(y, 6, 17, DOLL.cloth);
    vsym(7, 23, 31 - 1, DOLL.clothS);
    hl(31, 6, 17, DOLL.clothS);
  } else {
    const base = (c: string) => {
      hl(21, 7, 16, c);
      for (let y = 22; y <= 31; y++) hl(y, 6, 17, c);
      if (!o.back) {
        hl(22, 7, 8, tint(c, 0.22));
        px(6, 23, tint(c, 0.22));
      }
      vsym(7, 23, 31 - 1, shade(c, 0.25));
      hl(31, 6, 17, shade(c, 0.25));
    };
    /** 半そで（ひじから先は肌） */
    const shortSleeve = () => {
      vsym(6, 27, 31, S);
      px(6, 26, Os);
      px(17, 26, Os);
    };
    const neckV = () => {
      hl(21, 10, 13, S);
      hl(22, 11, 12, Ss);
    };
    const tie = (c: string) => {
      px(11, 22, c);
      px(12, 22, c);
      for (let y = 23; y <= 27; y++) {
        px(11, y, c);
        px(12, y, shade(c, 0.25));
      }
    };
    const suitFront = () => {
      hl(21, 10, 13, SHIRT);
      hl(22, 10, 13, SHIRT);
      hl(23, 10, 13, SHIRT);
      hl(24, 11, 12, SHIRT);
      hl(25, 11, 12, SHIRT);
      sym(22, 9, 9, Oh);
      sym(23, 9, 9, Oh);
      sym(24, 10, 10, Oh);
      sym(25, 10, 10, Oh);
    };
    base(O);
    if (o.back) {
      bodyBack(c0, base, shortSleeve);
      return;
    }
    switch (look.outfit) {
      case "スーツ":
        suitFront();
        tie(A);
        px(10, 28, Os);
        px(10, 30, Os);
        break;
      case "スーツ（ネクタイなし）":
        suitFront();
        hl(23, 11, 12, A);
        px(10, 28, Os);
        px(10, 30, Os);
        break;
      case "タキシード":
        suitFront();
        for (let y = 24; y <= 27; y++) hl(y, 11, 12, SHIRT);
        hl(22, 10, 13, A);
        px(10, 21, A);
        px(13, 21, A);
        px(10, 23, As);
        px(13, 23, As);
        hl(22, 11, 12, As);
        px(11, 25, "#9aa0aa");
        px(11, 27, "#9aa0aa");
        px(15, 24, A);
        break;
      case "ベスト":
        base(SHIRT);
        for (let y = 23; y <= 31; y++) hl(y, 8, 15, O);
        sym(22, 8, 9, O);
        sym(21, 8, 9, SHIRT);
        hl(22, 10, 13, SHIRT);
        hl(23, 10, 13, SHIRT);
        hl(24, 11, 12, SHIRT);
        tie(A);
        vl(11, 28, 30, Os);
        px(12, 27, Od);
        px(12, 29, Od);
        hl(31, 8, 15, Os);
        break;
      case "ジャケット":
        hl(21, 9, 14, SHIRT);
        for (let y = 22; y <= 31; y++) hl(y, 10, 13, SHIRT);
        hl(21, 10, 13, S);
        hl(24, 10, 13, A);
        hl(25, 10, 13, A);
        sym(22, 8, 9, Oh);
        sym(23, 8, 9, Oh);
        sym(24, 9, 9, Oh);
        vsym(9, 25, 31, Os);
        hl(27, 15, 16, Os);
        break;
      case "シャツ": {
        const C = tint(O, 0.55);
        sym(21, 8, 10, C);
        sym(22, 9, 10, C);
        for (let y = 23; y <= 31; y++) px(12, y, Os);
        px(11, 24, Od);
        px(11, 27, Od);
        break;
      }
      case "ブラウス":
        sym(21, 8, 10, WHITE);
        hl(21, 10, 13, A);
        hl(22, 9, 14, A);
        px(11, 22, shade(A, 0.3));
        px(12, 22, shade(A, 0.3));
        px(10, 23, A);
        px(13, 23, A);
        px(10, 24, shade(A, 0.2));
        px(13, 24, shade(A, 0.2));
        break;
      case "ポロシャツ":
        hl(21, 10, 13, S);
        sym(21, 8, 9, Oh);
        sym(22, 9, 10, Oh);
        px(11, 22, Ss);
        px(12, 22, Ss);
        vl(12, 23, 25, Os);
        px(11, 24, WHITE);
        hl(25, 14, 15, A);
        shortSleeve();
        break;
      case "カーディガン":
        hl(21, 9, 14, SHIRT);
        for (let y = 22; y <= 31; y++) hl(y, 10, 13, SHIRT);
        hl(22, 11, 12, "#d9dce0");
        vsym(9, 22, 31, Os);
        px(9, 24, "#efe6d2");
        px(9, 27, "#efe6d2");
        break;
      case "タートルネック":
        hl(20, 9, 14, O);
        hl(21, 9, 14, Oh);
        hl(22, 9, 14, Os);
        for (const x of [9, 11, 12, 14]) vl(x, 24, 29, x === 11 || x === 12 ? Oh : Os);
        hl(30, 6, 17, Os);
        break;
      case "パーカー":
        sym(20, 8, 9, Os);
        sym(21, 7, 9, Os);
        hl(21, 10, 13, Os);
        vl(10, 22, 25, SHIRT);
        vl(13, 22, 25, SHIRT);
        px(10, 26, "#c9ccd2");
        px(13, 26, "#c9ccd2");
        hl(29, 9, 14, Os);
        break;
      case "Tシャツ":
        neckV();
        hl(22, 10, 13, Ss);
        shortSleeve();
        art(10, 25, [".aa.", "aaaa", "aaaa", ".aa."], { a: A });
        break;
      case "ボーダー":
        hl(21, 9, 14, S);
        hl(22, 10, 13, Ss);
        for (const y of [23, 25, 27, 29]) {
          hl(y, 6, 17, WHITE);
          sym(y, 7, 7, "#dcd9d2");
        }
        break;
      case "アロハ":
        neckV();
        sym(21, 8, 9, Oh);
        sym(22, 9, 10, Oh);
        vl(12, 23, 30, Os);
        for (const [x, y] of [
          [9, 24],
          [15, 25],
          [10, 28],
          [14, 29],
        ] as const) {
          px(x, y, WHITE);
          px(x - 1, y, A);
          px(x + 1, y, A);
          px(x, y - 1, A);
          px(x, y + 1, A);
        }
        shortSleeve();
        break;
      case "ジャージ":
        hl(20, 9, 14, Oh);
        hl(21, 9, 14, O);
        vl(11, 20, 30, SHIRT);
        vsym(6, 23, 30, A);
        vsym(8, 22, 23, A);
        hl(24, 14, 15, WHITE);
        hl(30, 6, 17, Os);
        break;
      case "作業着":
        sym(21, 8, 10, Oh);
        sym(22, 9, 10, Oh);
        vl(11, 22, 29, Od);
        sym(25, 8, 10, Os);
        sym(26, 8, 10, Oh);
        sym(27, 8, 10, Oh);
        hl(30, 6, 17, Od);
        hl(30, 11, 12, "#d8c27a");
        hl(24, 14, 15, A);
        break;
      case "白衣":
        hl(21, 10, 13, A);
        for (let y = 22; y <= 26; y++) hl(y, y > 24 ? 11 : 10, y > 24 ? 12 : 13, A);
        sym(22, 8, 9, Oh);
        sym(23, 9, 9, Os);
        sym(24, 9, 9, Os);
        sym(25, 10, 10, Os);
        vl(11, 27, o.seated ? 31 : 35, Os);
        sym(28, 8, 9, Os);
        px(15, 25, "#3f6fae");
        px(14, 25, "#c4505e");
        hl(26, 14, 15, Os);
        if (o.seated) break;
        for (let y = 32; y <= 34; y++) hl(y, 7, 16, O);
        vl(11, 32, 34, Os);
        hl(35, 7, 16, Os);
        break;
      case "エプロン":
        base(A);
        sym(21, 8, 10, tint(A, 0.55));
        sym(22, 9, 10, tint(A, 0.55));
        vsym(9, 22, 24, O);
        for (let y = 25; y <= (o.seated ? 31 : 33); y++) hl(y, y > 27 ? 7 : 9, y > 27 ? 16 : 14, O);
        hl(29, 10, 13, Os);
        vl(10, 29, 31, Os);
        vl(13, 29, 31, Os);
        if (!o.seated) hl(34, 7, 16, Os);
        break;
      case "オーバーオール":
        base(A);
        hl(21, 10, 13, S);
        vsym(8, 21, 24, O);
        for (let y = 25; y <= 31; y++) hl(y, y > 28 ? 6 : 8, y > 28 ? 17 : 15, O);
        hl(26, 10, 13, Os);
        vl(10, 26, 28, Os);
        vl(13, 26, 28, Os);
        sym(25, 8, 8, "#e0c568");
        break;
      case "ワンピース":
        sym(21, 8, 10, WHITE);
        sym(22, 9, 10, WHITE);
        hl(21, 11, 12, A);
        hl(22, 11, 12, As);
        hl(29, 6, 17, A);
        hl(30, 7, 16, O);
        hl(31, 7, 16, O);
        px(6, 30, O);
        px(17, 30, O);
        if (o.seated) break;
        for (let y = 32; y <= 34; y++) hl(y, y > 32 ? 5 : 6, y > 32 ? 18 : 17, O);
        hl(35, 5, 18, Os);
        vl(9, 31, 34, Os);
        vl(14, 31, 34, Os);
        break;
      case "和服":
        hl(21, 9, 14, WHITE);
        hl(21, 10, 13, S);
        hl(22, 11, 12, S);
        for (const [y, x] of [
          [22, 10],
          [23, 11],
          [24, 12],
          [25, 13],
          [26, 14],
        ] as const) {
          px(x, y, WHITE);
          px(x - 1, y, Od);
        }
        px(13, 22, WHITE);
        px(12, 23, WHITE);
        px(14, 22, Od);
        px(13, 23, Od);
        for (let y = 27; y <= 29; y++) hl(y, 7, 16, A);
        hl(28, 7, 16, As);
        break;
    }
  }
}

/** 服の後ろ姿 */
function bodyBack(c0: Canvas, base: (c: string) => void, shortSleeve: () => void) {
  const { px, hl, sym, vl, vsym, box, look, o, O, Os, Od, Oh, A, As } = c0;
  const vent = () => {
    const c = shade(O, 0.35);
    vl(11, 24, 30, Os);
    box(11, 29, 12, 30, c);
  };
  switch (look.outfit) {
    case "スーツ":
    case "スーツ（ネクタイなし）":
    case "タキシード":
    case "ジャケット":
      vent();
      break;
    case "パーカー":
      vl(11, 24, 30, Os);
      hl(20, 8, 15, Os);
      hl(21, 8, 15, Os);
      hl(22, 9, 14, Os);
      hl(23, 10, 13, shade(O, 0.35));
      break;
    case "ベスト":
      base(SHIRT);
      box(8, 22, 15, 30, O);
      hl(31, 8, 15, Os);
      hl(28, 10, 13, Os);
      break;
    case "ポロシャツ":
    case "Tシャツ":
      vl(11, 24, 30, Os);
      shortSleeve();
      break;
    case "アロハ":
      for (const [x, y] of [
        [9, 23],
        [14, 25],
        [10, 28],
        [15, 29],
      ] as const) {
        px(x, y, WHITE);
        px(x - 1, y, A);
        px(x + 1, y, A);
        px(x, y - 1, A);
        px(x, y + 1, A);
      }
      shortSleeve();
      break;
    case "ボーダー":
      for (const y of [23, 25, 27, 29]) {
        hl(y, 6, 17, WHITE);
        sym(y, 7, 7, "#dcd9d2");
      }
      break;
    case "タートルネック":
      hl(20, 9, 14, O);
      hl(21, 9, 14, Oh);
      hl(22, 9, 14, Os);
      hl(30, 6, 17, Os);
      break;
    case "ジャージ":
      hl(20, 9, 14, Oh);
      vsym(6, 23, 30, A);
      hl(24, 9, 14, WHITE);
      hl(30, 6, 17, Os);
      break;
    case "作業着":
      hl(24, 8, 15, Os);
      hl(30, 6, 17, Od);
      break;
    case "白衣":
      vl(11, 24, 30, Os);
      hl(28, 9, 14, Os);
      if (o.seated) break;
      box(7, 32, 16, 34, O);
      vl(11, 32, 34, Os);
      hl(35, 7, 16, Os);
      break;
    case "エプロン":
      base(A);
      // 背中で交わるひもと、腰の結び目
      for (let i = 0; i < 5; i++) sym(22 + i, 8 + i, 8 + i, O);
      hl(28, 6, 17, O);
      px(10, 27, O);
      px(13, 27, O);
      sym(29, 9, 10, O);
      sym(30, 9, 9, Os);
      if (!o.seated) vsym(7, 32, 33, O);
      break;
    case "オーバーオール":
      base(A);
      for (let i = 0; i < 5; i++) sym(22 + i, 8 + i, 8 + i, O);
      box(8, 27, 15, 28, O);
      box(6, 29, 17, 31, O);
      vl(11, 29, 31, Os);
      break;
    case "ワンピース":
      vl(11, 23, 28, Os);
      hl(29, 6, 17, A);
      hl(30, 6, 17, O);
      hl(31, 7, 16, O);
      if (o.seated) break;
      for (let y = 32; y <= 34; y++) hl(y, y > 32 ? 5 : 6, y > 32 ? 18 : 17, O);
      hl(35, 5, 18, Os);
      vsym(9, 31, 34, Os);
      break;
    case "和服":
      hl(21, 9, 14, WHITE);
      box(7, 27, 16, 29, A);
      box(9, 25, 14, 30, A);
      hl(27, 9, 14, As);
      hl(30, 9, 14, As);
      break;
    default:
      vl(11, 24, 30, Os);
  }
}

/** 首まわりの小物 */
function neckWear(c0: Canvas) {
  const { px, hl, box, look, o, on } = c0;
  const N = look.neckColor;
  const Ns = shade(N, 0.28);
  if (!on("neck")) return;
  if (o.back) {
    if (look.neck === "社員証") hl(20, 10, 13, N);
    if (look.neck === "マフラー") {
      hl(20, 7, 16, N);
      hl(21, 6, 17, N);
      hl(22, 7, 16, Ns);
      for (const x of [8, 11, 14]) px(x, 21, Ns);
    }
    return;
  }
  if (look.neck === "社員証") {
    for (const [y, x] of [
      [21, 8],
      [22, 9],
      [23, 9],
      [24, 10],
      [25, 10],
    ] as const) {
      px(x, y, N);
      px(23 - x, y, N);
    }
    hl(26, 11, 12, N);
    box(10, 27, 13, 30, WHITE);
    hl(27, 10, 13, Ns);
    px(11, 28, "#e0b792");
    hl(29, 11, 12, "#9aa6b5");
  }
  if (look.neck === "名札") {
    box(13, 24, 16, 26, WHITE);
    hl(24, 13, 16, N);
    hl(25, 14, 15, "#8a94a3");
  }
  if (look.neck === "ネックレス") {
    px(9, 21, N);
    px(14, 21, N);
    px(10, 22, N);
    px(13, 22, N);
    hl(23, 11, 12, N);
    px(11, 24, tint(N, 0.5));
    px(12, 24, N);
  }
  if (look.neck === "マフラー") {
    hl(20, 7, 16, N);
    hl(21, 6, 17, N);
    hl(22, 7, 16, Ns);
    for (const x of [8, 11, 14]) px(x, 21, Ns);
    box(13, 22, 16, 28, N);
    hl(24, 13, 16, Ns);
    hl(27, 13, 16, Ns);
    px(13, 29, N);
    px(15, 29, N);
  }
}

/** 体の前の手と、持っているもの */
function hands(c0: Canvas) {
  const { px, hl, vl, o, S, Ss, Os } = c0;
  const f = o.frame ?? 0;
  const down = (dl = 0, dr = 0) => {
    px(6, 31 + dl, S);
    px(17, 31 + dr, S);
    px(6, 32 + dl, Ss);
    px(17, 32 + dr, Ss);
  };
  const walk = () => down(f === 1 ? -1 : 0, f === 3 ? -1 : 0);
  if (o.back) {
    if (o.act === "reach") {
      vl(6, 24, 27, Os);
      vl(17, 24, 27, Os);
    } else if (o.act === "walk") walk();
    else down();
    return;
  }
  switch (o.act) {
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
      if (o.seated) {
        hl(25, 6, 7, S);
        hl(25, 16, 17, S);
      } else down();
      break;
    case "read": {
      const B = BOOKS[(o.seed || 1) % BOOKS.length] as string;
      for (let y = 24; y <= 29; y++) hl(y, 6, 17, B);
      hl(24, 7, 16, WHITE);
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
      for (let y = 22; y <= 30; y++) hl(y, 1, 6, WHITE);
      hl(24, 2, 5, "#9aa6b5");
      hl(26, 2, 5, "#9aa6b5");
      hl(28, 2, 4, "#9aa6b5");
      px(6, 25, S);
      px(7, 25, S);
      px(6, 26, Ss);
      down();
      px(6, 31, null);
      break;
    case "talk":
    case "laugh": {
      const u = f ? 1 : 0;
      hl(23 - u, 6, 7, S);
      px(6, 24 - u, Ss);
      px(17, 31, S);
      px(17, 32, Ss);
      break;
    }
    case "walk":
      walk();
      break;
    case "stretch":
    case "cheer":
    case "held":
      break;
    case "drink":
    case "think":
      if (o.seated) hl(25, 16, 17, S);
      else {
        px(17, 31, S);
        px(17, 32, Ss);
      }
      break;
    default:
      down();
  }
}

/** 顔 */
function face(c0: Canvas) {
  const { px, hl, sym, vsym, look, doll, on, st, S, Ss } = c0;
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
  const bald = st === "スキンヘッド" || st === "坊主" || st === "モヒカン";
  if (doll || bald) {
    hl(3, 8, 15, S);
    hl(4, 6, 17, S);
    for (let y = 5; y <= 7; y++) hl(y, 5, 18, S);
  }
  if (on("mark")) {
    const pink = mix(doll ? "#f2caa6" : S, "#ec6f80", 0.5);
    const mole = "#5b3a34";
    if (look.mark === "ほお紅") sym(16, 6, 7, doll ? pink : mix(S, "#ec6f80", look.old === "男性" ? 0.22 : 0.38));
    if (look.mark === "そばかす") {
      const c = doll ? "#a0705a" : mix(S, "#8a4a30", 0.45);
      sym(16, 6, 6, c);
      sym(16, 8, 8, c);
      sym(17, 7, 7, c);
    }
    if (look.mark === "目元のほくろ") px(17, 16, mole);
    if (look.mark === "口元のほくろ") px(14, 18, mole);
    if (look.mark === "しわ") {
      const c = doll ? "#9a8f80" : mix(S, "#8a4a38", 0.42);
      sym(16, 9, 9, c);
      sym(17, 8, 8, c);
      sym(16, 6, 7, c);
      hl(9, 9, 14, c);
    }
    if (look.mark === "ばんそうこう") {
      hl(16, 14, 17, "#e7c08f");
      hl(17, 14, 16, "#d8ab76");
      px(15, 16, "#f6e2c4");
      px(16, 16, "#f6e2c4");
    }
    if (look.mark === "きず") {
      const c = doll ? "#a8584c" : mix(S, "#8f3a32", 0.6);
      px(17, 15, c);
      px(16, 16, c);
      px(15, 17, c);
      px(15, 16, c);
    }
  }
  eyes(c0);
  if (look.old) oldBrow(c0);
  mouth(c0);
  beard(c0);
  talking(c0);
  glasses(c0);
}

/** 目。まばたき、うれしいとき、本を読むときは形を変える */
function eyes(c0: Canvas) {
  const { px, sym, look, o, on, Ss } = c0;
  if (!on("eyes")) return;
  const E = look.eyeColor;
  const Ed = shade(E, 0.5);
  const El = tint(E, 0.35);
  const lash = ["ぱっちり", "長いまつげ", "きらきら"].includes(look.eyes);
  const closed = look.eyes === "細目" || look.eyes === "にっこり";
  if (o.act === "held" && o.blink) {
    // もがく：ぎゅっとつぶった「> <」の目（笑うときと違い、ほおは赤くしない）
    sym(12, 7, 7, LINE);
    sym(13, 8, 9, LINE);
    sym(14, 7, 7, LINE);
    return;
  }
  if (o.act === "laugh") {
    // 笑う：ぎゅっとつぶった「> <」の目と、ほおの赤み
    sym(12, 7, 7, LINE);
    sym(13, 8, 9, LINE);
    sym(14, 7, 7, LINE);
    sym(15, 5, 6, "#f0a3a3");
    return;
  }
  if (o.act === "cheer" && !(o.blink && !closed)) {
    sym(13, 7, 9, LINE);
    sym(12, 8, 8, LINE);
    sym(14, 7, 7, LINE);
    sym(14, 9, 9, LINE);
    return;
  }
  if (!closed && (o.blink || o.act === "stretch")) {
    sym(14, 7, 9, LINE);
    if (lash) sym(13, 6, 6, LINE);
    return;
  }
  if (!closed && o.act === "read") {
    sym(13, 7, 9, LINE);
    sym(14, 7, 9, Ed);
    if (lash) sym(13, 6, 6, LINE);
    return;
  }
  {
    const eye = (rows: string[]) =>
      rows.forEach((r, j) => {
        [...r].forEach((ch, i) => {
          const c = { L: LINE, D: Ed, E, e: El, W: WHITE, s: Ss }[ch];
          if (!c) return;
          px(6 + i, 11 + j, c);
          px(17 - i, 11 + j, c);
        });
      });
    /** 光は左右とも左上に入れる */
    const shine = (y: number, lx: number) => {
      px(lx, y, WHITE);
      px(lx + 7, y, WHITE);
    };
    switch (look.eyes) {
      case "ぱっちり":
        eye(["....", "LLLL", ".DDD", ".EEE", ".eee"]);
        shine(13, 7);
        shine(15, 9);
        break;
      case "すっきり":
        eye(["....", ".LLL", ".DDD", ".EEE"]);
        shine(13, 7);
        break;
      case "つり目":
        // 上まぶたは1ドットだけ傾ける（2ドット下げるとにらんで見える）。光は傾きの線を消さない位置に入れる
        eye(["....", "LLL.", ".DDL", ".EEE", "..ee"]);
        shine(14, 7);
        break;
      case "たれ目":
        // 上まぶたを外側へふくらませて下げる（斜めの線だけだと「ハ」の字に見える）
        eye(["....", ".LLL", "LLDD", "LEEE", ".eee"]);
        shine(14, 7);
        break;
      case "ジト目":
        eye(["....", "ssss", "LLLL", ".DDD", ".EEE"]);
        shine(14, 7);
        break;
      case "細目":
        eye(["....", "....", "....", "LLLL"]);
        break;
      case "にっこり":
        eye(["....", "....", ".LL.", "L..L"]);
        break;
      case "つぶら":
        eye(["....", "....", ".LL.", ".LL."]);
        px(7, 13, WHITE);
        px(15, 13, WHITE);
        break;
      case "長いまつげ":
        eye(["L.L.", "LLLL", "LDDD", ".EEE", ".eee"]);
        shine(13, 7);
        shine(15, 9);
        break;
      case "きらきら":
        eye(["....", "LLLL", "LDDD", "LEEE", ".eee"]);
        shine(13, 7);
        shine(13, 8);
        shine(14, 7);
        shine(15, 9);
        break;
    }
  }
}

/** 前の版の眉（前髪の下に描く） */
function oldBrow(c0: Canvas) {
  const { sym, look, o, Hs, Hb } = c0;
  if (look.old === "男性" || o.act === "cheer" || o.act === "laugh" || o.act === "stretch") sym(10, 7, 9, Hb);
  else sym(10, 7, 8, Hs);
}

/** 口 */
function mouth(c0: Canvas) {
  const { px, hl, sym, look, part, doll, S, Ss } = c0;
  if (!part || part === "mouth") {
    const c = doll ? "#a8584c" : mix(S, "#9a3d3d", look.old === "女性" ? 0.45 : 0.55);
    switch (look.mouth) {
      case "小さく":
        hl(17, 11, 12, c);
        break;
      case "ほほえみ":
        sym(16, 10, 10, c);
        hl(17, 11, 12, c);
        break;
      case "笑う":
        hl(16, 10, 13, "#7a2c34");
        hl(16, 11, 12, WHITE);
        hl(17, 10, 13, "#7a2c34");
        hl(17, 11, 12, "#d8747c");
        hl(18, 11, 12, "#7a2c34");
        break;
      case "まっすぐ":
        hl(17, 10, 13, c);
        break;
      case "への字":
        hl(16, 11, 12, c);
        sym(17, 10, 10, c);
        break;
      case "ねこ口":
        // 鼻（x=12）の真下に、5ドットの小さな「ω」
        for (const x of [10, 12, 14]) px(x, 16, c);
        for (const x of [11, 13]) px(x, 17, c);
        break;
      case "ぽかん":
        hl(16, 11, 12, "#7a2c34");
        hl(17, 11, 12, "#b9555e");
        break;
    }
  }
  if (!doll) px(12, 15, Ss);
}

/** ひげ */
function beard(c0: Canvas) {
  const { hl, sym, vsym, look, part, doll, on, S, Hc, Hs } = c0;
  if (on("beard")) {
    switch (look.beard) {
      case "口ひげ":
        hl(16, 10, 13, Hc);
        sym(17, 9, 9, Hc);
        hl(16, 11, 12, Hs);
        break;
      case "ちょびひげ":
        hl(16, 11, 12, Hs);
        break;
      case "カイゼル":
        hl(16, 9, 14, Hc);
        sym(15, 8, 8, Hc);
        sym(14, 8, 8, Hs);
        hl(16, 11, 12, Hs);
        break;
      case "あごひげ":
        hl(18, 10, 13, Hc);
        hl(19, 9, 14, Hc);
        hl(20, 10, 13, Hs);
        break;
      case "やぎひげ":
        hl(18, 11, 12, Hc);
        hl(19, 10, 13, Hc);
        hl(20, 11, 12, Hc);
        hl(21, 11, 12, Hs);
        break;
      case "無精ひげ": {
        const c = mix(doll ? DOLL.skin : S, Hc, 0.35);
        sym(16, 9, 10, c);
        sym(17, 7, 9, c);
        hl(18, 8, 15, c);
        hl(19, 10, 13, c);
        break;
      }
      case "フルひげ":
        vsym(5, 14, 16, Hc);
        vsym(6, 15, 17, Hc);
        sym(16, 7, 10, Hc);
        sym(17, 6, 9, Hc);
        hl(16, 10, 13, Hc);
        hl(18, 7, 16, Hc);
        hl(19, 8, 15, Hc);
        hl(20, 10, 13, Hs);
        hl(17, 10, 13, part ? DOLL.skin : S);
        hl(17, 11, 12, doll ? "#a8584c" : mix(S, "#9a3d3d", 0.55));
        break;
    }
  }
}

/** メガネ */
function glasses(c0: Canvas) {
  const { px, hl, sym, vl, vsym, box, look, o, on } = c0;
  if (on("glasses")) {
    const F = look.glassesColor;
    switch (look.glasses) {
      case "四角":
        sym(11, 6, 10, F);
        sym(16, 6, 10, F);
        vsym(6, 12, 15, F);
        vsym(10, 12, 15, F);
        hl(13, 11, 12, F);
        if (look.old && !o.blink) px(8, 14, tint(look.eyeColor, 0.15));
        break;
      case "丸":
        sym(11, 7, 9, F);
        sym(16, 7, 9, F);
        vsym(6, 12, 15, F);
        vsym(10, 12, 15, F);
        hl(13, 11, 12, F);
        break;
      case "細ぶち": {
        const c = tint(F, 0.4);
        sym(12, 6, 10, c);
        sym(15, 7, 9, c);
        vsym(6, 13, 14, c);
        vsym(10, 13, 14, c);
        hl(13, 11, 12, c);
        break;
      }
      case "下ぶち":
        sym(16, 7, 9, F);
        vsym(6, 13, 15, F);
        vsym(10, 13, 15, F);
        hl(13, 11, 12, F);
        break;
      case "サングラス":
        for (let y = 12; y <= 14; y++) sym(y, 6, 10, shade(F, 0.35));
        sym(15, 7, 9, shade(F, 0.35));
        hl(12, 11, 12, shade(F, 0.35));
        sym(12, 7, 8, tint(F, 0.35));
        px(7, 13, tint(F, 0.2));
        px(16, 13, tint(F, 0.2));
        break;
      case "片めがね":
        hl(11, 14, 16, "#b98f3e");
        hl(16, 14, 16, "#b98f3e");
        vl(13, 12, 15, "#b98f3e");
        vl(17, 12, 15, "#b98f3e");
        px(18, 16, "#b98f3e");
        px(18, 17, "#d9b76a");
        px(18, 18, "#b98f3e");
        break;
      case "眼帯":
        box(13, 12, 17, 15, shade(F, 0.3));
        hl(16, 14, 16, shade(F, 0.3));
        px(18, 11, shade(F, 0.3));
        px(12, 11, shade(F, 0.3));
        hl(10, 9, 11, shade(F, 0.3));
        hl(9, 6, 8, shade(F, 0.3));
        break;
    }
  }
}

/** 話すときの口（ひげより手前に描く） */
function talking(c0: Canvas) {
  const { px, hl, look, o, S } = c0;
  const c = mix(S, "#9a3d3d", look.old === "女性" ? 0.45 : 0.55);
  if (o.mouth === 2 || o.act === "laugh") {
    hl(17, 10, 13, "#6e2a32");
    hl(18, 11, 12, "#d0717a");
  } else if (o.mouth === 1 || o.act === "cheer") {
    hl(17, 10, 13, c);
    px(10, 16, c);
    px(13, 16, c);
  }
}

/** 髪（正面） */
function hair(c0: Canvas) {
  const { at, px, hl, sym, vl, vsym, art, look, part, doll, on, st, S, Ss, Hc, Hs, Hh, shaved, A } = c0;
  if (on("style") || part === "bangs") {
    const hair = part !== "bangs";
    if (hair) {
      if (st === "坊主") {
        hl(3, 8, 15, shaved);
        hl(4, 6, 17, shaved);
        for (let y = 5; y <= 7; y++) hl(y, 5, 18, shaved);
        sym(8, 5, 6, shaved);
        sym(9, 5, 5, shaved);
        hl(4, 9, 11, mix(shaved, "#ffffff", 0.2));
      } else if (st === "スキンヘッド") {
        hl(4, 8, 10, doll ? "#f3f0ea" : tint(S, 0.45));
        px(7, 5, doll ? "#f3f0ea" : tint(S, 0.45));
        sym(7, 5, 5, Ss);
      } else if (st === "モヒカン") {
        for (let y = 4; y <= 9; y++) sym(y, y === 4 ? 6 : 5, y < 8 ? 8 : 6, mix(shaved, doll ? DOLL.skin : S, 0.35));
        hl(0, 10, 13, Hc);
        for (let y = 1; y <= 8; y++) hl(y, 9, 14, Hc);
        hl(9, 10, 13, Hs);
        hl(0, 10, 11, Hh);
        hl(2, 10, 11, Hh);
        vl(14, 2, 8, Hs);
      } else {
        // 頭頂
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
        if (st === "ツンツン") {
          art(3, 0, SPIKES, { h: Hc });
        }
        if (st === "おだんご") {
          hl(0, 10, 13, Hc);
          hl(1, 9, 14, Hc);
          px(10, 1, Hh);
          px(11, 0, Hh);
          hl(2, 9, 14, Hs);
        }
        if (st === "ツインおだんご") {
          art(2, 0, BUN, { h: Hc, H: Hh, s: Hs }, true);
        }
        if (st === "パーマ") {
          art(3, 0, CURLS, { h: Hc });
        }
        if (st === "リーゼント") {
          art(
            3,
            0,
            [
              "....hhhhhhhhhhhh..",
              "..hhhhhhhhhhhhhhhh",
              "..hhhhhhhhhhhhhhhh",
              "..hhhhhhhhhhhhhhhh",
              "..hhhhhhhhhhhhhhhh",
              ".hhhhhhhhhhhhhhhh.",
            ],
            { h: Hc },
          );
          hl(1, 8, 14, Hh);
          hl(2, 14, 16, Hh);
          hl(6, 6, 18, Hs);
          hl(7, 7, 17, Hs);
        }
        // 髪のつや
        if (st === "アフロ") {
          for (const [x, y] of [
            [6, 2],
            [11, 1],
            [16, 3],
            [4, 6],
            [9, 4],
            [19, 7],
            [13, 5],
            [2, 10],
            [21, 11],
          ] as const) {
            px(x, y, Hh);
            px(x + 1, y + 1, Hs);
          }
        } else if (st === "パーマ") {
          for (const [x, y] of [
            [6, 3],
            [10, 2],
            [15, 3],
            [8, 5],
            [13, 5],
            [17, 6],
          ] as const) {
            hl(y, x, x + 1, Hh);
            px(x + 2, y + 1, Hs);
            px(x - 1, y + 1, Hs);
          }
        } else if (st === "オールバック") {
          for (const x of [7, 10, 13, 16]) vl(x, 3, 7, Hs);
          for (const x of [8, 11, 14]) vl(x, 3, 5, Hh);
        } else if (st !== "リーゼント") {
          hl(5, 6, 8, Hh);
          hl(4, 9, 10, Hh);
          hl(4, 14, 15, Hh);
          hl(5, 16, 17, Hh);
          sym(7, 4, 4, Hs);
          sym(6, 4, 4, Hs);
        }
      }
    }
    // 前髪
    const bangs = NO_BANGS.has(st) ? [] : (BANG[look.bangs] ?? []);
    const side = (y0: number, y1: number, x0: number, x1: number) => {
      if (!hair) return;
      for (let y = y0; y <= y1; y++) sym(y, x0, x1, Hc);
      vsym(x1, y0 + 1, y1, Hs);
    };
    const s2 = (y: number, x0: number, x1: number, c: string) => hair && sym(y, x0, x1, c);
    switch (st) {
      case "ロング":
        side(8, 26, 3, 5);
        s2(27, 4, 5, Hs);
        s2(28, 4, 4, Hs);
        break;
      case "ミディアム":
        // 肩にかかる長さ。毛先は内側へ流す
        side(8, 20, 3, 5);
        s2(21, 3, 6, Hc);
        s2(22, 4, 6, Hc);
        s2(21, 5, 5, Hs);
        s2(23, 5, 6, Hs);
        break;
      case "ウェーブ":
        if (hair)
          for (let y = 8; y <= 28; y++) {
            const k = y % 4 < 2 ? 0 : 1;
            sym(y, 2 + k, 5, Hc);
            sym(y, 5, 5, Hs);
            if (y > 14 && y % 4 === 1) sym(y, 3, 3, Hh);
            if (y > 14 && y % 4 === 3) sym(y, 4, 4, Hs);
          }
        break;
      case "姫カット":
        side(8, 26, 3, 5);
        if (hair) {
          for (let y = 9; y <= 17; y++) sym(y, 4, 6, Hc);
          sym(18, 4, 6, Hs);
          vsym(6, 10, 17, Hs);
        }
        s2(27, 4, 5, Hs);
        break;
      case "三つ編み":
        side(8, 14, 4, 5);
        if (hair) {
          for (let y = 15; y <= 26; y++) {
            const k = y % 3;
            sym(y, 3, 5, Hc);
            if (k === 0) sym(y, 4, 4, Hs);
            if (k === 1) {
              sym(y, 3, 3, Hs);
              sym(y, 5, 5, Hh);
            }
            if (k === 2) sym(y, 5, 5, Hs);
          }
          sym(27, 3, 5, A);
          sym(28, 3, 5, Hc);
          sym(29, 4, 4, Hs);
        }
        break;
      case "サイドテール":
        side(8, 13, 4, 5);
        if (hair) {
          hl(14, 3, 5, Hc);
          hl(15, 2, 5, A);
          for (let y = 16; y <= 27; y++) hl(y, y > 24 ? 3 : 2, y > 22 ? 5 : 6, y % 5 === 0 ? Hs : Hc);
          vl(6, 17, 22, Hs);
          hl(28, 4, 5, Hs);
          hl(18, 3, 4, Hh);
        }
        break;
      case "ひとつ結び":
        side(8, 13, 4, 5);
        if (hair) {
          hl(20, 16, 18, A);
          for (let y = 21; y <= 27; y++) hl(y, 16, y > 25 ? 17 : 18, y % 4 === 0 ? Hs : Hc);
          px(17, 28, Hs);
        }
        break;
      case "ツインおだんご":
      case "ポニーテール":
      case "おだんご":
        side(8, 13, 4, 5);
        s2(14, 5, 5, Hs);
        s2(15, 5, 5, Hs);
        break;
      case "ツインテール":
        side(8, 13, 4, 5);
        break;
      case "ボブ":
        side(8, 17, 3, 5);
        s2(18, 4, 6, Hc);
        s2(19, 5, 6, Hs);
        break;
      case "外はねボブ":
        side(8, 16, 3, 5);
        s2(17, 2, 4, Hc);
        s2(18, 1, 3, Hc);
        s2(19, 1, 2, Hs);
        s2(16, 2, 2, Hc);
        break;
      case "ショート":
        side(8, 15, 4, 5);
        s2(16, 5, 5, Hs);
        break;
      case "ウルフ":
        side(8, 16, 4, 5);
        s2(17, 5, 5, Hs);
        break;
      case "マッシュ":
        side(8, 13, 4, 5);
        s2(14, 5, 5, Hs);
        break;
      case "センター分け":
        side(8, 14, 4, 5);
        break;
      case "七三分け":
        side(8, 12, 4, 5);
        break;
      case "短髪":
      case "ツンツン":
        side(8, 10, 4, 4);
        break;
      case "オールバック":
        side(8, 11, 4, 4);
        s2(8, 5, 5, Hc);
        break;
      case "リーゼント":
        side(8, 13, 4, 5);
        break;
      case "ツーブロック":
        if (hair) {
          for (let y = 6; y <= 12; y++) sym(y, 4, y > 8 ? 4 : 5, shaved);
          sym(9, 5, 5, shaved);
        }
        break;
      case "パーマ":
        if (hair)
          for (let y = 8; y <= 15; y++) {
            sym(y, y % 3 === 0 ? 4 : 3, 5, Hc);
            sym(y, y % 3 === 1 ? 4 : 5, 5, Hs);
          }
        s2(16, 4, 5, Hs);
        break;
      case "アフロ":
        if (hair)
          for (let y = 8; y <= 14; y++) {
            sym(y, 1, y > 12 ? 4 : 5, Hc);
            if (y % 3 === 0) sym(y, 3, 3, Hs);
            if (y % 3 === 1) sym(y, 5, 5, Hs);
          }
        break;
    }
    for (let j = 0; j < bangs.length; j++) for (let i = 0; i < 14; i++) if (bangs[j]?.[i] === "h") px(5 + i, 8 + j, Hc);
    for (let j = 0; j < bangs.length; j++)
      for (let i = 0; i < 14; i++) {
        const x = 5 + i;
        const y = 8 + j;
        if (at(x, y) === Hc && bangs[j]?.[i] === "h" && bangs[j + 1]?.[i] !== "h") {
          px(x, y, Hs);
          if (at(x, y + 1) === S) px(x, y + 1, Ss);
        }
      }
    if (hair && st === "ツインテール") {
      for (let y = 6; y <= 22; y++) {
        const w = y < 8 || y > 19 ? 1 : 2;
        sym(y, 3 - w, 3, y % 5 === 0 ? Hs : Hc);
      }
      sym(23, 2, 2, Hs);
      sym(6, 3, 4, A);
    }
  }
}

/** 眉（前髪より手前に描き、選んだ形が隠れないようにする） */
function brow(c0: Canvas) {
  const { sym, look, on, Hs, Hb } = c0;
  if (on("brow") && !look.old) {
    switch (look.brow) {
      case "ほそめ":
        sym(10, 7, 8, Hs);
        break;
      case "ふつう":
        sym(10, 7, 9, Hb);
        break;
      case "太め":
        sym(9, 6, 9, Hb);
        sym(10, 6, 9, Hb);
        break;
      case "きりっと":
        sym(9, 6, 7, Hb);
        sym(10, 8, 9, Hb);
        break;
      case "困り":
        sym(10, 6, 7, Hb);
        sym(9, 8, 9, Hb);
        break;
      case "まっすぐ":
        sym(10, 6, 9, Hb);
        break;
    }
  }
}

/** 耳まわりの小物 */
function earWear(c0: Canvas) {
  const { px, hl, sym, vl, box, look, o, on } = c0;
  const N = look.neckColor;
  const Ns = shade(N, 0.28);
  if (on("neck")) {
    if (look.neck === "ピアス" && !o.back) {
      sym(15, 4, 4, N);
      sym(16, 4, 4, tint(N, 0.45));
    }
    if (look.neck === "ヘッドセット" && o.back) {
      box(19, 11, 20, 14, N);
      vl(20, 12, 13, Ns);
    } else if (look.neck === "ヘッドセット") {
      box(3, 11, 4, 14, N);
      vl(3, 12, 13, Ns);
      px(4, 15, Ns);
      px(5, 16, Ns);
      hl(17, 6, 8, Ns);
      px(8, 17, N);
      px(9, 17, N);
    }
  }
}

/** 頭の小物 */
function headWear(c0: Canvas) {
  const { px, hl, sym, vl, vsym, box, art, look, o, on, Hc } = c0;
  if (on("head")) {
    const C = look.headColor;
    const Cs = shade(C, 0.28);
    const Cd = shade(C, 0.45);
    const Ch = tint(C, 0.3);
    const clear = (y1: number) => {
      for (let y = -PAD_TOP; y <= y1; y++) hl(y, -PAD, 23 + PAD, null);
    };
    switch (look.head) {
      case "キャップ":
        clear(7);
        hl(1, 8, 15, C);
        hl(2, 6, 17, C);
        hl(3, 5, 18, C);
        for (let y = 4; y <= 7; y++) hl(y, 4, 19, C);
        hl(2, 8, 10, Ch);
        hl(3, 7, 8, Ch);
        if (o.back) {
          hl(8, 4, 19, Cs);
          hl(7, 10, 13, Hc);
          hl(8, 10, 13, Cd);
          break;
        }
        box(11, 4, 12, 5, WHITE);
        hl(7, 3, 20, Cs);
        hl(8, 3, 20, Cd);
        break;
      case "ニット帽":
        clear(7);
        hl(0, 10, 13, Ch);
        hl(1, 8, 15, C);
        hl(2, 6, 17, C);
        hl(3, 5, 18, C);
        for (let y = 4; y <= 5; y++) hl(y, 4, 19, C);
        for (let x = 3; x <= 20; x++) vl(x, 6, 8, x % 2 ? Cs : C);
        hl(6, 3, 20, Ch);
        break;
      case "ベレー帽":
        clear(4);
        px(13, 0, Cs);
        hl(1, 8, 18, C);
        hl(2, 5, 20, C);
        hl(3, 3, 21, C);
        hl(4, 3, 21, C);
        hl(5, 4, 20, Cs);
        hl(6, 5, 18, Cd);
        hl(2, 8, 11, Ch);
        break;
      case "ハット":
        clear(5);
        hl(0, 8, 15, C);
        hl(1, 7, 16, C);
        for (let y = 2; y <= 4; y++) hl(y, 6, 17, C);
        hl(0, 11, 12, Cs);
        hl(5, 6, 17, Cd);
        hl(1, 8, 9, Ch);
        hl(6, 1, 22, C);
        hl(7, 2, 21, Cs);
        break;
      case "麦わら帽子": {
        clear(5);
        hl(0, 8, 15, C);
        hl(1, 7, 16, C);
        for (let y = 2; y <= 4; y++) hl(y, 6, 17, C);
        for (let y = 1; y <= 3; y++) for (let x = 7; x <= 16; x++) if ((x + y) % 3 === 0) px(x, y, Cs);
        hl(5, 6, 17, "#b4483f");
        hl(6, 0, 23, C);
        hl(7, 0, 23, C);
        for (let x = 0; x <= 23; x += 3) px(x, 6, Cs);
        hl(8, 2, 21, Cs);
        break;
      }
      case "ヘルメット":
        clear(6);
        hl(0, 9, 14, C);
        hl(1, 7, 16, C);
        hl(2, 5, 18, C);
        for (let y = 3; y <= 6; y++) hl(y, 4, 19, C);
        for (let y = 0; y <= 5; y++) hl(y, 11, 12, Ch);
        vl(7, 2, 5, Cs);
        vl(16, 2, 5, Cs);
        hl(7, 3, 20, Cs);
        if (!o.back) vsym(4, 8, 15, "#4c4c54");
        break;
      case "バンダナ":
        clear(4);
        hl(2, 8, 15, C);
        hl(3, 6, 17, C);
        hl(4, 5, 18, C);
        for (let y = 5; y <= 7; y++) hl(y, 4, 19, C);
        for (const [x, y] of [
          [8, 4],
          [12, 3],
          [15, 5],
          [6, 6],
          [10, 6],
          [18, 6],
        ] as const)
          px(x, y, WHITE);
        hl(8, 4, 19, Cs);
        if (o.back) {
          hl(9, 10, 13, C);
          hl(10, 11, 12, C);
          px(11, 11, Cs);
          break;
        }
        px(20, 8, C);
        px(21, 9, C);
        px(21, 10, Cs);
        break;
      case "はちまき":
        hl(7, 4, 19, C);
        hl(8, 4, 19, C);
        hl(8, 4, 19, Cs);
        if (o.back) {
          box(11, 7, 12, 9, Cs);
          for (const y of [9, 10, 11, 12]) sym(y, 10, 10, C);
          break;
        }
        hl(7, 10, 13, Ch);
        px(20, 7, C);
        px(21, 8, C);
        px(21, 9, C);
        px(22, 10, Cs);
        px(20, 9, Cs);
        px(20, 10, C);
        break;
      case "ヘッドホン":
        hl(1, 8, 15, C);
        sym(2, 5, 7, C);
        sym(3, 4, 5, C);
        vsym(3, 4, 9, C);
        box(2, 10, 4, 15, C);
        box(19, 10, 21, 15, C);
        vsym(2, 11, 14, Cs);
        vsym(4, 10, 15, Cd);
        hl(1, 9, 11, Ch);
        break;
      case "カチューシャ":
        hl(2, 9, 14, C);
        sym(3, 7, 8, C);
        sym(4, 5, 6, C);
        vsym(4, 5, 8, C);
        hl(3, 9, 14, Cs);
        hl(2, 10, 11, Ch);
        break;
      case "リボン":
        art(o.back ? 3 : 14, 0, ["cc...cc", "ccc.ccc", "cCsosCc", "ccc.ccc", "cc...cc"], {
          c: C,
          C: Ch,
          s: Cs,
          o: Cd,
          ".": Cs,
        });
        break;
      case "花":
        if (o.back) break;
        art(14, 3, [".c.c.", "ccccc", ".cyc.", "ccccc", ".c.c."], { c: C, y: "#f0c64e" });
        break;
      case SMALL_PIN:
        if (o.back) break;
        px(16, 8, C);
        px(17, 8, tint(C, 0.3));
        break;
      case "ヘアピン":
        if (o.back) break;
        hl(8, 15, 17, C);
        px(15, 7, Ch);
        px(17, 9, Cs);
        px(17, 7, C);
        px(15, 9, C);
        px(16, 8, Ch);
        break;
      case "ねこ耳":
        art(3, 0, [".h....", ".hh...", "hphh..", "hpphh.", "hhhhhh"], { h: C, p: o.back ? Cs : "#e6a0a8" }, true);
        break;
      case "いぬ耳":
        // 頭の上から横に垂れる
        art(
          0,
          0,
          [
            "....hh...",
            "...hhhh..",
            "..hhhhhd.",
            ".hhhhhd..",
            ".hHhhd...",
            "hhHhd....",
            "hhHhd....",
            "hhhhd....",
            "hhhhd....",
            "shhsd....",
            ".ss......",
          ],
          { h: C, H: Ch, s: Cs, d: Cd },
          true,
        );
        break;
      case "うさ耳":
        art(
          5,
          -3,
          [".hh..", "hpph.", "hpph.", "hpph.", "hpphh", ".hpph", ".hpph", ".hhhs", "..ss."],
          { h: C, p: o.back ? Cs : "#e6a0a8", s: Cs },
          true,
        );
        break;
      case "王冠":
        art(8, 0, ["c..cc..c", "cc.cc.cc", "cccccccc", "crcbbcrc"], {
          c: C,
          r: "#c4505e",
          b: "#3f6fae",
        });
        break;
    }
  }
}

/** 後ろ姿で、耳と首すじが見える髪型 */
const SHORT = new Set([
  "短髪",
  "七三分け",
  "センター分け",
  "マッシュ",
  "ポニーテール",
  "おだんご",
  "ツインテール",
  "ショート",
  "三つ編み",
  "サイドテール",
  "ひとつ結び",
  "ツインおだんご",
  "ツンツン",
  "ツーブロック",
  "オールバック",
  "リーゼント",
]);

/** 髪（後ろ姿） */
function hairBack(c0: Canvas) {
  const { px, hl, sym, vl, art, look, st, S, Ss, Hc, Hs, Hh, shaved, A } = c0;
  const ears = () => {
    for (const x of [4, 19]) {
      px(x, 13, S);
      px(x, 12, Ss);
    }
  };
  const nape = () => {
    hl(19, 9, 14, Ss);
    hl(20, 10, 13, Ss);
  };
  if (st === "スキンヘッド" || st === "坊主" || st === "モヒカン") {
    ears();
    nape();
    const c = st === "スキンヘッド" ? S : st === "坊主" ? shaved : mix(shaved, S, 0.35);
    hl(3, 8, 15, c);
    hl(4, 6, 17, c);
    for (let y = 5; y <= 15; y++) hl(y, 5, 18, c);
    hl(16, 5, 18, st === "スキンヘッド" ? S : mix(c, S, 0.5));
    hl(17, 6, 17, st === "スキンヘッド" ? S : Ss);
    hl(18, 7, 16, Ss);
    if (st === "スキンヘッド") hl(5, 8, 10, tint(S, 0.45));
    if (st === "モヒカン") {
      hl(0, 10, 13, Hc);
      for (let y = 1; y <= 15; y++) hl(y, 9, 14, Hc);
      hl(16, 10, 13, Hs);
      vl(14, 2, 15, Hs);
      hl(0, 10, 11, Hh);
    }
    return;
  }
  if (SHORT.has(st)) {
    ears();
    nape();
  }
  hl(2, 8, 15, Hc);
  hl(3, 6, 17, Hc);
  hl(4, 5, 18, Hc);
  for (let y = 5; y <= 16; y++) hl(y, 4, 19, Hc);
  hl(17, 5, 18, Hc);
  hl(18, 6, 17, Hs);
  switch (st) {
    case "短髪":
      px(8, 1, Hc);
      px(11, 1, Hc);
      px(15, 1, Hc);
      hl(2, 7, 16, Hc);
      hl(16, 5, 18, Hs);
      hl(17, 6, 17, Hs);
      hl(18, 6, 17, null);
      break;
    case "ツンツン":
      art(3, 0, SPIKES, { h: Hc });
      for (const x of [5, 8, 11, 14, 17]) px(x, 18, Hc);
      break;
    case "ツーブロック":
      for (let y = 11; y <= 16; y++) hl(y, y > 15 ? 5 : 4, y > 15 ? 18 : 19, shaved);
      hl(17, 6, 17, mix(shaved, S, 0.4));
      hl(18, 7, 16, Ss);
      hl(10, 4, 19, Hs);
      break;
    case "リーゼント":
      hl(0, 7, 16, Hc);
      hl(1, 6, 17, Hc);
      hl(2, 6, 17, Hc);
      vl(11, 9, 17, Hs);
      break;
    case "ウルフ":
      px(7, 1, Hc);
      px(10, 1, Hc);
      px(14, 1, Hc);
      for (let y = 17; y <= 21; y++) hl(y, 5, 18, Hc);
      for (const x of [6, 9, 12, 15, 17]) px(x, 22, Hs);
      break;
    case "ロング":
    case "姫カット":
      for (let y = 8; y <= 28; y++) hl(y, y > 20 ? 4 : 3, y > 20 ? 19 : 20, Hc);
      if (st === "姫カット") hl(29, 4, 19, Hs);
      else hl(29, 5, 18, Hs);
      for (const x of [7, 11, 12, 16]) vl(x, 18, 28, Hs);
      break;
    case "ミディアム":
      for (let y = 8; y <= 22; y++) hl(y, y > 20 ? 4 : 3, y > 20 ? 19 : 20, Hc);
      hl(23, 5, 18, Hs);
      for (const x of [7, 11, 12, 16]) vl(x, 17, 22, Hs);
      break;
    case "ウェーブ":
      for (let y = 8; y <= 28; y++) {
        const k = y % 4 < 2 ? 0 : 1;
        hl(y, 2 + k, 21 - k, Hc);
        if (y > 12) for (const x of [6, 10, 14, 18]) px(x + k, y, Hs);
        if (y > 12 && y % 4 === 1) for (const x of [4, 12, 19]) px(x, y, Hh);
      }
      hl(29, 4, 19, Hs);
      break;
    case "ボブ":
    case "外はねボブ":
      for (let y = 8; y <= 18; y++) hl(y, 3, 20, Hc);
      hl(19, 4, 19, Hs);
      if (st === "外はねボブ") {
        sym(17, 2, 3, Hc);
        sym(18, 1, 3, Hc);
        sym(19, 1, 2, Hs);
      }
      break;
    case "ショート":
      for (let y = 8; y <= 17; y++) hl(y, 4, 19, Hc);
      hl(18, 5, 18, Hs);
      break;
    case "パーマ":
      art(3, 0, CURLS, { h: Hc });
      for (let y = 6; y <= 16; y++) hl(y, y % 3 === 0 ? 4 : 3, y % 3 === 0 ? 19 : 20, Hc);
      hl(17, 4, 19, Hc);
      hl(18, 5, 18, Hs);
      for (const [x, y] of [
        [6, 8],
        [12, 7],
        [17, 9],
        [8, 12],
        [14, 12],
        [5, 14],
        [11, 15],
        [17, 14],
      ] as const) {
        hl(y, x, x + 1, Hh);
        px(x + 2, y + 1, Hs);
        px(x - 1, y + 1, Hs);
      }
      return;
    case "アフロ":
      for (const [y, a, b] of AFRO) hl(y, a, b, Hc);
      hl(16, 4, 19, Hc);
      hl(17, 5, 18, Hs);
      for (const [x, y] of [
        [6, 2],
        [11, 1],
        [16, 3],
        [3, 6],
        [9, 5],
        [19, 7],
        [13, 8],
        [5, 11],
        [10, 13],
        [17, 12],
      ] as const) {
        px(x, y, Hh);
        px(x + 1, y + 1, Hs);
      }
      return;
    case "ポニーテール":
      hl(7, 10, 13, A);
      for (let y = 8; y <= 21; y++) hl(y, y > 18 ? 11 : 10, y > 18 ? 12 : 13, y % 4 === 0 ? Hs : Hc);
      px(11, 22, Hs);
      break;
    case "ひとつ結び":
      hl(18, 10, 13, A);
      for (let y = 19; y <= 27; y++) hl(y, y > 24 ? 11 : 10, y > 24 ? 12 : 13, y % 4 === 0 ? Hs : Hc);
      px(11, 28, Hs);
      break;
    case "サイドテール":
      hl(15, 18, 21, A);
      for (let y = 16; y <= 27; y++) hl(y, y > 22 ? 18 : 17, y > 24 ? 20 : 21, y % 5 === 0 ? Hs : Hc);
      hl(28, 18, 19, Hs);
      break;
    case "三つ編み":
      vl(11, 4, 17, Hs);
      for (let y = 15; y <= 26; y++) {
        sym(y, 3, 5, Hc);
        sym(y, y % 3 === 0 ? 4 : y % 3 === 1 ? 3 : 5, y % 3 === 0 ? 4 : y % 3 === 1 ? 3 : 5, Hs);
      }
      sym(27, 3, 5, A);
      sym(28, 3, 5, Hc);
      sym(29, 4, 4, Hs);
      break;
    case "おだんご":
      hl(0, 10, 13, Hc);
      hl(1, 9, 14, Hc);
      hl(2, 9, 14, Hs);
      break;
    case "ツインおだんご":
      vl(11, 4, 17, Hs);
      art(2, 0, BUN, { h: Hc, H: Hh, s: Hs }, true);
      break;
    case "ツインテール":
      for (let y = 6; y <= 22; y++) {
        const w = y < 8 || y > 19 ? 1 : 2;
        sym(y, 3 - w, 3, y % 5 === 0 ? Hs : Hc);
      }
      sym(6, 3, 4, look.accent);
      break;
  }
  hl(4, 8, 12, Hh);
  hl(5, 6, 8, Hh);
  hl(5, 15, 17, Hh);
  if (st === "ツーブロック") return;
  for (const x of [8, 12, 15]) vl(x, 8, 14, Hs);
}

/** 上げた腕（髪より手前に描く） */
function arms(c0: Canvas) {
  const { hl, vl, look, o, S, Ss, O, A } = c0;
  const f = o.frame ?? 0;
  const sleeve =
    look.outfit === "ベスト" ? SHIRT : look.outfit === "エプロン" || look.outfit === "オーバーオール" ? A : O;
  // 半そでは、ひじから先を肌にする
  const short = ["ポロシャツ", "Tシャツ", "アロハ"].includes(look.outfit);
  if (o.act === "stretch" || o.act === "cheer") {
    const u = o.act === "cheer" && f ? 1 : 0;
    for (let y = 6 + u; y <= 22; y++) {
      const c = short && y < 16 ? S : sleeve;
      hl(y, 4, 5, c);
      hl(y, 18, 19, c);
      vl(4, y < 8 + u ? 99 : y, y, short && y < 16 ? Ss : shade(sleeve, 0.25));
      vl(19, y < 8 + u ? 99 : y, y, short && y < 16 ? Ss : shade(sleeve, 0.25));
    }
    for (const y of [4 + u, 5 + u]) {
      hl(y, 4, 5, S);
      hl(y, 18, 19, S);
    }
  } else if (o.act === "held") {
    // つかまれてバタバタする：左右の腕を横に開き、交互に上下させる。高さは手先の位置（肩は 22）
    const hand = [16, 20, 26, 20];
    const limb = (side: 0 | 1, tip: number) => {
      for (let i = 0; i <= 6; i++) {
        const y = Math.round(22 + ((tip - 22) * i) / 6);
        const x = 5 - i;
        const c = i >= 5 ? S : short && i >= 2 ? S : sleeve;
        const d = i >= 5 || (short && i >= 2) ? Ss : shade(sleeve, 0.25);
        const X = side ? 23 - x : x;
        vl(X, y, y + 1, c);
        vl(X, y + 2, y + 2, d);
      }
    };
    limb(0, hand[f % 4] ?? 20);
    limb(1, hand[(f + 2) % 4] ?? 20);
  } else if (o.act === "drink") {
    const s = f ? 1 : 0;
    for (let y = 20; y <= 23; y++) hl(y, 5, 6, short ? S : sleeve);
    for (let y = 14 - s; y <= 18 - s; y++) hl(y, 1, 4, "#f4f1ea");
    hl(14 - s, 1, 4, "#7a5236");
    vl(0, 15 - s, 17 - s, "#f4f1ea");
    hl(18 - s, 4, 6, S);
    hl(19 - s, 5, 6, Ss);
  } else if (o.act === "think") {
    for (let y = 20; y <= 23; y++) hl(y, 6, 7, short ? S : sleeve);
    hl(19, 7, 9, Ss);
    hl(18, 8, 9, S);
  }
}

/** 外側に輪郭線を付ける（隣の色を暗くした色。人形は薄い灰色） */
function outline(c0: Canvas): Grid {
  const grey = new Set<string>(Object.values(DOLL));
  const { G } = c0;
  return G.map((row, y) =>
    row.map((c, x) => {
      if (c) return c;
      const nb = [G[y - 1]?.[x], G[y + 1]?.[x], row[x - 1], row[x + 1]].filter(Boolean) as string[];
      const n = (c0.doll && nb.find((v) => !grey.has(v))) || nb[0];
      if (!n) return null;
      return c0.doll && grey.has(n) ? DOLL.line : mix(n, "#1a1016", 0.62);
    }),
  );
}

/** パーツと色の組み合わせから、28×44（まわりの余白を含む）の色の並びを作る */
export function paintLook(look: LookParts, pose: PaintPose = {}): Grid {
  const c = canvas(look, pose);
  if (!pose.back) backHair(c);
  if (!pose.bust) legs(c);
  body(c);
  neckWear(c);
  if (pose.act === "held") {
    // つままれて、とがった襟首（HELD_AT がつまむ点）
    const w = look.outfit;
    const cloth = w === "ベスト" ? SHIRT : w === "エプロン" || w === "オーバーオール" ? c.A : c.O;
    c.hl(21, 16, 18, cloth);
    c.hl(20, 17, 19, cloth);
    c.hl(19, 18, 20, cloth);
    c.hl(18, 19, 20, shade(cloth, 0.25));
  }
  if (!pose.bust) hands(c);
  if (pose.back) {
    hairBack(c);
    if (look.glasses === "眼帯") c.hl(10, 4, 19, shade(look.glassesColor, 0.3));
  } else {
    face(c);
    hair(c);
    brow(c);
  }
  earWear(c);
  headWear(c);
  if (!pose.back) arms(c);
  return outline(c);
}

/** パーツ単体の絵：灰色の人形に、そのパーツだけを色を付けて描く */
export function paintPart(look: LookParts, part: PartKey): Grid {
  const c = canvas(look, { bust: false }, part);
  backHair(c);
  legs(c);
  body(c);
  neckWear(c);
  face(c);
  hair(c);
  brow(c);
  earWear(c);
  headWear(c);
  return outline(c);
}

/** 見た目の正面の絵（[y][x]、24×40。色がない点は null）。full は全身、なければ胸まで */
export const spritePixels = (look: LookParts, full = false): Grid =>
  paintLook(look, { act: "stand", bust: !full })
    .slice(PAD_TOP - headroom(look), PAD_TOP + SPRITE_H)
    .map((row) => row.slice(PAD, PAD + SPRITE_W));

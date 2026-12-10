// 見た目のパーツを増やす見本：24×40ドットの正面を、パーツごとに描く。
// いまの描き方（packages/shared/src/look.ts の spritePixels）の部品と寸法をそのまま使い、選択肢を足した。
// part を渡すと、そのパーツだけに色を付け、体は灰色の人形で描く（選択肢に出すパーツ単体の絵）。
import { BANGS, mix, shade, tint } from "../../packages/shared/src/look.ts";

export interface Look {
  skin: string;
  eyes: string;
  eyeColor: string;
  brow: string;
  mouth: string;
  mark: string;
  beard: string;
  style: string;
  bangs: string;
  hair: string;
  outfit: string;
  outfitColor: string;
  accent: string;
  bottom: string;
  bottomColor: string;
  glasses: string;
  glassesColor: string;
  head: string;
  headColor: string;
  neck: string;
  neckColor: string;
}
export type Part =
  | "eyes"
  | "brow"
  | "mouth"
  | "mark"
  | "beard"
  | "style"
  | "bangs"
  | "outfit"
  | "bottom"
  | "glasses"
  | "head"
  | "neck";

export const PARTS: Record<Part, string[]> = {
  eyes: ["ぱっちり", "すっきり", "つり目", "たれ目", "ジト目", "細目", "にっこり", "つぶら", "長いまつげ", "きらきら"],
  brow: ["ほそめ", "ふつう", "太め", "きりっと", "困り", "まっすぐ", "なし"],
  mouth: ["小さく", "ほほえみ", "笑う", "まっすぐ", "への字", "ねこ口", "ぽかん"],
  mark: ["なし", "ほお紅", "そばかす", "目元のほくろ", "口元のほくろ", "しわ", "ばんそうこう", "きず"],
  beard: ["なし", "口ひげ", "ちょびひげ", "カイゼル", "あごひげ", "やぎひげ", "無精ひげ", "フルひげ"],
  style: [
    "ロング",
    "ウェーブ",
    "姫カット",
    "三つ編み",
    "ポニーテール",
    "サイドテール",
    "ツインテール",
    "ひとつ結び",
    "おだんご",
    "ツインおだんご",
    "ボブ",
    "外はねボブ",
    "ショート",
    "ウルフ",
    "マッシュ",
    "センター分け",
    "七三分け",
    "短髪",
    "ツンツン",
    "ツーブロック",
    "オールバック",
    "リーゼント",
    "パーマ",
    "アフロ",
    "モヒカン",
    "坊主",
    "スキンヘッド",
  ],
  bangs: [
    "ふんわり",
    "ぱっつん",
    "ななめ",
    "まんなか分け",
    "センター分け",
    "七三",
    "重め",
    "すき",
    "短め",
    "M字",
    "両わき長め",
    "片目かくれ",
    "なし",
  ],
  outfit: [
    "スーツ",
    "タキシード",
    "ベスト",
    "ジャケット",
    "シャツ",
    "ブラウス",
    "ポロシャツ",
    "カーディガン",
    "タートルネック",
    "パーカー",
    "Tシャツ",
    "ボーダー",
    "アロハ",
    "ジャージ",
    "作業着",
    "白衣",
    "エプロン",
    "オーバーオール",
    "ワンピース",
    "和服",
  ],
  bottom: ["ズボン", "ハーフパンツ", "スカート", "ロングスカート"],
  glasses: ["なし", "四角", "丸", "細ぶち", "下ぶち", "サングラス", "片めがね", "眼帯"],
  head: [
    "なし",
    "キャップ",
    "ニット帽",
    "ベレー帽",
    "ハット",
    "麦わら帽子",
    "ヘルメット",
    "バンダナ",
    "はちまき",
    "ヘッドホン",
    "カチューシャ",
    "リボン",
    "花",
    "ヘアピン",
    "ねこ耳",
    "王冠",
  ],
  neck: ["なし", "社員証", "名札", "マフラー", "ネックレス", "ピアス", "ヘッドセット"],
};

/** 前髪を付けられない髪型 */
export const NO_BANGS = new Set(["オールバック", "リーゼント", "モヒカン", "坊主", "スキンヘッド"]);
/** 下に着るものを選べない服（服が足元まである） */
export const NO_BOTTOM = new Set(["ワンピース", "和服", "オーバーオール"]);

const BANG: Record<string, string[]> = {
  ふんわり: BANGS.soft,
  ぱっつん: BANGS.blunt,
  ななめ: BANGS.side,
  まんなか分け: BANGS.center,
  センター分け: BANGS.cpart,
  七三: BANGS.part73,
  重め: BANGS.mash,
  すき: BANGS.wolf,
  短め: BANGS.crop,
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
  なし: [],
} as Record<string, string[]>;

// 灰色の人形の色
const M = { skin: "#dedad2", skinS: "#d0cbc1", cloth: "#eceae4", clothS: "#e0ddd5", line: "#bdb8ad" };
export const W = 24;
export const H = 40;
export type Grid = (string | null)[][];

export function paint(look: Look, part?: Part): Grid {
  const G: Grid = Array.from({ length: H }, () => Array<string | null>(W).fill(null));
  const at = (x: number, y: number) => G[y]?.[x] ?? null;
  const px = (x: number, y: number, c: string | null) => {
    const row = G[y];
    if (row && x >= 0 && x < W) row[x] = c;
  };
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
  const box = (x0: number, y0: number, x1: number, y1: number, c: string) => {
    for (let y = y0; y <= y1; y++) hl(y, x0, x1, c);
  };
  /** 文字の並びで描く。flip は左右反対にも描く */
  const art = (x0: number, y0: number, rows: string[], col: Record<string, string>, flip = false) => {
    rows.forEach((r, j) => {
      [...r].forEach((ch, i) => {
        const c = col[ch];
        if (!c) return;
        px(x0 + i, y0 + j, c);
        if (flip) px(23 - x0 - i, y0 + j, c);
      });
    });
  };
  const on = (p: Part) => !part || part === p;
  const doll = Boolean(part);

  const S = doll ? M.skin : look.skin;
  const Ss = doll ? M.skinS : mix(look.skin, "#b5604c", 0.28);
  const Hc = look.hair;
  const Hs = shade(Hc, 0.32);
  const Hh = tint(Hc, 0.38);
  const Hb = shade(Hc, 0.45);
  const E = look.eyeColor;
  const Ed = shade(E, 0.5);
  const El = tint(E, 0.35);
  const L = "#2a1c24";
  const Wt = "#fbfaf7";
  const W2 = "#eef0f2";
  const O = look.outfitColor;
  const Os = shade(O, 0.25);
  const Od = shade(O, 0.4);
  const Oh = tint(O, 0.22);
  const A = look.accent;
  const As = shade(A, 0.25);
  const st = look.style;
  const bottom = 31;
  const shaved = mix(doll ? M.skin : look.skin, Hc, 0.5);

  // 1. 後ろ髪
  if (on("style") || part === "bangs") {
    const hair = part !== "bangs";
    const h = (y: number, x0: number, x1: number, c = Hb) => hair && hl(y, x0, x1, c);
    if (st === "ロング" || st === "姫カット") for (let y = 8; y <= 29; y++) h(y, y > 19 ? 4 : 2, y > 19 ? 19 : 21);
    if (st === "ウェーブ") for (let y = 8; y <= 29; y++) h(y, 2 + (y % 4 < 2 ? 0 : 1), 21 - (y % 4 < 2 ? 1 : 0));
    if (st === "ボブ" || st === "外はねボブ") for (let y = 8; y <= 19; y++) h(y, 3, 20);
    if (st === "ショート" || st === "パーマ") for (let y = 8; y <= 18; y++) h(y, 4, 19);
    if (st === "ウルフ") for (let y = 8; y <= 21; y++) h(y, 4, 19);
    if (st === "アフロ") {
      const rows: [number, number, number][] = [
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
      for (const [y, a, b] of rows) h(y, a, b, Hc);
    }
    if (hair && st === "ポニーテール") {
      hl(4, 19, 21, Hs);
      hl(5, 19, 21, A);
      for (let y = 6; y <= 18; y++) hl(y, 19, y < 9 || y > 15 ? 21 : 22, y % 4 === 0 ? Hs : Hc);
      hl(19, 20, 21, Hc);
      px(21, 20, Hs);
    }
  }

  // 2. 脚
  const cloth = on("outfit");
  {
    const skinC = S;
    const Sh = doll ? M.clothS : "#3a2e2a";
    let Pn = doll ? M.cloth : look.bottomColor;
    let kind = look.bottom;
    if (on("outfit") && NO_BOTTOM.has(look.outfit)) {
      Pn = O;
      kind = look.outfit === "オーバーオール" ? "ズボン" : look.outfit === "和服" ? "和服" : "スカート";
    } else if (on("bottom")) Pn = look.bottomColor;
    else if (doll) kind = "ズボン";
    const Pd =
      doll && part !== "bottom" && !(part === "outfit" && NO_BOTTOM.has(look.outfit)) ? M.clothS : shade(Pn, 0.25);
    px(6, 31, skinC);
    px(17, 31, skinC);
    px(6, 32, Ss);
    px(17, 32, Ss);
    const bare = (y0: number) => {
      for (let y = y0; y <= 38; y++) {
        hl(y, 9, 10, skinC);
        hl(y, 13, 14, skinC);
      }
      px(10, y0, Ss);
      px(13, y0, Ss);
      hl(39, 8, 10, Sh);
      hl(39, 13, 15, Sh);
    };
    if (kind === "スカート") {
      hl(32, 7, 16, Pn);
      hl(33, 7, 16, Pn);
      hl(34, 6, 17, Pd);
      bare(35);
    } else if (kind === "ロングスカート") {
      for (let y = 32; y <= 36; y++) hl(y, y > 34 ? 6 : 7, y > 34 ? 17 : 16, Pn);
      vl(10, 33, 36, Pd);
      vl(14, 34, 36, Pd);
      hl(37, 6, 17, Pd);
      bare(38);
    } else if (kind === "和服") {
      for (let y = 32; y <= 37; y++) hl(y, 7, 16, Pn);
      vl(13, 32, 37, Pd);
      hl(38, 7, 16, Pd);
      hl(39, 8, 10, "#f4f1ea");
      hl(39, 13, 15, "#f4f1ea");
    } else {
      const end = kind === "ハーフパンツ" ? 34 : 38;
      hl(32, 8, 15, Pn);
      for (let y = 33; y <= 38; y++) {
        const bareLeg = y > end;
        hl(y, bareLeg ? 9 : 8, 10, bareLeg ? skinC : Pn);
        hl(y, 13, bareLeg ? 14 : 15, bareLeg ? skinC : Pn);
        px(10, y, bareLeg ? Ss : Pd);
        px(13, y, bareLeg ? Ss : Pd);
      }
      hl(39, 7, 10, Sh);
      hl(39, 13, 16, Sh);
    }
  }

  // 3. 体と首
  vl(10, 20, 20, Ss);
  hl(20, 10, 13, Ss);
  if (!cloth) {
    hl(21, 7, 16, M.cloth);
    for (let y = 22; y <= bottom; y++) hl(y, 6, 17, M.cloth);
    vsym(7, 23, bottom - 1, M.clothS);
    hl(bottom, 6, 17, M.clothS);
  } else {
    const base = (c: string) => {
      hl(21, 7, 16, c);
      for (let y = 22; y <= bottom; y++) hl(y, 6, 17, c);
      hl(22, 7, 8, tint(c, 0.22));
      px(6, 23, tint(c, 0.22));
      vsym(7, 23, bottom - 1, shade(c, 0.25));
      hl(bottom, 6, 17, shade(c, 0.25));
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
      hl(21, 10, 13, W2);
      hl(22, 10, 13, W2);
      hl(23, 10, 13, W2);
      hl(24, 11, 12, W2);
      hl(25, 11, 12, W2);
      sym(22, 9, 9, Oh);
      sym(23, 9, 9, Oh);
      sym(24, 10, 10, Oh);
      sym(25, 10, 10, Oh);
    };
    base(O);
    switch (look.outfit) {
      case "スーツ":
        suitFront();
        tie(A);
        px(10, 28, Os);
        px(10, 30, Os);
        break;
      case "タキシード":
        suitFront();
        for (let y = 24; y <= 27; y++) hl(y, 11, 12, W2);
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
        base(W2);
        for (let y = 23; y <= bottom; y++) hl(y, 8, 15, O);
        sym(22, 8, 9, O);
        sym(21, 8, 9, W2);
        hl(22, 10, 13, W2);
        hl(23, 10, 13, W2);
        hl(24, 11, 12, W2);
        tie(A);
        vl(11, 28, 30, Os);
        px(12, 27, Od);
        px(12, 29, Od);
        hl(bottom, 8, 15, Os);
        break;
      case "ジャケット":
        hl(21, 9, 14, W2);
        for (let y = 22; y <= bottom; y++) hl(y, 10, 13, W2);
        hl(21, 10, 13, S);
        hl(24, 10, 13, A);
        hl(25, 10, 13, A);
        sym(22, 8, 9, Oh);
        sym(23, 8, 9, Oh);
        sym(24, 9, 9, Oh);
        vsym(9, 25, bottom, Os);
        hl(27, 15, 16, Os);
        break;
      case "シャツ": {
        const C = tint(O, 0.55);
        sym(21, 8, 10, C);
        sym(22, 9, 10, C);
        for (let y = 23; y <= bottom; y++) px(12, y, Os);
        px(11, 24, Od);
        px(11, 27, Od);
        break;
      }
      case "ブラウス":
        sym(21, 8, 10, Wt);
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
        px(11, 24, Wt);
        hl(25, 14, 15, A);
        shortSleeve();
        break;
      case "カーディガン":
        hl(21, 9, 14, W2);
        for (let y = 22; y <= bottom; y++) hl(y, 10, 13, W2);
        hl(22, 11, 12, "#d9dce0");
        vsym(9, 22, bottom, Os);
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
        vl(10, 22, 25, W2);
        vl(13, 22, 25, W2);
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
          hl(y, 6, 17, Wt);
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
          px(x, y, Wt);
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
        vl(11, 20, 30, W2);
        vsym(6, 23, 30, A);
        vsym(8, 22, 23, A);
        hl(24, 14, 15, Wt);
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
        vl(11, 27, 35, Os);
        sym(28, 8, 9, Os);
        px(15, 25, "#3f6fae");
        px(14, 25, "#c4505e");
        hl(26, 14, 15, Os);
        for (let y = 32; y <= 34; y++) hl(y, 7, 16, O);
        vl(11, 32, 34, Os);
        hl(35, 7, 16, Os);
        break;
      case "エプロン":
        base(A);
        sym(21, 8, 10, tint(A, 0.55));
        sym(22, 9, 10, tint(A, 0.55));
        vsym(9, 22, 24, O);
        for (let y = 25; y <= 33; y++) hl(y, y > 27 ? 7 : 9, y > 27 ? 16 : 14, O);
        hl(29, 10, 13, Os);
        vl(10, 29, 31, Os);
        vl(13, 29, 31, Os);
        hl(34, 7, 16, Os);
        break;
      case "オーバーオール":
        base(A);
        hl(21, 10, 13, S);
        vsym(8, 21, 24, O);
        for (let y = 25; y <= bottom; y++) hl(y, y > 28 ? 6 : 8, y > 28 ? 17 : 15, O);
        hl(26, 10, 13, Os);
        vl(10, 26, 28, Os);
        vl(13, 26, 28, Os);
        sym(25, 8, 8, "#e0c568");
        break;
      case "ワンピース":
        sym(21, 8, 10, Wt);
        sym(22, 9, 10, Wt);
        hl(21, 11, 12, A);
        hl(22, 11, 12, As);
        hl(29, 6, 17, A);
        hl(30, 7, 16, O);
        hl(bottom, 7, 16, O);
        px(6, 30, O);
        px(17, 30, O);
        for (let y = 32; y <= 34; y++) hl(y, y > 32 ? 5 : 6, y > 32 ? 18 : 17, O);
        hl(35, 5, 18, Os);
        vl(9, 31, 34, Os);
        vl(14, 31, 34, Os);
        break;
      case "和服":
        hl(21, 9, 14, Wt);
        hl(21, 10, 13, S);
        hl(22, 11, 12, S);
        for (const [y, x] of [
          [22, 10],
          [23, 11],
          [24, 12],
          [25, 13],
          [26, 14],
        ] as const) {
          px(x, y, Wt);
          px(x - 1, y, Od);
        }
        px(13, 22, Wt);
        px(12, 23, Wt);
        px(14, 22, Od);
        px(13, 23, Od);
        for (let y = 27; y <= 29; y++) hl(y, 7, 16, A);
        hl(28, 7, 16, As);
        break;
    }
  }

  // 首まわりの小物
  const N = look.neckColor;
  const Ns = shade(N, 0.28);
  if (on("neck")) {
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
      box(10, 27, 13, 30, Wt);
      hl(27, 10, 13, Ns);
      px(11, 28, "#e0b792");
      hl(29, 11, 12, "#9aa6b5");
    }
    if (look.neck === "名札") {
      box(13, 24, 16, 26, Wt);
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

  // 4. 顔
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
    if (look.mark === "ほお紅") sym(16, 6, 7, doll ? pink : mix(S, "#ec6f80", 0.38));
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
  // 目
  if (on("eyes")) {
    const eye = (rows: string[]) =>
      rows.forEach((r, j) => {
        [...r].forEach((ch, i) => {
          const c = { L, D: Ed, E, e: El, W: Wt, s: Ss }[ch];
          if (!c) return;
          px(6 + i, 11 + j, c);
          px(17 - i, 11 + j, c);
        });
      });
    /** 光は左右とも左上に入れる */
    const shine = (y: number, lx: number, c = Wt) => {
      px(lx, y, c);
      px(lx + 7, y, c);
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
        eye(["L...", "LLL.", ".DLL", ".EEE", "..ee"]);
        shine(13, 7);
        shine(14, 8, El);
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
        px(7, 13, Wt);
        px(15, 13, Wt);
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
  // 口
  if (!part || part === "mouth") {
    const c = doll ? "#a8584c" : mix(S, "#9a3d3d", 0.55);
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
        hl(16, 11, 12, Wt);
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
  // ひげ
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
        const c = mix(doll ? M.skin : S, Hc, 0.35);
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
        hl(17, 10, 13, part ? M.skin : S);
        hl(17, 11, 12, doll ? "#a8584c" : mix(S, "#9a3d3d", 0.55));
        break;
    }
  }
  // メガネ
  if (on("glasses")) {
    const F = look.glassesColor;
    switch (look.glasses) {
      case "四角":
        sym(11, 6, 10, F);
        sym(16, 6, 10, F);
        vsym(6, 12, 15, F);
        vsym(10, 12, 15, F);
        hl(13, 11, 12, F);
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

  // 5. 髪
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
        for (let y = 4; y <= 9; y++) sym(y, y === 4 ? 6 : 5, y < 8 ? 8 : 6, mix(shaved, doll ? M.skin : S, 0.35));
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
          art(
            3,
            0,
            [
              "....h...h....h....",
              "..h.hh.hhh..hh.h..",
              "..hhhhhhhhhhhhhh..",
              "h.hhhhhhhhhhhhhh.h",
              "hhhhhhhhhhhhhhhhhh",
              ".hhhhhhhhhhhhhhhh.",
              "hhhhhhhhhhhhhhhhhh",
            ],
            { h: Hc },
          );
        }
        if (st === "おだんご") {
          hl(0, 10, 13, Hc);
          hl(1, 9, 14, Hc);
          px(10, 1, Hh);
          px(11, 0, Hh);
          hl(2, 9, 14, Hs);
        }
        if (st === "ツインおだんご") {
          art(2, 0, [".hhh.", "hHhhh", "hhhhh", "hhhhs", ".sss."], { h: Hc, H: Hh, s: Hs }, true);
        }
        if (st === "パーマ") {
          art(
            3,
            0,
            [
              ".....hhh.hhh......",
              "...hhhhhhhhhhhh...",
              "..hhhhhhhhhhhhhh..",
              ".hhhhhhhhhhhhhhhh.",
              "hhhhhhhhhhhhhhhhhh",
              "hhhhhhhhhhhhhhhhhh",
            ],
            { h: Hc },
          );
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
  // 眉（前髪より手前に描き、選んだ形が隠れないようにする）
  if (on("brow")) {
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

  // 耳まわりの小物
  if (on("neck")) {
    if (look.neck === "ピアス") {
      sym(15, 4, 4, N);
      sym(16, 4, 4, tint(N, 0.45));
    }
    if (look.neck === "ヘッドセット") {
      box(3, 11, 4, 14, N);
      vl(3, 12, 13, Ns);
      px(4, 15, Ns);
      px(5, 16, Ns);
      hl(17, 6, 8, Ns);
      px(8, 17, N);
      px(9, 17, N);
    }
  }

  // 頭の小物
  if (on("head")) {
    const C = look.headColor;
    const Cs = shade(C, 0.28);
    const Cd = shade(C, 0.45);
    const Ch = tint(C, 0.3);
    const clear = (y1: number) => {
      for (let y = 0; y <= y1; y++) hl(y, 0, 23, null);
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
        box(11, 4, 12, 5, Wt);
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
        vsym(4, 8, 15, "#4c4c54");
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
          px(x, y, Wt);
        hl(8, 4, 19, Cs);
        px(20, 8, C);
        px(21, 9, C);
        px(21, 10, Cs);
        break;
      case "はちまき":
        hl(7, 4, 19, C);
        hl(8, 4, 19, C);
        hl(8, 4, 19, Cs);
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
        art(14, 0, ["cc...cc", "ccc.ccc", "cCsosCc", "ccc.ccc", "cc...cc"], {
          c: C,
          C: Ch,
          s: Cs,
          o: Cd,
          ".": Cs,
        });
        break;
      case "花":
        art(14, 3, [".c.c.", "ccccc", ".cyc.", "ccccc", ".c.c."], { c: C, y: "#f0c64e" });
        break;
      case "ヘアピン":
        hl(8, 15, 17, C);
        px(15, 7, Ch);
        px(17, 9, Cs);
        px(17, 7, C);
        px(15, 9, C);
        px(16, 8, Ch);
        break;
      case "ねこ耳":
        art(3, 0, [".h....", ".hh...", "hphh..", "hpphh.", "hhhhhh"], { h: Hc, p: "#e6a0a8" }, true);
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

  // 輪郭線
  const grey = new Set<string>(Object.values(M));
  return G.map((row, y) =>
    row.map((c, x) => {
      if (c) return c;
      const nb = [at(x, y - 1), at(x, y + 1), at(x - 1, y), at(x + 1, y)].filter(Boolean) as string[];
      const n = nb.find((v) => !grey.has(v)) ?? nb[0];
      if (!n) return null;
      return grey.has(n) ? M.line : mix(n, "#1a1016", 0.62);
    }),
  );
}

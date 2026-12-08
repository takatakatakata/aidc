// 社員の見た目（要件定義書「見た目の生成」「見た目の描き方（決定）」「キャラクターの描き方」「役職ごとの背景色」）。
// AIは画像ではなく生成の条件（各項目の値と乱数の種）を決め、AIDCがこの描画処理で条件からドット絵（24×40ドット）を描く。
// オフィス、Messageのアイコン、社員の詳細の全身表示が同じ条件から描かれる。画面（Canvas）と実行サービスの両方で使えるよう、
// ここでは画素の色の並びだけを作る。

export type Gender = "女性" | "男性";

/** 見た目の項目と選択肢 */
export const LOOK = {
  gender: ["女性", "男性"] as Gender[],
  style: {
    女性: ["ロング", "ボブ", "ショート", "ポニーテール", "ツインテール", "おだんご"],
    男性: ["短髪", "七三分け", "センター分け", "マッシュ", "ウルフ"],
  } as Record<Gender, string[]>,
  hairColor: {
    黒: "#2b2832",
    焦げ茶: "#4b3327",
    茶: "#7d5334",
    栗色: "#8f4a36",
    金: "#d8b05e",
    銀: "#b9bcc6",
    青: "#41609a",
    ピンク: "#d68ba4",
  } as Record<string, string>,
  eye: {
    茶: "#7a4b2e",
    黒: "#34303c",
    青: "#3f74b8",
    緑: "#3f8c62",
    紫: "#7656ac",
    赤: "#b0443f",
  } as Record<string, string>,
  skin: { 色白: "#f8dfca", 標準: "#f2caa6", 小麦: "#dfac82", 褐色: "#b37b56" } as Record<string, string>,
  outfit: {
    女性: ["ブラウス", "スーツ", "シャツ", "カーディガン", "パーカー"],
    男性: ["スーツ", "シャツ", "カーディガン", "パーカー"],
  } as Record<Gender, string[]>,
  glasses: ["なし", "あり"],
};

/** 指定できる項目（性別以外）。値が「おまかせ」か未指定の項目は、AI（またはAIがいなければ乱数）が決める */
export const LOOK_KEYS = [
  ["style", "髪型"],
  ["hairColor", "髪色"],
  ["eye", "目の色"],
  ["skin", "肌の色"],
  ["outfit", "服装"],
  ["glasses", "メガネ"],
] as const;
export type LookKey = (typeof LOOK_KEYS)[number][0];

export const AUTO = "おまかせ";

/** 生成の条件（CEOが選んだもの） */
export interface LookSpec {
  gender: Gender;
  style?: string;
  hairColor?: string;
  eye?: string;
  skin?: string;
  outfit?: string;
  glasses?: string;
}

/** 社員に保存する見た目：生成の条件、実際に使った値と色、乱数の種。同じ値から同じドット絵を描き直せる */
export interface Appearance {
  gender: Gender;
  style: string;
  hairColor: string;
  eye: string;
  skin: string;
  outfit: string;
  glasses: string;
  seed: number;
  /** 実際に使った色（選んだ色から色相・彩度・明るさを少しずらしたもの） */
  tone: { hair: string; eye: string; skin: string };
  /** CEOが選んだ条件（おまかせの項目は含めない） */
  spec?: LookSpec;
}

/** 項目の選択肢 */
export function lookChoices(key: LookKey, gender: Gender): string[] {
  if (key === "style") return LOOK.style[gender];
  if (key === "outfit") return LOOK.outfit[gender];
  if (key === "glasses") return LOOK.glasses;
  return Object.keys(LOOK[key]);
}

/** 色の項目の見本の色（色そのものを並べて選ばせる） */
export const lookColor = (key: "hairColor" | "eye" | "skin", value: string) => LOOK[key][value];

// ── 色と乱数 ─────────────────────────────

const hexRgb = (h: string): [number, number, number] => {
  const n = Number.parseInt(h.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
};
export function mix(a: string, b: string, t: number): string {
  const A = hexRgb(a);
  const B = hexRgb(b);
  return `#${A.map((v, i) =>
    Math.round(v + ((B[i] ?? 0) - v) * t)
      .toString(16)
      .padStart(2, "0"),
  ).join("")}`;
}
/** 暗くした色 */
export const shade = (c: string, t = 0.3) => mix(c, "#1c1420", t);
/** 明るくした色 */
export const tint = (c: string, t = 0.3) => mix(c, "#ffffff", t);

/** 種から決まる乱数（0以上1未満） */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rgbHsl(hex: string): [number, number, number] {
  const [r, g, b] = hexRgb(hex).map((v) => v / 255) as [number, number, number];
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const l = (mx + mn) / 2;
  if (mx === mn) return [0, 0, l];
  const d = mx - mn;
  const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  const h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}
function hslHex(h: number, s: number, l: number): string {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) =>
    Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))))
      .toString(16)
      .padStart(2, "0");
  return `#${f(0)}${f(8)}${f(4)}`;
}
function jitter(hex: string, rnd: () => number, dh: number, ds: number, dl: number): string {
  const [h, s, l] = rgbHsl(hex);
  const j = (d: number) => (rnd() * 2 - 1) * d;
  return hslHex(
    (h + j(dh) + 360) % 360,
    Math.min(1, Math.max(0, s + j(ds))),
    Math.min(0.95, Math.max(0.05, l + j(dl))),
  );
}

/** 文字列から決まる数（初期データの社員に見た目を付けるときの乱数の種） */
export function hashSeed(s: string): number {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return Math.abs(h) || 1;
}

/** 選んだ値が選択肢にあるか（おまかせ・未指定・選択肢にない値は「決まっていない」） */
const chosen = (spec: LookSpec, key: LookKey): string | undefined => {
  const v = spec[key];
  return v && v !== AUTO && lookChoices(key, spec.gender).includes(v) ? v : undefined;
};

/**
 * 条件と乱数の種から見た目を作る。指定のない項目は乱数で決める（AIが決めた値は spec に入れて渡す）。
 * 色は選んだ色をそのまま使わず少しずらし、前髪の形・服の色・髪飾りは描くときに種で変わる
 */
export function generateLook(spec: LookSpec, seed: number, userSpec: LookSpec = spec): Appearance {
  const rnd = rng(seed);
  const g = spec.gender;
  const pick = (k: LookKey, list: string[]) => chosen(spec, k) ?? list[Math.floor(rnd() * list.length)] ?? "";
  const style = pick("style", LOOK.style[g]);
  const hairColor = pick("hairColor", ["黒", "黒", "焦げ茶", "焦げ茶", "茶", "茶", "栗色", "金", "銀", "青", "ピンク"]);
  const eye = pick("eye", ["茶", "茶", "黒", "黒", "青", "緑", "紫", "赤"]);
  const skin = pick("skin", ["色白", "標準", "標準", "標準", "小麦", "褐色"]);
  const outfit = pick("outfit", LOOK.outfit[g]);
  const glasses = pick("glasses", ["なし", "なし", "なし", "あり"]);
  const kept: LookSpec = { gender: g };
  for (const [k] of LOOK_KEYS) {
    const v = chosen(userSpec, k);
    if (v) kept[k] = v;
  }
  return {
    gender: g,
    style,
    hairColor,
    eye,
    skin,
    outfit,
    glasses,
    seed,
    tone: {
      hair: jitter(LOOK.hairColor[hairColor] ?? "#2b2832", rnd, 10, 0.08, 0.06),
      eye: jitter(LOOK.eye[eye] ?? "#7a4b2e", rnd, 12, 0.08, 0.05),
      skin: jitter(LOOK.skin[skin] ?? "#f2caa6", rnd, 4, 0.05, 0.03),
    },
    spec: kept,
  };
}

/** 新しい乱数の種 */
export const newSeed = () => (Math.floor(Math.random() * 1e9) | 0) + 1;

/** 保存された値が見た目として使えるか */
export function isAppearance(v: unknown): v is Appearance {
  if (!v || typeof v !== "object") return false;
  const a = v as Partial<Appearance>;
  return (
    (a.gender === "女性" || a.gender === "男性") &&
    typeof a.style === "string" &&
    typeof a.hairColor === "string" &&
    typeof a.eye === "string" &&
    typeof a.skin === "string" &&
    typeof a.outfit === "string" &&
    typeof a.glasses === "string" &&
    typeof a.seed === "number" &&
    typeof a.tone === "object" &&
    a.tone !== null
  );
}

/** 見た目を短い文で表す（色は色名） */
export const lookSummary = (a: Appearance) =>
  `${a.gender}・${a.style}・髪 ${a.hairColor}・目 ${a.eye}・肌 ${a.skin}・${a.outfit}${a.glasses === "あり" ? "・メガネ" : ""}`;

// ── 役職ごとの背景色 ─────────────────────────────

/** アイコンと見た目の背景（メンバーはベージュ、CEOは薄い紫、部長は薄い緑、相談役は薄い青） */
export const POSITION_BG = {
  ceo: "#e9e1f4",
  advisor: "#dde7f4",
  manager: "#dbecdf",
  member: "#ebe6dc",
} as const;

// ── ドット絵（24×40ドット） ─────────────────────────────

export const BANGS: Record<string, string[]> = {
  soft: ["hhhhhhhhhhhhhh", "hhhhhhhhhhhhhh", "hh.hhh..hhh.hh", "h...h....h...h"],
  blunt: ["hhhhhhhhhhhhhh", "hhhhhhhhhhhhhh", "hhhhhhhhhhhhhh", "h.h........h.h"],
  side: ["hhhhhhhhhhhhhh", "hhhhhhhhhh...h", "hhhhhh.......h", "hhh..........."],
  center: ["hhhhhh..hhhhhh", "hhhhh....hhhhh", "hhhh......hhhh", "hh..........hh"],
  crop: ["hhhhhhhhhhhhhh", "hh.hhhhhhhh.hh", ".h..h.hh.h..h.", ".............."],
  part73: ["hhhhhhhhhhhhhh", "hhhhhhhhh....h", "hhhhh........h", "h............."],
  cpart: ["hhhhhh..hhhhhh", "hhhh......hhhh", "hh..........hh", ".............."],
  mash: ["hhhhhhhhhhhhhh", "hhhhhhhhhhhhhh", "hhhhhhhhhhhhhh", "hh.hhh..hhh.hh"],
  wolf: ["hhhhhhhhhhhhhh", "hhhhhhhhhhhhhh", "hh.hh.hhh.hh.h", ".h...h...h..h."],
};
export const BANG_SET: Record<string, string[]> = {
  ロング: ["soft", "blunt", "side", "center"],
  ボブ: ["soft", "blunt"],
  ショート: ["soft", "side"],
  ポニーテール: ["soft", "side", "center"],
  ツインテール: ["soft", "blunt"],
  おだんご: ["soft", "blunt", "side"],
  短髪: ["crop"],
  七三分け: ["part73"],
  センター分け: ["cpart"],
  マッシュ: ["mash"],
  ウルフ: ["wolf"],
};
export const OUTFIT_COL: Record<string, string[]> = {
  スーツ: ["#2f3a4f", "#3b3f49", "#4a3f3a", "#2f4a4a", "#4a4256"],
  シャツ: ["#e3e9f0", "#ece4d6", "#cfe0e8", "#8fa6c2", "#b3c49b", "#d9c3c8"],
  ブラウス: ["#f1ece4", "#e6d9ea", "#dbe7ef", "#f0dcd6"],
  カーディガン: ["#8a6a54", "#6c7f6a", "#7a6c8f", "#b58f6a", "#5f7088"],
  パーカー: ["#59677a", "#8a5a5a", "#5f7f6a", "#b3a58a", "#4b4b55"],
};
export const ACCENT = ["#c4505e", "#3f6fae", "#d9a441", "#6b4fa0", "#3f8a6a"];

export const SPRITE_W = 24;
export const SPRITE_H = 40;

/** 描き方の違い。hands：0 なし／1・2 タイピング／3 机に置く、blink：まばたき、full：脚まで描く */
export interface SpriteVariant {
  hands?: 0 | 1 | 2 | 3;
  blink?: boolean;
  full?: boolean;
}

/** 見た目から、24×40ドットの色の並び（[y][x]、色がない点は null）を作る */
export function spritePixels(look: Appearance, v: SpriteVariant = {}): (string | null)[][] {
  const Wd = SPRITE_W;
  const Hd = SPRITE_H;
  const G: (string | null)[][] = Array.from({ length: Hd }, () => Array<string | null>(Wd).fill(null));
  const at = (x: number, y: number) => G[y]?.[x] ?? null;
  const px = (x: number, y: number, c: string) => {
    const row = G[y];
    if (row && x >= 0 && x < Wd && c) row[x] = c;
  };
  const hl = (y: number, x0: number, x1: number, c: string) => {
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
  const pickOf = <T>(list: T[], r: number): T => list[Math.floor(r * list.length)] as T;
  const rnd = rng(look.seed || 1);
  const fem = look.gender === "女性";
  const tn = look.tone ?? {};
  const S = tn.skin || LOOK.skin[look.skin] || "#f2caa6";
  const Ss = mix(S, "#b5604c", 0.28);
  const Hc = tn.hair || LOOK.hairColor[look.hairColor] || "#2b2832";
  const Hs = shade(Hc, 0.32);
  const Hh = tint(Hc, 0.38);
  const Hb = shade(Hc, 0.45);
  const E = tn.eye || LOOK.eye[look.eye] || "#7a4b2e";
  const Ed = shade(E, 0.5);
  const El = tint(E, 0.35);
  const L = "#2a1c24";
  const Wt = "#fbfaf7";
  const oc = OUTFIT_COL[look.outfit] ?? (OUTFIT_COL.シャツ as string[]);
  const O = pickOf(oc, rnd());
  const Os = shade(O, 0.25);
  const Oh = tint(O, 0.22);
  const acc = pickOf(ACCENT, rnd());
  const bangs = BANG_SET[look.style] ?? ["soft"];
  const bangKey = pickOf(bangs, rnd());
  const pin = fem && look.style !== "ツインテール" && rnd() < 0.4;
  const blushM = rnd() < 0.3;
  const st = look.style;
  const bottom = 31; // 上半身の下端（頭と体がほぼ同じ高さの2頭身）

  // 1. 後ろ髪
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

  // 2. 体と首
  vl(10, 20, 20, Ss);
  hl(20, 10, 13, Ss);
  hl(21, 7, 16, O);
  for (let y = 22; y <= bottom; y++) hl(y, 6, 17, O);
  hl(22, 7, 8, Oh);
  px(6, 23, Oh);
  vsym(7, 23, bottom - 1, Os);
  hl(bottom, 6, 17, Os);
  const W2 = "#eef0f2";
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
      const T = pickOf(ACCENT.slice(0, 3), rnd());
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

  // 3. 顔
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
  // 眉
  if (!fem) sym(10, 7, 9, Hb);
  else sym(10, 7, 8, Hs);
  // 目
  if (v.blink) {
    sym(14, 7, 9, L);
    if (fem) sym(13, 6, 6, L);
  } else if (fem) {
    sym(12, 6, 9, L);
    hl(13, 7, 9, Ed);
    hl(13, 14, 16, Ed);
    px(7, 13, Wt);
    px(14, 13, Wt);
    hl(14, 7, 9, E);
    hl(14, 14, 16, E);
    hl(15, 7, 9, El);
    hl(15, 14, 16, El);
    px(9, 15, Wt);
    px(16, 15, Wt);
  } else {
    sym(12, 7, 9, L);
    hl(13, 7, 9, Ed);
    hl(13, 14, 16, Ed);
    px(7, 13, Wt);
    px(14, 13, Wt);
    hl(14, 7, 9, E);
    hl(14, 14, 16, E);
  }
  // 頬と口
  if (fem || blushM) sym(16, 6, 7, mix(S, "#ec6f80", fem ? 0.38 : 0.22));
  hl(17, 11, 12, mix(S, "#9a3d3d", fem ? 0.45 : 0.55));
  px(12, 15, Ss);
  // メガネ
  if (look.glasses === "あり") {
    const F = "#4a3a40";
    sym(11, 6, 10, F);
    sym(16, 6, 10, F);
    vsym(6, 12, 15, F);
    vsym(10, 12, 15, F);
    hl(13, 11, 12, F);
    if (!v.blink) px(8, 14, tint(E, 0.15));
  }

  // 4. 髪（頭頂と横）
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
  // 天使の輪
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
  // 前髪
  const bg = BANGS[bangKey] ?? (BANGS.soft as string[]);
  for (let j = 0; j < 4; j++) for (let i = 0; i < 14; i++) if (bg[j]?.[i] === "h") px(5 + i, 8 + j, Hc);
  for (let j = 0; j < 4; j++)
    for (let i = 0; i < 14; i++) {
      const x = 5 + i;
      const y = 8 + j;
      if (at(x, y) === Hc && (j === 3 || bg[j + 1]?.[i] !== "h")) {
        px(x, y, Hs);
        if (at(x, y + 1) === S) px(x, y + 1, Ss);
      }
    }
  // ツインテール
  if (st === "ツインテール") {
    for (let y = 6; y <= 22; y++) {
      const w = y < 8 || y > 19 ? 1 : 2;
      sym(y, 3 - w, 3, y % 5 === 0 ? Hs : Hc);
    }
    sym(23, 2, 2, Hs);
    sym(6, 3, 4, acc);
  }
  if (pin) {
    px(16, 8, acc);
    px(17, 8, tint(acc, 0.3));
  }

  // 5. 手
  if (v.hands === 1 || v.hands === 2) {
    const up = v.hands === 1;
    hl(up ? 24 : 25, 6, 7, S);
    hl(up ? 25 : 24, 16, 17, S);
    px(6, up ? 25 : 26, Ss);
    px(17, up ? 26 : 25, Ss);
  } else if (v.hands === 3) {
    hl(25, 6, 7, S);
    hl(25, 16, 17, S);
  }
  // 6. 脚
  if (v.full) {
    px(6, 31, S);
    px(17, 31, S);
    px(6, 32, Ss);
    px(17, 32, Ss);
    const skirt = fem && (look.outfit === "ブラウス" || look.outfit === "スーツ" || rnd() < 0.4);
    const Pn = look.outfit === "スーツ" ? shade(O, 0.15) : fem ? "#5a5f78" : "#3c3f4c";
    const Pd = shade(Pn, 0.25);
    const Sh = "#3a2e2a";
    if (skirt) {
      hl(32, 7, 16, Pn);
      hl(33, 7, 16, Pn);
      hl(34, 7, 16, Pd);
      for (let y = 35; y <= 38; y++) {
        hl(y, 9, 10, S);
        hl(y, 13, 14, S);
      }
      px(10, 35, Ss);
      px(13, 35, Ss);
      hl(39, 8, 10, Sh);
      hl(39, 13, 15, Sh);
    } else {
      hl(32, 8, 15, Pn);
      for (let y = 33; y <= 38; y++) {
        hl(y, 8, 10, Pn);
        hl(y, 13, 15, Pn);
        px(10, y, Pd);
        px(13, y, Pd);
      }
      hl(39, 7, 10, Sh);
      hl(39, 13, 16, Sh);
    }
  }

  // 7. 輪郭線（外側だけ、隣の色を暗くした色）
  const out = G.map((row) => row.slice());
  for (let y = 0; y < Hd; y++)
    for (let x = 0; x < Wd; x++) {
      if (at(x, y)) continue;
      const nb = [at(x, y - 1), at(x, y + 1), at(x - 1, y), at(x + 1, y)].find(Boolean);
      const row = out[y];
      if (nb && row) row[x] = mix(nb, "#1a1016", 0.62);
    }
  return out;
}

// 社員の見た目（要件定義書「見た目の生成」「見た目を選ぶ」「見た目の描き方（決定）」「役職ごとの背景色」）。
// 見た目は「パーツと色の組み合わせ」で保存する。同じ組み合わせからは必ず同じドット絵になる（描くのは look-paint.ts）。
// パーツはCEOが絵を見て選ぶか、AIの案か、おまかせ（乱数）で決める。

export type Gender = "女性" | "男性";
export const GENDERS: Gender[] = ["女性", "男性"];

// ── パーツ ─────────────────────────────

/** パーツの種類と選択肢 */
export const PARTS = {
  style: [
    "ロング",
    "ミディアム",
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
  beard: ["なし", "口ひげ", "ちょびひげ", "カイゼル", "あごひげ", "やぎひげ", "無精ひげ", "フルひげ"],
  eyes: ["ぱっちり", "すっきり", "つり目", "たれ目", "ジト目", "細目", "にっこり", "つぶら", "長いまつげ", "きらきら"],
  brow: ["ほそめ", "ふつう", "太め", "きりっと", "困り", "まっすぐ", "なし"],
  mouth: ["小さく", "ほほえみ", "笑う", "まっすぐ", "への字", "ねこ口", "ぽかん"],
  mark: ["なし", "ほお紅", "そばかす", "目元のほくろ", "口元のほくろ", "しわ", "ばんそうこう", "きず"],
  outfit: [
    "スーツ",
    "スーツ（ネクタイなし）",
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
    "いぬ耳",
    "うさ耳",
    "王冠",
  ],
  neck: ["なし", "社員証", "名札", "マフラー", "ネックレス", "ピアス", "ヘッドセット"],
} satisfies Record<string, string[]>;
export type PartKey = keyof typeof PARTS;
/** 画面やAIへの説明で使う、パーツの名前 */
export const PART_LABEL: Record<PartKey, string> = {
  style: "髪型",
  bangs: "前髪",
  beard: "ひげ",
  eyes: "目",
  brow: "眉",
  mouth: "口",
  mark: "ほお・しるし",
  outfit: "服",
  bottom: "ズボン・スカート",
  glasses: "メガネ",
  head: "頭",
  neck: "首もと・耳",
};
export const PART_KEYS = Object.keys(PARTS) as PartKey[];

/** 動物の耳。色を固定していなければ、髪の色に合わせる */
export const EARS: ReadonlySet<string> = new Set(["ねこ耳", "いぬ耳", "うさ耳"]);
/** 前髪を付けられない髪型 */
export const NO_BANGS: ReadonlySet<string> = new Set([
  "オールバック",
  "リーゼント",
  "モヒカン",
  "坊主",
  "スキンヘッド",
]);
/** 足元まであり、ズボン・スカートを選べない服 */
export const NO_BOTTOM: ReadonlySet<string> = new Set(["ワンピース", "和服", "オーバーオール"]);

// ── 色 ─────────────────────────────

type Swatch = readonly [name: string, color: string];
const HAIR: Swatch[] = [
  ["黒", "#2b2832"],
  ["焦げ茶", "#4b3327"],
  ["茶", "#7d5334"],
  ["栗色", "#8f4a36"],
  ["赤", "#b0483c"],
  ["オレンジ", "#cf7b3a"],
  ["金", "#d8b05e"],
  ["ベージュ", "#cbb08a"],
  ["白", "#e8e6e4"],
  ["銀", "#b9bcc6"],
  ["グレー", "#80808a"],
  ["青", "#41609a"],
  ["水色", "#7fb4d0"],
  ["緑", "#4f8264"],
  ["紫", "#7a5f9e"],
  ["ピンク", "#d68ba4"],
];
const EYE: Swatch[] = [
  ["茶", "#7a4b2e"],
  ["黒", "#34303c"],
  ["灰色", "#7d828c"],
  ["青", "#3f74b8"],
  ["水色", "#4ea3bd"],
  ["緑", "#3f8c62"],
  ["金", "#bd8a2c"],
  ["紫", "#7656ac"],
  ["ピンク", "#c25c86"],
  ["赤", "#b0443f"],
];
const SKIN: Swatch[] = [
  ["雪白", "#fcefe4"],
  ["色白", "#f8dfca"],
  ["桜色", "#f7d3c2"],
  ["標準", "#f2caa6"],
  ["小麦", "#dfac82"],
  ["日焼け", "#c98f62"],
  ["褐色", "#b37b56"],
  ["こげ茶", "#8a5a3e"],
  ["濃い茶", "#6a4330"],
];
const CLOTH: Swatch[] = [
  ["白", "#f1ece4"],
  ["薄い灰色", "#c9ccd2"],
  ["灰色", "#7c818c"],
  ["黒", "#33343c"],
  ["紺", "#2f3a4f"],
  ["青", "#4a6f9e"],
  ["水色", "#a9c6dc"],
  ["青緑", "#3f7a7a"],
  ["緑", "#6c8a5f"],
  ["黄緑", "#b3c49b"],
  ["黄", "#dfbb62"],
  ["オレンジ", "#cf8350"],
  ["茶", "#8a6a54"],
  ["赤", "#a94a4a"],
  ["ピンク", "#dfa9b2"],
  ["紫", "#7a6c8f"],
];
const ACCENTS: Swatch[] = [
  ["赤", "#c4505e"],
  ["青", "#3f6fae"],
  ["黄", "#d9a441"],
  ["紫", "#6b4fa0"],
  ["緑", "#3f8a6a"],
  ["オレンジ", "#d9793f"],
  ["ピンク", "#dd8fa6"],
  ["黒", "#3a3440"],
  ["白", "#f4f1ea"],
  ["金", "#c9a24a"],
];
const FRAME: Swatch[] = [
  ["こげ茶", "#4a3a40"],
  ["黒", "#26242a"],
  ["赤", "#a3434c"],
  ["青", "#3f5f94"],
  ["金", "#b08a3c"],
];

/** 色の種類と見本（ほかに自由な色も選べる） */
export const COLORS = {
  hair: HAIR,
  skin: SKIN,
  eyeColor: EYE,
  outfitColor: CLOTH,
  accent: ACCENTS,
  bottomColor: CLOTH,
  glassesColor: FRAME,
  headColor: [...ACCENTS, ["茶", "#7d5334"], ["ベージュ", "#cbb08a"], ["灰色", "#80808a"]],
  neckColor: ACCENTS,
} satisfies Record<string, Swatch[]>;
export type ColorKey = keyof typeof COLORS;
export const COLOR_LABEL: Record<ColorKey, string> = {
  hair: "髪の色",
  skin: "肌の色",
  eyeColor: "目の色",
  outfitColor: "服の色",
  accent: "差し色",
  bottomColor: "ズボン・スカートの色",
  glassesColor: "フレームの色",
  headColor: "頭の小物の色",
  neckColor: "首もと・耳の小物の色",
};
export const COLOR_KEYS = Object.keys(COLORS) as ColorKey[];
export type LookKey = PartKey | ColorKey;
export const isPartKey = (k: string): k is PartKey => k in PARTS;

/** 色の名前から色を求める */
export const colorOf = (k: ColorKey, name: string): string | undefined => COLORS[k].find((x) => x[0] === name)?.[1];
/** 色から名前を求める（見本にない色は名前がない） */
const colorName = (k: ColorKey, color: string): string | undefined => COLORS[k].find((x) => x[1] === color)?.[0];

// ── 保存する見た目 ─────────────────────────────

/** パーツと色の組み合わせ */
export type LookParts = Record<LookKey, string> & {
  /** v0.1.3 までに作った社員：眉や口の濃さが性別で決まっていた。同じ絵に描くための印 */
  old?: Gender;
};

/** 社員に保存する見た目 */
export interface Appearance {
  gender: Gender;
  parts: LookParts;
  /** CEOが選んで固定した項目（おまかせで作り直しても変わらない） */
  fixed: LookKey[];
  /** おまかせで作ったときの乱数の種 */
  seed: number;
}

/** 見た目の一部（AIの案、固定した項目）。書かれていない項目はおまかせにする */
export type LookSpec = { gender?: Gender } & Partial<Record<LookKey, string>>;

// ── 色の計算と乱数 ─────────────────────────────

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

/** 文字列から決まる数（初期データの社員に見た目を付けるときの乱数の種） */
export function hashSeed(s: string): number {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return Math.abs(h) || 1;
}

/** 新しい乱数の種 */
export const newSeed = () => (Math.floor(Math.random() * 1e9) | 0) + 1;

// ── パーツを選ぶ ─────────────────────────────

/** 髪型に付きものの前髪（前髪を固定していなければ、髪型を選んだときに合わせる） */
const STYLE_BANGS: Record<string, string> = {
  姫カット: "ぱっつん",
  ウルフ: "すき",
  マッシュ: "重め",
  センター分け: "センター分け",
  七三分け: "七三",
  短髪: "短め",
  ツンツン: "すき",
  ツーブロック: "ななめ",
  アフロ: "なし",
  パーマ: "短め",
};
/** 見てそれと分かる色（色を固定していなければ、選んだときに合わせる） */
const OWN_COLOR: Partial<Record<PartKey, Record<string, Partial<Record<ColorKey, string>>>>> = {
  outfit: {
    スーツ: { outfitColor: "#2f3a4f" },
    "スーツ（ネクタイなし）": { outfitColor: "#2f3a4f" },
    タキシード: { outfitColor: "#33343c", accent: "#3a3440" },
    白衣: { outfitColor: "#f1ece4", accent: "#3f6fae" },
    エプロン: { accent: "#f4f1ea" },
    オーバーオール: { outfitColor: "#4a6f9e", accent: "#f4f1ea" },
  },
  head: {
    麦わら帽子: { headColor: "#e0bd72" },
    ヘルメット: { headColor: "#d9a441" },
    王冠: { headColor: "#c9a24a" },
    ヘッドホン: { headColor: "#3a3440" },
    はちまき: { headColor: "#c4505e" },
  },
  neck: {
    ヘッドセット: { neckColor: "#3a3440" },
    社員証: { neckColor: "#3f6fae" },
    名札: { neckColor: "#3f6fae" },
    ネックレス: { neckColor: "#c9a24a" },
    ピアス: { neckColor: "#c9a24a" },
  },
};

/** パーツや色を1つ選んだときの組み合わせ。付きものの前髪と色も、固定していなければ合わせる */
export function withPart(parts: LookParts, key: LookKey, value: string, fixed: readonly LookKey[] = []): LookParts {
  const next: LookParts = { ...parts, [key]: value };
  // 顔を選び直したら、前の版の描き方をやめる
  if (key === "brow" || key === "mouth" || key === "mark") delete next.old;
  // 動物の耳は、髪の色にそろえる（髪の色を変えたときも、そろっていればついてくる）
  const earsFollow =
    (key === "head" && EARS.has(value)) || (key === "hair" && EARS.has(parts.head) && parts.headColor === parts.hair);
  if (earsFollow && !fixed.includes("headColor")) next.headColor = next.hair;
  if (!isPartKey(key)) return next;
  // 前の髪型に付きものの前髪だったときは、ふつうの前髪に戻す
  const own = key === "style" && parts.style ? STYLE_BANGS[parts.style] : undefined;
  const bangs = key === "style" ? (STYLE_BANGS[value] ?? (own === parts.bangs ? "ふんわり" : undefined)) : undefined;
  if (bangs && !fixed.includes("bangs")) next.bangs = bangs;
  for (const [k, c] of Object.entries(OWN_COLOR[key]?.[value] ?? {}) as [ColorKey, string][])
    if (!fixed.includes(k)) next[k] = c;
  return next;
}

/** おまかせで、その性別には出にくくするパーツ（選ぶことはできる） */
const RARE: Record<Gender, Partial<Record<PartKey, string[]>>> = {
  女性: {
    style: [
      "マッシュ",
      "センター分け",
      "七三分け",
      "短髪",
      "ツンツン",
      "ツーブロック",
      "オールバック",
      "リーゼント",
      "モヒカン",
      "坊主",
      "スキンヘッド",
    ],
    outfit: ["スーツ", "タキシード"],
  },
  男性: {
    style: [
      "ロング",
      "ミディアム",
      "ウェーブ",
      "姫カット",
      "三つ編み",
      "ポニーテール",
      "サイドテール",
      "ツインテール",
      "おだんご",
      "ツインおだんご",
      "ボブ",
      "外はねボブ",
    ],
    eyes: ["長いまつげ", "きらきら"],
    head: ["カチューシャ", "リボン", "花", "ヘアピン"],
    outfit: ["ワンピース", "ブラウス"],
    bottom: ["スカート", "ロングスカート"],
  },
};
/** よくある色（4回に3回はここから選ぶ） */
const COMMON: Partial<Record<ColorKey, string[]>> = {
  hair: ["黒", "黒", "焦げ茶", "焦げ茶", "茶", "茶", "栗色", "金", "グレー"],
  skin: ["色白", "桜色", "標準", "標準", "小麦"],
  eyeColor: ["茶", "茶", "黒", "黒", "灰色"],
  bottomColor: ["黒", "紺", "紺", "灰色", "茶"],
};
const pickOf = <T>(list: readonly T[], r: number): T => list[Math.floor(r * list.length)] as T;

function randomPart(k: PartKey, gender: Gender, rnd: () => number): string {
  const list = PARTS[k].filter((x) => !RARE[gender][k]?.includes(x));
  switch (k) {
    case "bangs":
      return pickOf(
        list.filter((x) => x !== "なし"),
        rnd(),
      );
    case "beard":
      return gender === "女性" || rnd() < 0.65 ? "なし" : pickOf(list, rnd());
    case "mark":
      if (rnd() < 0.6) return gender === "女性" ? "ほお紅" : "なし";
      return pickOf(
        list.filter((x) => x !== "しわ" && x !== "きず"),
        rnd(),
      );
    case "glasses":
    case "head":
    case "neck":
      if (rnd() < 0.7) return "なし";
      return pickOf(
        list.filter((x) => !["眼帯", "片めがね", "王冠", ...EARS].includes(x)),
        rnd(),
      );
    default:
      return pickOf(list, rnd());
  }
}
function randomColor(k: ColorKey, rnd: () => number): string {
  const common = COMMON[k];
  const name = common && rnd() < 0.75 ? pickOf(common, rnd()) : pickOf(COLORS[k], rnd())[0];
  return colorOf(k, name) ?? (COLORS[k][0] as Swatch)[1];
}

/** 見た目を作る。spec にある項目はその値を使い、ほかはおまかせ（乱数の種から決まる）にする */
export function generateLook(spec: LookSpec, seed: number, fixed: readonly LookKey[] = []): Appearance {
  const rnd = rng(seed);
  const gender = spec.gender ?? (rnd() < 0.5 ? "女性" : "男性");
  const given = [...PART_KEYS, ...COLOR_KEYS].filter((k) => spec[k]);
  let parts = {} as LookParts;
  for (const k of COLOR_KEYS) parts[k] = randomColor(k, rnd);
  // 前髪は髪型より先に決め、髪型に付きものの前髪があればそれに替える
  for (const k of ["bangs", ...PART_KEYS.filter((x) => x !== "bangs")] as PartKey[])
    parts = withPart(parts, k, randomPart(k, gender, rnd), given);
  for (const k of given) parts = withPart(parts, k, spec[k] as string, given);
  return { gender, parts, fixed: [...fixed], seed };
}

// ── 保存された見た目を読む ─────────────────────────────

const HEX = /^#[0-9a-f]{6}$/;
const isGender = (v: unknown): v is Gender => v === "女性" || v === "男性";
const isParts = (v: unknown): v is LookParts => {
  if (!v || typeof v !== "object") return false;
  const p = v as Record<string, unknown>;
  return (
    PART_KEYS.every((k) => typeof p[k] === "string" && (p[k] as string).length <= 20) &&
    COLOR_KEYS.every((k) => typeof p[k] === "string" && HEX.test(p[k] as string)) &&
    (p.old === undefined || isGender(p.old))
  );
};

/** 保存された値が見た目として使えるか */
export function isAppearance(v: unknown): v is Appearance {
  if (!v || typeof v !== "object") return false;
  const a = v as Partial<Appearance>;
  return isGender(a.gender) && typeof a.seed === "number" && Array.isArray(a.fixed) && isParts(a.parts);
}

/** v0.1.3 までの見た目：生成の条件と乱数の種から、描くたびにパーツを決めていた */
interface OldAppearance {
  gender: Gender;
  style: string;
  outfit: string;
  glasses: string;
  seed: number;
  tone: { hair: string; eye: string; skin: string };
}
const isOld = (v: unknown): v is OldAppearance => {
  if (!v || typeof v !== "object") return false;
  const a = v as Partial<OldAppearance>;
  return (
    isGender(a.gender) &&
    typeof a.style === "string" &&
    typeof a.outfit === "string" &&
    typeof a.glasses === "string" &&
    typeof a.seed === "number" &&
    Boolean(a.tone) &&
    [a.tone?.hair, a.tone?.eye, a.tone?.skin].every((c) => HEX.test(String(c)))
  );
};

const OLD_BANGS: Record<string, string[]> = {
  ロング: ["ふんわり", "ぱっつん", "ななめ", "まんなか分け"],
  ボブ: ["ふんわり", "ぱっつん"],
  ショート: ["ふんわり", "ななめ"],
  ポニーテール: ["ふんわり", "ななめ", "まんなか分け"],
  ツインテール: ["ふんわり", "ぱっつん"],
  おだんご: ["ふんわり", "ぱっつん", "ななめ"],
  短髪: ["短め"],
  七三分け: ["七三"],
  センター分け: ["センター分け"],
  マッシュ: ["重め"],
  ウルフ: ["すき"],
};
const OLD_SHIRT = ["#e3e9f0", "#ece4d6", "#cfe0e8", "#8fa6c2", "#b3c49b", "#d9c3c8"];
const OLD_OUTFIT_COLOR: Record<string, string[]> = {
  スーツ: ["#2f3a4f", "#3b3f49", "#4a3f3a", "#2f4a4a", "#4a4256"],
  シャツ: OLD_SHIRT,
  ブラウス: ["#f1ece4", "#e6d9ea", "#dbe7ef", "#f0dcd6"],
  カーディガン: ["#8a6a54", "#6c7f6a", "#7a6c8f", "#b58f6a", "#5f7088"],
  パーカー: ["#59677a", "#8a5a5a", "#5f7f6a", "#b3a58a", "#4b4b55"],
};
const OLD_ACCENT = ["#c4505e", "#3f6fae", "#d9a441", "#6b4fa0", "#3f8a6a"];

/** 前の版の見た目を、同じ絵になるパーツに直す（乱数は前の版が描いていたときと同じ順に引く） */
function fromOld(a: OldAppearance): Appearance {
  const rnd = rng(a.seed || 1);
  const fem = a.gender === "女性";
  const suit = a.outfit === "スーツ";
  const outfitColor = pickOf(OLD_OUTFIT_COLOR[a.outfit] ?? OLD_SHIRT, rnd());
  const accent = pickOf(OLD_ACCENT, rnd());
  const bangs = pickOf(OLD_BANGS[a.style] ?? ["ふんわり"], rnd());
  const pin = fem && a.style !== "ツインテール" && rnd() < 0.4;
  const blush = rnd() < 0.3;
  const tie = suit && !fem ? pickOf(OLD_ACCENT.slice(0, 3), rnd()) : undefined;
  const skirt = fem && (a.outfit === "ブラウス" || suit || rnd() < 0.4);
  const parts: LookParts = {
    style: a.style,
    bangs,
    beard: "なし",
    eyes: fem ? "ぱっちり" : "すっきり",
    brow: fem ? "ほそめ" : "ふつう",
    mouth: "小さく",
    mark: fem || blush ? "ほお紅" : "なし",
    outfit: suit && fem ? "スーツ（ネクタイなし）" : a.outfit,
    bottom: skirt ? "スカート" : "ズボン",
    glasses: a.glasses === "あり" ? "四角" : "なし",
    head: pin ? SMALL_PIN : "なし",
    neck: "なし",
    hair: a.tone.hair,
    skin: a.tone.skin,
    eyeColor: a.tone.eye,
    outfitColor,
    accent: tie ?? accent,
    bottomColor: suit ? shade(outfitColor, 0.15) : fem ? "#5a5f78" : "#3c3f4c",
    glassesColor: "#4a3a40",
    headColor: accent,
    neckColor: "#c9a24a",
    old: a.gender,
  };
  return { gender: a.gender, parts, fixed: [], seed: a.seed };
}
/** 前の版の小さな髪飾り（新しく選ぶことはできない） */
export const SMALL_PIN = "小さなヘアピン";

/** AIの案の見た目の条件を読む。選択肢にある値だけを残し、色は名前でも受け付ける。v0.1.3 までの書き方も読む */
export function parseLookSpec(v: unknown): LookSpec {
  if (!v || typeof v !== "object") return {};
  const raw = v as Record<string, unknown>;
  const o: Record<string, unknown> = { hair: raw.hairColor, eyeColor: raw.eye, ...raw };
  if (o.glasses === "あり") o.glasses = "四角";
  const out: LookSpec = isGender(o.gender) ? { gender: o.gender } : {};
  for (const k of PART_KEYS) {
    const x = o[k];
    if (typeof x === "string" && (PARTS[k] as string[]).includes(x)) out[k] = x;
  }
  for (const k of COLOR_KEYS) {
    const x = o[k];
    if (typeof x !== "string") continue;
    const c = colorOf(k, x) ?? x.toLowerCase();
    if (HEX.test(c)) out[k] = c;
  }
  return out;
}

/** 保存された見た目を読む。前の版の見た目は、同じ絵になるパーツに直す。読めなければ null */
export function readAppearance(v: unknown): Appearance | null {
  if (isAppearance(v)) return v;
  return isOld(v) ? fromOld(v) : null;
}

/** 見た目を短い文で表す */
export function lookSummary(a: Appearance): string {
  const p = a.parts;
  const hair = p.style === "スキンヘッド" ? undefined : colorName("hair", p.hair);
  const extra = [
    p.beard,
    p.glasses === "なし" || p.glasses === "サングラス" || p.glasses === "眼帯" || p.glasses === "片めがね"
      ? p.glasses
      : "メガネ",
    p.head,
    p.neck,
  ].filter((x) => x !== "なし");
  return [a.gender, hair ? `${p.style}（${hair}）` : p.style, p.outfit, ...extra].join("・");
}

// ── 役職ごとの背景色 ─────────────────────────────

/** アイコンと見た目の背景（メンバーはベージュ、CEOは薄い紫、部長は薄い緑、相談役は薄い青） */
export const POSITION_BG = {
  ceo: "#e9e1f4",
  advisor: "#dde7f4",
  manager: "#dbecdf",
  member: "#ebe6dc",
} as const;

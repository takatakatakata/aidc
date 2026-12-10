// 見た目のパーツを選ぶ画面の見本。#parts1・#parts2 を付けて開くと、パーツの一覧だけを並べる
import { POSITION_BG } from "../../packages/shared/src/look.ts";
import { H, type Look, NO_BANGS, NO_BOTTOM, PARTS, type Part, paint, W } from "./draw.ts";

type Key = keyof Look;
type Gender = "女性" | "男性";

const HAIR = [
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
const EYE = [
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
const SKIN = [
  ["色白", "#f8dfca"],
  ["桜色", "#f7d3c2"],
  ["標準", "#f2caa6"],
  ["小麦", "#dfac82"],
  ["日焼け", "#c98f62"],
  ["褐色", "#b37b56"],
  ["こげ茶", "#8a5a3e"],
  ["濃い茶", "#6a4330"],
];
const CLOTH = [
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
const ACC = [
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
const FRAME = [
  ["こげ茶", "#4a3a40"],
  ["黒", "#26242a"],
  ["赤", "#a3434c"],
  ["青", "#3f5f94"],
  ["金", "#b08a3c"],
];

interface Section {
  label: string;
  part?: Part;
  /** 絵の切り取り方：x, y, 幅, 高さ（ドット）と、1ドットの大きさ */
  crop?: [number, number, number, number, number];
  colors?: { key: Key; label: string; list: string[][] }[];
}
const TABS: { name: string; sections: Section[] }[] = [
  {
    name: "髪",
    sections: [
      {
        label: "髪型",
        part: "style",
        crop: [0, 0, 24, 31, 3],
        colors: [{ key: "hair", label: "髪の色", list: HAIR }],
      },
      { label: "前髪", part: "bangs", crop: [2, 1, 20, 20, 4] },
      { label: "ひげ", part: "beard", crop: [2, 2, 20, 20, 4] },
    ],
  },
  {
    name: "顔",
    sections: [
      { label: "肌の色", colors: [{ key: "skin", label: "肌の色", list: SKIN }] },
      { label: "目", part: "eyes", crop: [2, 1, 20, 20, 4], colors: [{ key: "eyeColor", label: "目の色", list: EYE }] },
      { label: "眉", part: "brow", crop: [2, 1, 20, 20, 4] },
      { label: "口", part: "mouth", crop: [2, 1, 20, 20, 4] },
      { label: "ほお・しるし", part: "mark", crop: [2, 1, 20, 20, 4] },
    ],
  },
  {
    name: "服",
    sections: [
      {
        label: "服",
        part: "outfit",
        crop: [2, 18, 20, 22, 3],
        colors: [
          { key: "outfitColor", label: "服の色", list: CLOTH },
          { key: "accent", label: "差し色", list: ACC },
        ],
      },
      {
        label: "ズボン・スカート",
        part: "bottom",
        crop: [3, 27, 18, 13, 4],
        colors: [{ key: "bottomColor", label: "色", list: CLOTH }],
      },
    ],
  },
  {
    name: "小物",
    sections: [
      {
        label: "メガネ",
        part: "glasses",
        crop: [2, 1, 20, 20, 4],
        colors: [{ key: "glassesColor", label: "色", list: FRAME }],
      },
      { label: "頭", part: "head", crop: [0, 0, 24, 20, 3], colors: [{ key: "headColor", label: "色", list: ACC }] },
      {
        label: "首もと・耳",
        part: "neck",
        crop: [2, 4, 20, 27, 3],
        colors: [{ key: "neckColor", label: "色", list: ACC }],
      },
    ],
  },
];
const SECTIONS = TABS.flatMap((t) => t.sections);

let look: Look = {
  skin: "#f2caa6",
  eyes: "ぱっちり",
  eyeColor: "#3f8c62",
  brow: "ほそめ",
  mouth: "ほほえみ",
  mark: "ほお紅",
  beard: "なし",
  style: "三つ編み",
  bangs: "ふんわり",
  hair: "#8f4a36",
  outfit: "エプロン",
  outfitColor: "#6c8a5f",
  accent: "#f4f1ea",
  bottom: "スカート",
  bottomColor: "#7c818c",
  glasses: "なし",
  glassesColor: "#4a3a40",
  head: "ベレー帽",
  headColor: "#c4505e",
  neck: "なし",
  neckColor: "#c9a24a",
};

export function canvasOf(l: Look, part: Part | undefined, crop: [number, number, number, number, number]) {
  const [x0, y0, w, h, k] = crop;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  c.style.width = `${w * k}px`;
  c.style.height = `${h * k}px`;
  const g = c.getContext("2d") as CanvasRenderingContext2D;
  paint(l, part).forEach((row, y) => {
    row.forEach((v, x) => {
      if (!v) return;
      g.fillStyle = v;
      g.fillRect(x - x0, y - y0, 1, 1);
    });
  });
  return c;
}

type Child = Node | string | false | undefined;
function el(tag: string, props: Record<string, unknown> = {}, ...children: Child[]): HTMLElement {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "onclick" || k === "oninput" || k === "onchange") (n as never as Record<string, unknown>)[k] = v;
    else if (v === true) n.setAttribute(k, "");
    else if (v !== false && v !== undefined) n.setAttribute(k, String(v));
  }
  n.append(...(children.filter(Boolean) as (Node | string)[]));
  return n;
}
const icon = (d: string) => {
  const t = document.createElement("template");
  t.innerHTML = `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
  return t.content.firstChild as Node;
};
const LOCK = "M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3";
const UNLOCK = "M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 6.8-1";
const DICE = "M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5";
const BACK = "M9 14l-5-5 5-5M4 9h10a6 6 0 0 1 0 12h-3";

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
const OWN_COLOR: Record<string, Partial<Look>> = {
  スーツ: { outfitColor: "#2f3a4f" },
  タキシード: { outfitColor: "#33343c", accent: "#3a3440" },
  白衣: { outfitColor: "#f1ece4", accent: "#3f6fae" },
  エプロン: { accent: "#f4f1ea" },
  オーバーオール: { outfitColor: "#4a6f9e", accent: "#f4f1ea" },
  麦わら帽子: { headColor: "#e0bd72" },
  ヘルメット: { headColor: "#d9a441" },
  王冠: { headColor: "#c9a24a" },
  ヘッドホン: { headColor: "#3a3440" },
  はちまき: { headColor: "#c4505e" },
  ヘッドセット: { neckColor: "#3a3440" },
  社員証: { neckColor: "#3f6fae" },
  名札: { neckColor: "#3f6fae" },
  ネックレス: { neckColor: "#c9a24a" },
  ピアス: { neckColor: "#c9a24a" },
};
/** パーツを選んだときの見た目（固定していない色と前髪は、選んだパーツに合わせる） */
function withPart(l: Look, p: Part, v: string): Look {
  const next: Look = { ...l, [p]: v };
  if (p === "style" && STYLE_BANGS[v] && !locked.has("bangs")) next.bangs = STYLE_BANGS[v] as string;
  for (const [k, c] of Object.entries(OWN_COLOR[v] ?? {}))
    if (!locked.has(k as Key) && !(p === "style" || p === "bangs")) (next as never as Record<string, string>)[k] = c;
  return next;
}

// ── おまかせ（ランダム） ──
const locked = new Set<Key>();
let gender: Gender = "女性";
const history: string[] = [];
let tab = 0;
let bg: keyof typeof POSITION_BG = "member";

const pick = <T>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)] as T;
const FEM_ONLY = [
  "ロング",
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
];
const MALE_ONLY = [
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
];
/** 髪・肌・目は、よくある色を出やすくする */
const COMMON: Partial<Record<Key, string[]>> = {
  hair: ["黒", "黒", "焦げ茶", "焦げ茶", "茶", "茶", "栗色", "金", "グレー"],
  skin: ["色白", "桜色", "標準", "標準", "小麦"],
  eyeColor: ["茶", "茶", "黒", "黒", "灰色"],
};
function randomColor(k: Key, list: string[][]): string {
  const common = COMMON[k];
  const name = common && Math.random() < 0.75 ? pick(common) : pick(list)[0];
  return list.find((x) => x[0] === name)?.[1] as string;
}
function randomPart(k: Part): string {
  const fem = gender === "女性";
  const all = PARTS[k];
  if (k === "style") return pick(all.filter((x) => !(fem ? MALE_ONLY : FEM_ONLY).includes(x)));
  if (k === "eyes") return pick(all.filter((x) => fem || !["長いまつげ", "きらきら"].includes(x)));
  if (k === "bottom") return fem ? pick(all) : pick(["ズボン", "ズボン", "ズボン", "ハーフパンツ"]);
  if (k === "outfit") return pick(all.filter((x) => fem || !["ワンピース", "ブラウス"].includes(x)));
  if (k === "bangs") return pick(all.filter((x) => x !== "なし"));
  if (k === "beard") return fem || Math.random() < 0.65 ? "なし" : pick(all);
  if (k === "mark")
    return Math.random() < 0.6 ? (fem ? "ほお紅" : "なし") : pick(all.filter((x) => x !== "しわ" && x !== "きず"));
  if (k === "head" || k === "glasses" || k === "neck")
    return Math.random() < 0.7 ? "なし" : pick(all.filter((x) => !["眼帯", "片めがね", "王冠", "ねこ耳"].includes(x)));
  return pick(all);
}
function randomize() {
  history.push(JSON.stringify(look));
  let next = { ...look };
  for (const s of SECTIONS)
    for (const c of s.colors ?? []) if (!locked.has(c.key)) next[c.key] = randomColor(c.key, c.list);
  for (const k of [
    "bangs",
    "style",
    "outfit",
    "bottom",
    "eyes",
    "brow",
    "mouth",
    "mark",
    "beard",
    "glasses",
    "head",
    "neck",
  ] as const)
    if (!locked.has(k)) next = withPart(next, k, randomPart(k));
  look = next;
  render();
}
function set(k: Key, v: string) {
  history.push(JSON.stringify(look));
  look = k in PARTS ? withPart(look, k as Part, v) : { ...look, [k]: v };
  locked.add(k);
  render();
}
const toggle = (k: Key) => {
  if (locked.has(k)) locked.delete(k);
  else locked.add(k);
  render();
};

/** その項目がいまの組み合わせで使えないときの理由 */
function blocked(s: Section): string | undefined {
  if (s.part === "bangs" && NO_BANGS.has(look.style)) return `「${look.style}」には前髪がありません`;
  if (s.part === "bottom" && NO_BOTTOM.has(look.outfit)) return `「${look.outfit}」は足元まであるため選べません`;
  return undefined;
}

const lockButton = (k: Key, label: string) =>
  el(
    "button",
    {
      type: "button",
      class: locked.has(k) ? "lk on" : "lk",
      "aria-pressed": locked.has(k),
      "aria-label": `${label}を固定`,
      onclick: () => toggle(k),
    },
    icon(locked.has(k) ? LOCK : UNLOCK),
    locked.has(k) ? "固定中" : "固定する",
  );

function colorRow(c: { key: Key; label: string; list: string[][] }, group: string) {
  const now = look[c.key];
  const known = c.list.some((x) => x[1] === now);
  return el(
    "div",
    { class: "crow" },
    el("span", { class: "cl" }, c.label),
    el(
      "div",
      { class: "sws", role: "group", "aria-label": `${group}の${c.label}` },
      ...c.list.map(([name, color]) =>
        el("button", {
          type: "button",
          class: now === color ? "sw-c on" : "sw-c",
          style: `background:${color}`,
          title: name,
          "aria-label": `${c.label} ${name}`,
          "aria-pressed": now === color,
          onclick: () => set(c.key, color as string),
        }),
      ),
      el(
        "label",
        { class: known ? "free" : "free on" },
        el("input", {
          type: "color",
          value: now,
          "aria-label": `${c.label}を自由に選ぶ`,
          onchange: (e: Event) => set(c.key, (e.target as HTMLInputElement).value),
        }),
        "自由に選ぶ",
      ),
    ),
    lockButton(c.key, c.label),
  );
}

function section(s: Section) {
  const why = blocked(s);
  const p = s.part;
  return el(
    "section",
    { class: "ps" },
    p &&
      el(
        "div",
        { class: "ph" },
        el("h3", {}, s.label),
        el("span", { class: "now" }, why ? "" : look[p]),
        lockButton(p, s.label),
      ),
    ...(s.colors ?? []).map((c) => colorRow(c, s.label)),
    why ? el("p", { class: "why" }, why) : undefined,
    p && !why
      ? el(
          "div",
          { class: "pg", role: "group", "aria-label": s.label },
          ...PARTS[p].map((v) =>
            el(
              "button",
              {
                type: "button",
                class: look[p] === v ? "pt on" : "pt",
                "aria-pressed": look[p] === v,
                onclick: () => set(p, v),
              },
              canvasOf({ ...withPart(look, p, v), ...thumbFix(p) }, p, s.crop as never),
              el("span", {}, v),
            ),
          ),
        )
      : undefined,
  );
}
/** 前髪の絵では、前髪を付けられる髪型にそろえて描く */
const thumbFix = (p: Part): Partial<Look> =>
  p === "bangs" ? { style: "ショート" } : p === "bottom" ? { outfit: "シャツ" } : {};

function render() {
  const root = document.getElementById("root") as HTMLElement;
  const body = document.querySelector(".pick");
  const top = body?.scrollTop ?? 0;
  root.replaceChildren(
    el(
      "div",
      { class: "sheet wide ed", role: "dialog", "aria-label": "見た目を選ぶ" },
      el("header", {}, el("div", { class: "sheet-title" }, el("h2", {}, "見た目を選ぶ"), el("p", {}, "新規雇用"))),
      el(
        "div",
        { class: "cols" },
        el(
          "aside",
          { class: "pv", "aria-label": "できあがり" },
          el(
            "div",
            { class: "views" },
            el(
              "div",
              { class: "fig", style: `background:${POSITION_BG[bg]}` },
              canvasOf(look, undefined, [0, 0, W, H, 7]),
            ),
            el(
              "div",
              { class: "icons" },
              ...([40, 32, 24] as const).map((n) => {
                const c = canvasOf(look, undefined, [0, -1, 24, 24, n / 24]);
                c.className = "av";
                c.style.background = POSITION_BG[bg];
                return c;
              }),
              el("span", {}, "Messageでの大きさ"),
            ),
          ),
          el(
            "div",
            { class: "acts" },
            el(
              "div",
              { class: "seg", role: "group", "aria-label": "性別" },
              ...(["女性", "男性"] as const).map((g) =>
                el(
                  "button",
                  {
                    type: "button",
                    class: gender === g ? "active" : "",
                    "aria-pressed": gender === g,
                    onclick: () => {
                      gender = g;
                      render();
                    },
                  },
                  g,
                ),
              ),
            ),
            el("button", { type: "button", class: "btn", onclick: randomize }, icon(DICE), "おまかせで作る"),
            el(
              "button",
              {
                type: "button",
                class: "btn",
                disabled: history.length === 0,
                onclick: () => {
                  const prev = history.pop();
                  if (prev) look = JSON.parse(prev);
                  render();
                },
              },
              icon(BACK),
              "1つ戻す",
            ),
          ),
          el(
            "p",
            { class: "lkhelp" },
            "絵を押すと、その場で変わります。「おまかせで作る」では、固定したところは変わりません。自分で選んだところは自動で固定されます。性別は「おまかせで作る」で出やすいパーツを変えるだけで、どのパーツも選べます。",
          ),
        ),
        el(
          "div",
          { class: "parts" },
          el(
            "div",
            { class: "seg tabs", role: "group", "aria-label": "パーツの種類" },
            ...TABS.map((t, i) =>
              el(
                "button",
                {
                  type: "button",
                  class: tab === i ? "active" : "",
                  "aria-pressed": tab === i,
                  onclick: () => {
                    tab = i;
                    render();
                    document.querySelector(".pick")?.scrollTo(0, 0);
                  },
                },
                t.name,
              ),
            ),
          ),
          el("div", { class: "pick" }, ...(TABS[tab] as (typeof TABS)[number]).sections.map(section)),
        ),
      ),
      el(
        "footer",
        {},
        el("button", { type: "button", class: "btn" }, "キャンセル"),
        el("button", { type: "button", class: "btn primary" }, "この見た目にする"),
      ),
    ),
  );
  document.querySelector(".pick")?.scrollTo(0, top);
}

// ── パーツの一覧 ──
function partsSheet(tabs: typeof TABS) {
  const base: Look = {
    ...look,
    style: "ショート",
    bangs: "ふんわり",
    hair: "#7d5334",
    outfit: "シャツ",
    outfitColor: "#4a6f9e",
    accent: "#c4505e",
    bottom: "ズボン",
    bottomColor: "#4a4f60",
    glasses: "なし",
    head: "なし",
    neck: "なし",
    mark: "なし",
  };
  const colorFor = (p: Part, v: string): Partial<Look> => ({
    ...(p === "outfit" && v === "Tシャツ" ? { accent: "#dfbb62" } : {}),
    ...(p === "neck" && v === "マフラー" ? { neckColor: "#c4505e" } : {}),
  });
  document.body.style.overflow = "auto";
  const total = tabs.flatMap((t) => t.sections).reduce((n, s) => n + (s.part ? PARTS[s.part].length : 0), 0);
  (document.getElementById("root") as HTMLElement).replaceChildren(
    el(
      "div",
      { class: "all" },
      el("h1", {}, `選べるパーツ：${tabs.map((t) => t.name).join("・")}`),
      el("p", { class: "muted" }, `${total} 種類。それぞれ左がパーツだけの絵、右が付けたところです`),
      ...tabs
        .flatMap((t) => t.sections)
        .filter((s) => s.part)
        .map((s) => {
          const p = s.part as Part;
          return el(
            "section",
            {},
            el("h2", {}, s.label, el("small", {}, `${PARTS[p].length} 種類`)),
            el(
              "div",
              { class: "ag" },
              ...PARTS[p].map((v) => {
                const l = withPart({ ...base, ...colorFor(p, v) }, p, v);
                const b = p === "bangs" ? { ...l, style: "ショート" } : l;
                return el(
                  "div",
                  { class: "ac" },
                  el(
                    "div",
                    { class: "pair" },
                    canvasOf(b, p, s.crop as never),
                    canvasOf(
                      b,
                      undefined,
                      p === "outfit" || p === "bottom" || p === "style" ? [0, 0, 24, 40, 2.5] : [0, 0, 24, 30, 3],
                    ),
                  ),
                  el("span", {}, v),
                );
              }),
            ),
          );
        }),
    ),
  );
}

/** 組み合わせの例（いろいろな人） */
const PEOPLE: [string, Partial<Look>][] = [
  ["カフェの店員", {}],
  [
    "ベテラン",
    {
      skin: "#f2caa6",
      eyes: "細目",
      brow: "太め",
      mouth: "まっすぐ",
      mark: "しわ",
      beard: "口ひげ",
      style: "オールバック",
      hair: "#b9bcc6",
      outfit: "ベスト",
      outfitColor: "#33343c",
      accent: "#a94a4a",
      bottom: "ズボン",
      bottomColor: "#33343c",
      glasses: "細ぶち",
      head: "なし",
    },
  ],
  [
    "研究者",
    {
      eyes: "ジト目",
      eyeColor: "#7656ac",
      brow: "まっすぐ",
      mouth: "小さく",
      mark: "目元のほくろ",
      style: "ウェーブ",
      bangs: "片目かくれ",
      hair: "#7a5f9e",
      outfit: "白衣",
      outfitColor: "#f1ece4",
      accent: "#4a6f9e",
      bottom: "ズボン",
      bottomColor: "#33343c",
      glasses: "下ぶち",
      head: "なし",
    },
  ],
  [
    "現場の人",
    {
      skin: "#c98f62",
      eyes: "つり目",
      eyeColor: "#34303c",
      brow: "きりっと",
      mouth: "笑う",
      mark: "ばんそうこう",
      beard: "無精ひげ",
      style: "短髪",
      bangs: "短め",
      hair: "#2b2832",
      outfit: "作業着",
      outfitColor: "#4a6f9e",
      accent: "#dfbb62",
      bottom: "ズボン",
      bottomColor: "#4a6f9e",
      glasses: "なし",
      head: "ヘルメット",
      headColor: "#e3b53c",
    },
  ],
  [
    "音楽好き",
    {
      skin: "#8a5a3e",
      eyes: "つぶら",
      brow: "ふつう",
      mouth: "笑う",
      mark: "なし",
      style: "アフロ",
      bangs: "なし",
      hair: "#4b3327",
      outfit: "アロハ",
      outfitColor: "#cf8350",
      accent: "#dfbb62",
      bottom: "ハーフパンツ",
      bottomColor: "#c9ccd2",
      glasses: "サングラス",
      glassesColor: "#26242a",
      head: "ヘッドホン",
      headColor: "#3f8a6a",
    },
  ],
  [
    "旅館のおかみ",
    {
      skin: "#f8dfca",
      eyes: "にっこり",
      brow: "ほそめ",
      mouth: "ほほえみ",
      mark: "ほお紅",
      style: "おだんご",
      bangs: "七三",
      hair: "#2b2832",
      outfit: "和服",
      outfitColor: "#7a6c8f",
      accent: "#d9a441",
      glasses: "なし",
      head: "花",
      headColor: "#dd8fa6",
    },
  ],
  [
    "ゲーム好き",
    {
      eyes: "たれ目",
      eyeColor: "#4ea3bd",
      brow: "困り",
      mouth: "ねこ口",
      mark: "そばかす",
      style: "外はねボブ",
      bangs: "ぱっつん",
      hair: "#7fb4d0",
      outfit: "パーカー",
      outfitColor: "#33343c",
      bottom: "スカート",
      bottomColor: "#a94a4a",
      glasses: "なし",
      head: "ねこ耳",
      neck: "ヘッドセット",
      neckColor: "#c4505e",
    },
  ],
  [
    "営業",
    {
      eyes: "すっきり",
      eyeColor: "#7a4b2e",
      brow: "ふつう",
      mouth: "ほほえみ",
      mark: "なし",
      style: "ツンツン",
      bangs: "すき",
      hair: "#d8b05e",
      outfit: "スーツ",
      outfitColor: "#2f3a4f",
      accent: "#c4505e",
      bottom: "ズボン",
      bottomColor: "#2f3a4f",
      glasses: "なし",
      head: "なし",
      neck: "社員証",
      neckColor: "#3f6fae",
    },
  ],
  [
    "社長風",
    {
      eyes: "すっきり",
      eyeColor: "#34303c",
      brow: "太め",
      mouth: "への字",
      mark: "しわ",
      beard: "カイゼル",
      style: "スキンヘッド",
      hair: "#4b3327",
      outfit: "タキシード",
      outfitColor: "#33343c",
      accent: "#26242a",
      bottom: "ズボン",
      bottomColor: "#33343c",
      glasses: "片めがね",
      head: "なし",
    },
  ],
  [
    "農家",
    {
      skin: "#dfac82",
      eyes: "にっこり",
      brow: "ふつう",
      mouth: "笑う",
      mark: "そばかす",
      beard: "フルひげ",
      style: "パーマ",
      bangs: "短め",
      hair: "#cf7b3a",
      outfit: "オーバーオール",
      outfitColor: "#4a6f9e",
      accent: "#a94a4a",
      glasses: "なし",
      head: "麦わら帽子",
      headColor: "#e0bd72",
    },
  ],
];
function people(list: [string, Partial<Look>][]) {
  const plain: Look = { ...look, beard: "なし", neck: "なし", mark: "なし" };
  document.body.style.overflow = "auto";
  (document.getElementById("root") as HTMLElement).replaceChildren(
    el(
      "div",
      { class: "all" },
      el("h1", {}, "組み合わせの例"),
      el("p", { class: "muted" }, "新しいパーツを使った社員の例です"),
      el(
        "div",
        { class: "people" },
        ...list.map(([name, o]) =>
          el(
            "div",
            {},
            el(
              "div",
              { class: "fig", style: `background:${POSITION_BG.member}` },
              canvasOf({ ...plain, ...o }, undefined, [-2, -2, 28, 44, 5]),
            ),
            el("span", {}, name),
          ),
        ),
      ),
    ),
  );
}

if (location.hash === "#parts1") partsSheet(TABS.slice(0, 2));
else if (location.hash === "#parts2") partsSheet(TABS.slice(2));
else if (location.hash === "#try")
  people(
    (
      [
        ["たれ目", { eyes: "たれ目" }],
        ["ねこ口", { mouth: "ねこ口" }],
      ] as [string, Partial<Look>][]
    ).map(([n, o]) => [n, { ...o, head: "なし", bangs: "まんなか分け" }]),
  );
else if (location.hash === "#people") people(PEOPLE);
else if (location.hash === "#random") {
  const list: [string, Partial<Look>][] = [];
  for (let i = 0; i < 20; i++) {
    gender = i < 10 ? "女性" : "男性";
    randomize();
    list.push([gender, look]);
  }
  people(list);
} else {
  Object.assign(globalThis, {
    randomize,
    sample: (o: { tab?: number; look?: Partial<Look>; lock?: Key[] }) => {
      tab = o.tab ?? tab;
      look = { ...look, ...o.look };
      for (const k of o.lock ?? []) locked.add(k);
      render();
    },
  });
  bg = "member";
  render();
}

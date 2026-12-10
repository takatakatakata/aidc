// 社員の見た目の点検：本番の描き方（look-paint.ts）で、パーツの一覧・後ろ姿・動き・おまかせの社員を並べる
import {
  generateLook,
  type LookParts,
  PART_KEYS,
  PARTS,
  type PartKey,
  withPart,
} from "../../packages/shared/src/look.ts";
import { type Grid, paintLook, paintPart } from "../../packages/shared/src/look-paint.ts";

const LABEL: Record<PartKey, string> = {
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
const ACTS = ["stand", "walk", "type", "read", "hold", "talk", "reach", "stretch", "cheer", "drink", "think"];

function el(tag: string, cls: string, ...children: (Node | string)[]) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  n.append(...children);
  return n;
}
function draw(grid: Grid, scale: number) {
  const c = document.createElement("canvas");
  c.width = 28;
  c.height = 44;
  c.style.width = `${28 * scale}px`;
  c.style.height = `${44 * scale}px`;
  const g = c.getContext("2d") as CanvasRenderingContext2D;
  grid.forEach((row, y) => {
    row.forEach((v, x) => {
      if (!v) return;
      g.fillStyle = v;
      g.fillRect(x, y, 1, 1);
    });
  });
  return c;
}

const base: LookParts = generateLook(
  {
    gender: "女性",
    style: "ショート",
    bangs: "ふんわり",
    beard: "なし",
    eyes: "ぱっちり",
    brow: "ほそめ",
    mouth: "ほほえみ",
    mark: "なし",
    outfit: "シャツ",
    bottom: "ズボン",
    glasses: "なし",
    head: "なし",
    neck: "なし",
    hair: "#7d5334",
    skin: "#f2caa6",
    eyeColor: "#3f8c62",
    outfitColor: "#4a6f9e",
    accent: "#c4505e",
    bottomColor: "#4a4f60",
    headColor: "#c4505e",
    neckColor: "#c9a24a",
  },
  1,
).parts;
const card = (name: string, ...c: Node[]) => el("div", "card", el("div", "row", ...c), el("span", "", name));
const section = (title: string, ...c: Node[]) => el("section", "", el("h2", "", title), el("div", "grid", ...c));

const VIEWS: Record<string, () => Node[]> = {
  // パーツだけ・付けたところ・後ろ姿
  parts: () =>
    PART_KEYS.map((k) =>
      section(
        `${LABEL[k]}（${PARTS[k].length}）`,
        ...PARTS[k].map((v) => {
          const l = withPart(base, k, v);
          const back = ["style", "outfit", "bottom", "head", "neck"].includes(k);
          return card(
            v,
            draw(paintPart(l, k), 2),
            draw(paintLook(l), 2),
            ...(back ? [draw(paintLook(l, { back: true }), 2)] : []),
          );
        }),
      ),
    ),
  // オフィスでの動き
  acts: () =>
    (
      [
        ["三つ編み", "エプロン", "ベレー帽"],
        ["アフロ", "Tシャツ", "ヘッドホン"],
        ["スキンヘッド", "和服", "なし"],
        ["ウェーブ", "白衣", "なし"],
        ["短髪", "作業着", "ヘルメット"],
        ["ツインおだんご", "ワンピース", "なし"],
        ["リーゼント", "ベスト", "なし"],
        ["ツーブロック", "オーバーオール", "麦わら帽子"],
      ] as const
    ).map(([style, outfit, head]) => {
      let l = base;
      for (const [k, v] of [
        ["style", style],
        ["outfit", outfit],
        ["head", head],
        ["beard", style === "スキンヘッド" ? "フルひげ" : "なし"],
        ["neck", style === "ウェーブ" ? "社員証" : style === "リーゼント" ? "マフラー" : "なし"],
        ["bottom", style === "ウェーブ" ? "ロングスカート" : style === "アフロ" ? "ハーフパンツ" : "ズボン"],
      ] as const)
        l = withPart(l, k, v);
      return section(
        [style, outfit, head].join("・"),
        ...ACTS.flatMap((act) => {
          const seated = act === "type";
          const pose = { act, seated, frame: 1, seed: 1, mouth: act === "talk" ? (2 as const) : (0 as const) };
          const list = [card(act, draw(paintLook(l, pose), 2))];
          if (act === "walk" || act === "reach" || act === "type")
            list.push(card(`${act} 後ろ`, draw(paintLook(l, { ...pose, back: true }), 2)));
          return list;
        }),
        card("blink", draw(paintLook(l, { blink: true }), 2)),
      );
    }),
  random: () =>
    (["女性", "男性"] as const).map((gender) =>
      section(
        `おまかせ（${gender}）`,
        ...Array.from({ length: 24 }, (_, i) =>
          card(String(i + 1), draw(paintLook(generateLook({ gender }, i + 1).parts), 3)),
        ),
      ),
    ),
};
document.body.append(...(VIEWS[location.hash.slice(1)]?.() ?? []));

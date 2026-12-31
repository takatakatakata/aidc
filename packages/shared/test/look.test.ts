import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  COLOR_KEYS,
  type Grid,
  generateLook,
  HEADROOM,
  isAppearance,
  officeSpritePixels,
  PART_KEYS,
  PARTS,
  paintPart,
  parseLookSpec,
  readAppearance,
  spritePixels,
  withPart,
} from "../src/index.ts";

const hash = (g: Grid) => createHash("sha1").update(JSON.stringify(g)).digest("hex").slice(0, 16);

describe("前の版（v0.1.3 まで）の見た目", () => {
  // 前の版の描き方で作った絵の記録（髪型・服・性別・メガネを一通り含む）
  const records = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/old-looks.json"), "utf8")) as Record<
    string,
    unknown
  >[];
  // スカートの社員の靴の高さは正面の絵とオフィスで違っていたのをそろえたので、オフィスの絵では足元を比べない
  const office = (g: Grid) => hash(g.slice(HEADROOM, HEADROOM + 40));

  it("引き継いだ社員は、前の版と同じ絵になる", () => {
    expect(records.length).toBeGreaterThan(40);
    for (const r of records) {
      const a = readAppearance(r.look);
      if (!a) throw new Error("読めない");
      expect({
        look: r.look,
        full: hash(spritePixels(a.parts, true)),
        icon: hash(spritePixels(a.parts)),
        type: office(officeSpritePixels(a, { act: "type", seated: true, frame: 1 })),
        talk: office(officeSpritePixels(a, { act: "talk", mouth: 2, blink: true })),
        cheer: office(officeSpritePixels(a, { act: "cheer" })),
        reach: office(officeSpritePixels(a, { act: "reach", back: true })),
      }).toEqual(r);
    }
  });

  it("引き継いだ見た目は、新しい形で保存できる", () => {
    const a = readAppearance(records[0]?.look);
    expect(isAppearance(JSON.parse(JSON.stringify(a)))).toBe(true);
  });

  it("壊れた値は見た目として読まない", () => {
    for (const v of [null, 1, {}, { gender: "女性" }, { ...generateLook({}, 1), parts: { style: "ボブ" } }])
      expect(readAppearance(v)).toBeNull();
  });
});

describe("見た目を作る", () => {
  it("同じ種からは同じ見た目になり、違う種では変わる", () => {
    expect(generateLook({}, 5)).toEqual(generateLook({}, 5));
    expect(generateLook({}, 5).parts).not.toEqual(generateLook({}, 6).parts);
  });

  it("おまかせの組み合わせは、どれも保存できる", () => {
    for (let i = 1; i <= 300; i++) {
      const a = generateLook({}, i);
      expect(isAppearance(a)).toBe(true);
      for (const k of PART_KEYS) expect(PARTS[k]).toContain(a.parts[k]);
    }
  });

  it("指定した項目は、パーツに付きものの前髪や色でも変わらない", () => {
    for (let i = 1; i <= 50; i++) {
      const a = generateLook({ style: "七三分け", bangs: "ぱっつん", outfit: "白衣", outfitColor: "#123456" }, i);
      expect(a.parts).toMatchObject({ style: "七三分け", bangs: "ぱっつん", outfit: "白衣", outfitColor: "#123456" });
    }
  });

  it("髪型を選ぶと付きものの前髪になり、固定した前髪は変わらない", () => {
    const p = generateLook({ bangs: "すき" }, 1).parts;
    expect(withPart(p, "style", "マッシュ").bangs).toBe("重め");
    expect(withPart(p, "style", "マッシュ", ["bangs"]).bangs).toBe("すき");
    // 付きものの前髪のない髪型に替えると、ふつうの前髪に戻る
    expect(withPart(withPart(p, "style", "アフロ"), "style", "ロング").bangs).toBe("ふんわり");
  });

  it("動物の耳は髪の色にそろい、色を固定すると変わらない", () => {
    const p = generateLook({ head: "なし", hair: "#2b2832", headColor: "#c4505e" }, 1).parts;
    const cat = withPart(p, "head", "ねこ耳");
    expect(cat.headColor).toBe("#2b2832");
    expect(withPart(cat, "hair", "#d8b05e").headColor).toBe("#d8b05e");
    expect(withPart(withPart(cat, "headColor", "#f4f1ea"), "hair", "#d8b05e").headColor).toBe("#f4f1ea");
    expect(withPart(p, "head", "うさ耳", ["headColor"]).headColor).toBe("#c4505e");
  });

  it("AIの案は、選択肢にある値だけを読む", () => {
    expect(
      parseLookSpec({ gender: "女性", style: "三つ編み", head: "かぶと", hair: "栗色", skin: "#ABCDEF", accent: 1 }),
    ).toEqual({ gender: "女性", style: "三つ編み", hair: "#8f4a36", skin: "#abcdef" });
    // 前の版の書き方
    expect(parseLookSpec({ hairColor: "金", eye: "青", glasses: "あり" })).toEqual({
      hair: "#d8b05e",
      eyeColor: "#3f74b8",
      glasses: "四角",
    });
  });
});

describe("見た目を描く", () => {
  const base = generateLook({ style: "ショート", bangs: "ふんわり", outfit: "シャツ", head: "なし", neck: "なし" }, 3);

  it("どの選択肢も、ほかの選択肢と違う絵になる（同じ絵の選択肢を並べない）", () => {
    for (const k of PART_KEYS) {
      const seen = new Map<string, string>();
      for (const v of PARTS[k]) {
        const h = hash(paintPart({ ...base.parts, [k]: v }, k));
        expect(`${k}:${v}=${seen.get(h) ?? ""}`).toBe(`${k}:${v}=`);
        seen.set(h, v);
      }
    }
  });

  it("色を変えると絵が変わる", () => {
    const parts = {
      ...base.parts,
      eyes: "ぱっちり",
      glasses: "四角",
      head: "キャップ",
      neck: "名札",
      outfit: "スーツ",
    };
    for (const k of COLOR_KEYS)
      expect(hash(spritePixels({ ...parts, [k]: "#12ab34" }, true))).not.toBe(hash(spritePixels(parts, true)));
  });

  it("動物の耳も、選んだ色で描く", () => {
    for (const head of ["ねこ耳", "いぬ耳", "うさ耳"])
      for (const back of [false, true]) {
        const draw = (headColor: string) =>
          hash(officeSpritePixels({ ...base, parts: { ...base.parts, head, headColor } }, { act: "stand", back }));
        expect(draw("#f4f1ea")).not.toBe(draw("#2b2832"));
      }
  });

  it("つかまれているときは、どの服でも手足を交互に動かす", () => {
    for (const outfit of PARTS.outfit)
      for (const bottom of PARTS.bottom) {
        const a = { ...base, parts: { ...base.parts, outfit, bottom } };
        const frames = [0, 1, 2, 3].map((frame) => hash(officeSpritePixels(a, { act: "held", frame })));
        // 右、真ん中、左、真ん中の順に動く
        expect(frames[1]).toBe(frames[3]);
        expect(new Set(frames).size, `${outfit}・${bottom}`).toBe(3);
        expect(frames).not.toContain(hash(officeSpritePixels(a, { act: "stand" })));
      }
  });

  it("座っているときは、どの服でも足元を描かない", () => {
    for (const outfit of PARTS.outfit)
      for (const bottom of PARTS.bottom)
        for (const back of [false, true]) {
          const g = officeSpritePixels(
            { ...base, parts: { ...base.parts, outfit, bottom } },
            { act: "type", seated: true, back },
          );
          expect(g.slice(HEADROOM + 37).every((row) => row.every((c) => c === null))).toBe(true);
        }
  });
});

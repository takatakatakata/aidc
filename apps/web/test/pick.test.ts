import { describe, expect, it } from "vitest";
import { distToRect, pickNearest, pinchView, TOUCH_BOX } from "../src/office/pick.ts";

// 指で社員を選ぶ計算と、2本指の拡大・縮小（要件「タブレットからの操作」のオフィスの操作）

const person = (id: string, x: number, y: number, w = 12, h = 20) => ({ id, x, y, w, h });

describe("押した位置に最も近い社員", () => {
  it("絵の中を押せば、その社員を選ぶ", () => {
    expect(pickNearest([person("a", 100, 100), person("b", 140, 100)], 105, 110)).toBe("a");
  });

  it("絵の外でも、44pt四方の範囲に入っていれば最も近い社員を選ぶ", () => {
    const list = [person("a", 100, 100), person("b", 130, 100)];
    // a の右端（112）から 6pt、b の左端（130）から 12pt
    expect(pickNearest(list, 118, 110)).toBe("a");
    expect(pickNearest(list, 125, 110)).toBe("b");
  });

  it("44pt四方の範囲に誰もいなければ選ばない", () => {
    const list = [person("a", 100, 100)];
    expect(pickNearest(list, 112 + TOUCH_BOX / 2 + 1, 110)).toBeUndefined();
    expect(pickNearest(list, 112 + TOUCH_BOX / 2 - 1, 110)).toBe("a");
    expect(pickNearest([], 0, 0)).toBeUndefined();
  });

  it("重なった絵の中を押したときは、絵の中心に近い社員を選ぶ", () => {
    const list = [person("back", 100, 90, 12, 30), person("front", 104, 100, 12, 20)];
    expect(pickNearest(list, 110, 110)).toBe("front");
    expect(pickNearest(list, 102, 94)).toBe("back");
  });

  it("点から長方形までの距離", () => {
    const r = { x: 0, y: 0, w: 10, h: 10 };
    expect(distToRect(5, 5, r)).toBe(0);
    expect(distToRect(13, 14, r)).toBe(5);
  });
});

describe("2本指の拡大・縮小", () => {
  const start = { s: 1, panX: 0, panY: 0, mid: [200, 100] as [number, number], dist: 100 };

  it("指の間を2倍に広げると2倍になり、指の中点の場所は指の下に残る", () => {
    const v = pinchView(start, [200, 100], 200, [0.3, 8]);
    expect(v.s).toBe(2);
    // 中点（200,100）にあった場所（オフィスの 200,100）が、拡大後も中点に来る
    expect(200 * v.s + v.panX).toBe(200);
    expect(100 * v.s + v.panY).toBe(100);
  });

  it("つまみながら動かすと、表示もいっしょに動く", () => {
    const v = pinchView(start, [260, 140], 100, [0.3, 8]);
    expect(v).toEqual({ s: 1, panX: 60, panY: 40 });
  });

  it("拡大率は上限と下限に収める", () => {
    expect(pinchView(start, [200, 100], 10_000, [0.3, 8]).s).toBe(8);
    expect(pinchView(start, [200, 100], 1, [0.3, 8]).s).toBe(0.3);
  });
});

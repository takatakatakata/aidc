import { describe, expect, it } from "vitest";
import { BAR, layoutOf, PANEL, requestAllowedIn } from "../src/try-layout.ts";

// 動かしてみる窓（Q122）の配置と、通信を通すかの決まり

const big = { width: 1920, height: 1200 };
const small = { width: 1280, height: 700 };

describe("動かしてみる窓", () => {
  it("iPhone の大きさは、画面に入ればそのまま、入らなければ縮めて示す", () => {
    const a = layoutOf({ device: "iphone", landscape: false, panel: false, area: big });
    expect(a).toMatchObject({ scale: 1, screen: { width: 393, height: 852 }, view: { width: 393, height: 852 } });
    const b = layoutOf({ device: "iphone", landscape: false, panel: false, area: small });
    expect(b.scale).toBeLessThan(1);
    expect(b.screen).toEqual({ width: 393, height: 852 });
    expect(b.window.height).toBeLessThanOrEqual(small.height);
    expect(b.view.y).toBeGreaterThanOrEqual(BAR);
  });

  it("横にすると縦横が替わり、送る欄を開くとその分だけ窓が広がる", () => {
    const a = layoutOf({ device: "ipad", landscape: true, panel: false, area: big });
    expect(a.screen).toEqual({ width: 1180, height: 820 });
    const b = layoutOf({ device: "ipad", landscape: true, panel: true, area: big });
    expect(b.window.width - a.window.width).toBe(PANEL);
    expect(b.view.x + b.view.width).toBeLessThanOrEqual(b.window.width - PANEL);
  });

  it("PC は、帯と送る欄を除いた窓いっぱいに示す", () => {
    const a = layoutOf({
      device: "pc",
      landscape: false,
      panel: true,
      area: big,
      content: { width: 1000, height: 700 },
    });
    expect(a.view).toEqual({ x: 0, y: BAR, width: 1000 - PANEL, height: 700 - BAR });
    expect(a.screen).toBeUndefined();
  });

  it("通すのは、自分の住所とページの中だけのものだけ", () => {
    const o = "http://127.0.0.1:51000";
    for (const u of [`${o}/a.js`, "ws://127.0.0.1:51000/x", "data:text/plain,a", `blob:${o}/1`, "about:blank"])
      expect(requestAllowedIn(u, o)).toBe(true);
    for (const u of [
      "http://127.0.0.1:51001/",
      "http://localhost:51000/",
      "https://127.0.0.1:51000/",
      "http://127.0.0.1:51000@example.com/",
      "http://a:b@127.0.0.1:51000/",
      "http://example.com/",
      "file:///etc/hosts",
      "ws://example.com/",
      "mailto:a@example.com",
      "x",
    ])
      expect(requestAllowedIn(u, o)).toBe(false);
    expect(requestAllowedIn(`${o}/`, undefined)).toBe(false);
  });
});

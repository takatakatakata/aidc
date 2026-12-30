import { describe, expect, it } from "vitest";
import { shouldBlockSleep, statusLine, trayBitmap } from "../src/resident.ts";

describe("常駐の表示", () => {
  it("動きを一行で示す。使用制限の解除待ちを先に示す", () => {
    expect(statusLine({ running: 0, waiting: 0 })).toBe("動いている作業はありません");
    expect(statusLine({ running: 2, waiting: 1 })).toBe("作業中 2件・順番待ち 1件");
    expect(statusLine({ running: 0, waiting: 3 })).toBe("順番待ち 3件");
    const until = new Date(2026, 11, 7, 23, 54).toISOString();
    expect(statusLine({ running: 0, waiting: 3, limitedUntil: until })).toBe(
      "使用制限の解除待ち（23:54ごろのリセット後に再開）",
    );
  });

  it("作業中は右上に点を足したアイコンにする", () => {
    const idle = trayBitmap(false);
    const busy = trayBitmap(true);
    expect(idle.size).toBe(36);
    expect(idle.buffer.length).toBe(36 * 36 * 4);
    const alpha = (b: Buffer, x: number, y: number) => b[(y * 36 + x) * 4 + 3];
    // 右上の点（18点の 15,2 → 2倍で 30,4）
    expect(alpha(idle.buffer, 30, 4)).toBe(0);
    expect(alpha(busy.buffer, 30, 4)).toBe(255);
    // 左下の四角の中（18点の 4,14 → 8,28）と、丸の中（11,7 → 22,14）
    expect(alpha(idle.buffer, 8, 28)).toBe(255);
    expect(alpha(idle.buffer, 22, 14)).toBe(255);
    // 左上の扇形の外（1,4 → 2,8）と、形のすき間（7.5,14 → 15,28）は透明
    expect(alpha(idle.buffer, 2, 8)).toBe(0);
    expect(alpha(idle.buffer, 15, 28)).toBe(0);
  });
});

describe("スリープの抑止", () => {
  it("設定で選んでいて、作業中のときだけ防ぐ", () => {
    expect(shouldBlockSleep({ running: 1, waiting: 0 }, true)).toBe(true);
    expect(shouldBlockSleep({ running: 0, waiting: 2 }, true)).toBe(false);
    expect(shouldBlockSleep({ running: 1, waiting: 0 }, false)).toBe(false);
  });
});

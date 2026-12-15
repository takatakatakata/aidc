import { describe, expect, it } from "vitest";
import { MAX_MEMBERS, SEAT_ROWS, seatColumns } from "../src/index.ts";

// 部署の人数と席の配置（要件定義書 Q090、開発計画 M14）

describe("メンバーの席の列の数", () => {
  it("0〜9人は3列、10〜12人は4列、13〜15人は5列", () => {
    expect([0, 1, 9].map(seatColumns)).toEqual([3, 3, 3]);
    expect([10, 12].map(seatColumns)).toEqual([4, 4]);
    expect([13, 15].map(seatColumns)).toEqual([5, 5]);
  });

  it("上限の人数で席が埋まり、上限を超えても列は増えない", () => {
    expect(MAX_MEMBERS).toBe(15);
    expect(seatColumns(MAX_MEMBERS) * SEAT_ROWS).toBe(MAX_MEMBERS);
    expect(seatColumns(MAX_MEMBERS + 5)).toBe(5);
  });
});

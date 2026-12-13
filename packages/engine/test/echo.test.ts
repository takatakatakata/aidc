import { describe, expect, it } from "vitest";
import { dropEcho } from "../src/tools.ts";

describe("dropEcho", () => {
  const ask = "ステップ16「最終試験」をお願いします。";
  it("宛先つきの見出しの繰り返しを取り除く", () => {
    expect(dropEcho(`@korone ${ask}\n@korone ${ask}\n\n【目的】判定する`, [ask])).toBe("【目的】判定する");
    expect(dropEcho(`<@emp_NkA5xxC78_4D> ${ask}本文`, [ask])).toBe("本文");
  });
  it("見出しと違う文や、別の人への宛先は残す", () => {
    expect(dropEcho("@aoi に確認してから進めてください", [ask])).toBe("@aoi に確認してから進めてください");
    expect(dropEcho("ステップ16「最終試験」の目的は判定です", [ask])).toBe("ステップ16「最終試験」の目的は判定です");
  });
  it("見出ししかなければ空になる", () => {
    expect(dropEcho(`@korone ${ask}`, [ask])).toBe("");
  });
});

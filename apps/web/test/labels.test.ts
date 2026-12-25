import { describe, expect, it } from "vitest";
import { capabilitiesLabel, capabilityLabel, subagentText, tokensText } from "../src/labels.ts";

describe("UltraCode の表示（Q127）", () => {
  it("権限の名前は UltraCode", () => {
    expect(capabilityLabel("ultracode")).toBe("UltraCode");
    expect(capabilitiesLabel(["web", "ultracode"])).toBe("WebSearch・WebFetch、UltraCode");
  });

  it("サブエージェントのトークン数を桁区切りで示す", () => {
    expect(tokensText(12345)).toBe("12,345トークン");
    expect(subagentText(1200)).toBe("うちサブエージェント 1,200トークン");
  });

  it("記録がない・0 のときは何も出さない", () => {
    expect(subagentText(undefined)).toBe("");
    expect(subagentText(null)).toBe("");
    expect(subagentText(0)).toBe("");
  });
});

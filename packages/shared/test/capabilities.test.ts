import { describe, expect, it } from "vitest";
import {
  addCapability,
  CLAUDE_CODE_CAPABILITIES,
  DEFAULT_CAPABILITIES,
  isBasicCapability,
  removedCapabilityLabel,
  WORKFLOW_MAX_CONCURRENT,
  WORKFLOW_SIZES,
} from "../src/index.ts";

// 社員の権限（Q110・Q121）：一覧への足し方

describe("権限の足し方", () => {
  it("同じ権限は重ねない。元の一覧は変えない", () => {
    const own = ["web", "command"] as const;
    expect(addCapability(own, "web")).toEqual(["web", "command"]);
    expect(addCapability(own, "install")).toEqual(["web", "command", "install"]);
    expect(own).toHaveLength(2);
  });

  it("前の版で除いた権限は、過去の記録のために名前だけを残す", () => {
    expect(removedCapabilityLabel("ios")).toBe("iOS での確認（除いた権限）");
    expect(removedCapabilityLabel("browser")).toBe("ブラウザでの確認（除いた権限）");
    expect(removedCapabilityLabel("github:o/r:main")).toBe("GitHub「o/r」：マージ（除いた権限）");
    expect(removedCapabilityLabel("web")).toBeUndefined();
  });
});

describe("UltraCode（Q127）", () => {
  it("設定 › Claude Code で切り替える権限で、雇用のときに初めから選ぶ権限には入らない", () => {
    expect(isBasicCapability("ultracode")).toBe(true);
    expect(CLAUDE_CODE_CAPABILITIES).toContain("ultracode");
    expect(DEFAULT_CAPABILITIES).not.toContain("ultracode");
  });

  it("規模ごとの同時に動く数", () => {
    expect(WORKFLOW_SIZES).toEqual(["small", "medium", "large"]);
    expect(WORKFLOW_MAX_CONCURRENT).toEqual({ small: 4, medium: 8, large: 16 });
  });
});

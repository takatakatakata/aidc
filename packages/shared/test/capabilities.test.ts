import { describe, expect, it } from "vitest";
import {
  addCapability,
  CLAUDE_CODE_CAPABILITIES,
  DEFAULT_CAPABILITIES,
  isBasicCapability,
  missingCapabilities,
  WORKFLOW_MAX_CONCURRENT,
  WORKFLOW_SIZES,
} from "../src/index.ts";

// 社員の権限（Q110・Q121）：合わせて要る権限と、一覧への足し方

describe("合わせて要る権限", () => {
  it("iOS での確認は Bash が要る（ライブラリの取得は v0.108 で除いた）", () => {
    expect(missingCapabilities(["web", "browser"])).toEqual([]);
    expect(missingCapabilities(["ios"])).toEqual(["command"]);
    expect(missingCapabilities(["command", "ios"])).toEqual([]);
  });
});

describe("権限の足し方", () => {
  it("GitHub はリポジトリごとに高いほうの段階だけを残す。元の一覧は変えない", () => {
    const own = ["web", "github:o/r:branch"] as const;
    expect(addCapability(own, "web")).toEqual(["web", "github:o/r:branch"]);
    expect(addCapability(own, "github:o/r:read")).toEqual(["web", "github:o/r:branch"]);
    expect(addCapability(own, "github:o/r:main")).toEqual(["web", "github:o/r:main"]);
    expect(addCapability(own, "github:o/x:read")).toEqual(["web", "github:o/r:branch", "github:o/x:read"]);
    expect(own).toHaveLength(2);
  });
});

describe("UltraCode（Q127）", () => {
  it("設定 › Claude Code で切り替える権限で、雇用のときに初めから選ぶ権限には入らない。合わせて要る権限もない", () => {
    expect(isBasicCapability("ultracode")).toBe(true);
    expect(CLAUDE_CODE_CAPABILITIES).toContain("ultracode");
    expect(DEFAULT_CAPABILITIES).not.toContain("ultracode");
    expect(missingCapabilities(["ultracode"])).toEqual([]);
  });

  it("規模ごとの同時に動く数", () => {
    expect(WORKFLOW_SIZES).toEqual(["small", "medium", "large"]);
    expect(WORKFLOW_MAX_CONCURRENT).toEqual({ small: 4, medium: 8, large: 16 });
  });
});

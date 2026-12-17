import { describe, expect, it } from "vitest";
import { addCapability, missingCapabilities } from "../src/index.ts";

// 社員の権限（Q110・Q121）：合わせて要る権限と、一覧への足し方

describe("合わせて要る権限", () => {
  it("ライブラリの取得はコマンド実行、iOS での確認はその両方が要る", () => {
    expect(missingCapabilities(["web", "browser"])).toEqual([]);
    expect(missingCapabilities(["packages"])).toEqual(["command"]);
    expect(missingCapabilities(["ios"])).toEqual(["command", "packages"]);
    expect(missingCapabilities(["ios", "packages"])).toEqual(["command"]);
    expect(missingCapabilities(["command", "packages", "ios"])).toEqual([]);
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

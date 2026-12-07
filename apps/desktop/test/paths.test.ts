import { describe, expect, it } from "vitest";
import { isAllowedApiPath, resolveAgentMode, resolveDataDir } from "../src/paths.ts";

describe("resolveDataDir", () => {
  const base = { appPath: "/repo/apps/desktop", userData: "/Users/u/Library/Application Support/AIDC" };
  it("配布版は利用者のデータ領域を使う", () => {
    expect(resolveDataDir({ ...base, isPackaged: true, env: {} })).toBe(base.userData);
  });
  it("開発中はリポジトリ直下の .aidc-dev を使う", () => {
    expect(resolveDataDir({ ...base, isPackaged: false, env: {} })).toBe("/repo/.aidc-dev");
  });
  it("AIDC_DATA_DIR を優先する", () => {
    expect(resolveDataDir({ ...base, isPackaged: true, env: { AIDC_DATA_DIR: "/tmp/x" } })).toBe("/tmp/x");
  });
});

describe("resolveAgentMode", () => {
  it("開発中は試験用の応答、配布版は Claude Code", () => {
    expect(resolveAgentMode({ isPackaged: false, env: {} })).toBe("replay");
    expect(resolveAgentMode({ isPackaged: true, env: {} })).toBe("claude-code");
    expect(resolveAgentMode({ isPackaged: false, env: { AIDC_AGENT: "claude-code" } })).toBe("claude-code");
  });
});

describe("isAllowedApiPath", () => {
  it("/api/ 以下だけを中継する", () => {
    expect(isAllowedApiPath("/api/health")).toBe(true);
    expect(isAllowedApiPath("/api/projects?status=open")).toBe(true);
    expect(isAllowedApiPath("/other")).toBe(false);
    expect(isAllowedApiPath("/api/../secret")).toBe(false);
    expect(isAllowedApiPath("http://evil/api/x")).toBe(false);
    expect(isAllowedApiPath(42)).toBe(false);
  });
});

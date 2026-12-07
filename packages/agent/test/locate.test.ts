import { describe, expect, it } from "vitest";
import { ClaudeCodeConnector, locateClaude } from "../src/index.ts";

const make = (files: string[], env: NodeJS.ProcessEnv = {}) => ({
  env,
  home: "/Users/u",
  isExecutable: (p: string) => files.includes(p),
});

describe("locateClaude", () => {
  it("Finder から開いたときの短い PATH でも、ネイティブのインストーラーの場所を見つける", () => {
    expect(locateClaude(make(["/Users/u/.local/bin/claude"], { PATH: "/usr/bin:/bin" }))).toBe(
      "/Users/u/.local/bin/claude",
    );
  });

  it("Homebrew の場所を見つける", () => {
    expect(locateClaude(make(["/opt/homebrew/bin/claude"], { PATH: "/usr/bin" }))).toBe("/opt/homebrew/bin/claude");
  });

  it("PATH にあるものを優先する", () => {
    expect(
      locateClaude(make(["/custom/bin/claude", "/Users/u/.local/bin/claude"], { PATH: "/custom/bin:/usr/bin" })),
    ).toBe("/custom/bin/claude");
  });

  it("AIDC_CLAUDE_PATH を優先し、実行できなければ見つからない扱いにする", () => {
    expect(locateClaude(make(["/x/claude", "/Users/u/.local/bin/claude"], { AIDC_CLAUDE_PATH: "/x/claude" }))).toBe(
      "/x/claude",
    );
    expect(locateClaude(make(["/Users/u/.local/bin/claude"], { AIDC_CLAUDE_PATH: "/missing" }))).toBeUndefined();
  });

  it("どこにもなければ undefined", () => {
    expect(locateClaude(make([], { PATH: "/usr/bin" }))).toBeUndefined();
  });
});

describe("ClaudeCodeConnector", () => {
  it("コマンドが見つからなければ、導入を案内する状態を返す", async () => {
    const c = new ClaudeCodeConnector("/nonexistent/claude");
    expect(await c.status()).toMatchObject({ mode: "claude-code", available: false });
  });
});

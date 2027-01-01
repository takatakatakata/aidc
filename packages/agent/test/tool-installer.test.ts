import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ClaudeToolInstaller, type RunClaude, runClaude } from "../src/tool-installer.ts";

// 入れる・外すときに呼ぶ Claude Code の標準のコマンド（要件 Q139）。ここでは呼び方だけを確かめ、実際には動かさない

const plugin = (id: string, dir = `/p/${id}`) => ({ id, installPath: dir, enabled: true, scope: "user" });

function setup(o: { lists?: object[][]; fail?: RegExp } = {}) {
  const calls: { args: string; configDir?: string }[] = [];
  const lists = [...(o.lists ?? [])];
  const run: RunClaude = async (args, configDir) => {
    const line = args.join(" ");
    if (line === "plugin list --json")
      return { ok: true, out: JSON.stringify(lists.length > 1 ? lists.shift() : (lists[0] ?? [])), err: "" };
    calls.push({ args: line, ...(configDir && { configDir }) });
    return o.fail?.test(line) ? { ok: false, out: "", err: "network error" } : { ok: true, out: "", err: "" };
  };
  return { calls, tool: new ClaudeToolInstaller(run) };
}

describe("標準のコマンドで入れる・外す", () => {
  it("調べるときは仮の設定の場所に入れ、増えたプラグインを返す", async () => {
    const t = setup({ lists: [[plugin("a@x")], [plugin("a@x"), plugin("a@y")]] });
    const dir = join(mkdtempSync(join(tmpdir(), "aidc-fetch-")), "claude");
    expect((await t.tool.fetchPlugin({ name: "a", source: "o/r" }, dir)).id).toBe("a@y");
    expect(t.calls).toEqual([{ args: "plugin install a --marketplace o/r --scope user", configDir: dir }]);
  });

  it("入れる・替える・外すは、CEO の設定の場所に対して行う", async () => {
    const t = setup({ lists: [[], [plugin("a@y")]] });
    await t.tool.installPlugin({ name: "a", source: "o/r" });
    await t.tool.installPlugin({ name: "a", source: "o/r", replace: "a@y" });
    await t.tool.removePlugin("a@y");
    await t.tool.removeMarket("y");
    await t.tool.addMcp("docs", { transport: "http", url: "https://a.example/mcp" });
    await t.tool.addMcp("local", { transport: "stdio", command: "npx", args: ["-y", "s@1.0.0"] });
    await t.tool.removeMcp("docs");
    expect(t.calls).toEqual([
      { args: "plugin install a --marketplace o/r --scope user" },
      { args: "plugin marketplace update y" },
      { args: "plugin update a@y --scope user" },
      { args: "plugin uninstall a@y --scope user" },
      { args: "plugin marketplace remove y" },
      { args: "mcp add --scope user --transport http docs https://a.example/mcp" },
      { args: "mcp add --scope user local -- npx -y s@1.0.0" },
      { args: "mcp remove --scope user docs" },
    ]);
  });

  it("失敗したら理由を付けて知らせる。もう外れているプラグインは、外せたものとして扱う", async () => {
    await expect(setup({ fail: /install/ }).tool.installPlugin({ name: "a", source: "o/r" })).rejects.toThrow(
      "network error",
    );
    await expect(setup({ fail: /uninstall/ }).tool.removePlugin("a@y")).resolves.toBeUndefined();
    await expect(setup({ fail: /uninstall/, lists: [[plugin("a@y")]] }).tool.removePlugin("a@y")).rejects.toThrow(
      "削除できません",
    );
  });

  it("試験用のホームフォルダで動かしているときは、CEO の Claude Code に触れない", async () => {
    vi.stubEnv("AIDC_CLAUDE_HOME", "/tmp/none");
    expect(await runClaude(["plugin", "list"])).toMatchObject({ ok: false });
    vi.unstubAllEnvs();
  });
});

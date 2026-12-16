import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkTool, mergePath, userPath } from "../src/mac-tools.ts";

// この Mac に入っている道具（M15 段階B、Q118）

const bin = (files: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), "aidc-bin-"));
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  }
  return dir;
};

describe("道具を探す場所", () => {
  it("重なり・相対の場所・無い場所を除き、先に書いた順に並べる", () => {
    expect(mergePath(["/a:/b/:.", "/b:rel:/none", "", "/c"], (p) => p !== "/none")).toBe("/a:/b:/c");
  });

  it("短い PATH から始めても、利用者のシェルの場所と、よくある置き場所を含む", async () => {
    const path = (await userPath(true)).split(":");
    expect(path).toContain("/usr/bin");
    if (existsSync("/usr/local/bin")) expect(path).toContain("/usr/local/bin");
    expect(path.every((p) => p.startsWith("/"))).toBe(true);
  });
});

describe("道具が入っているかの確かめ", () => {
  it("一覧にある道具は版を表示するコマンドだけを動かし、場所と版を返す", async () => {
    const dir = bin({ go: 'echo "go args=$*"' });
    expect(await checkTool("go", dir)).toEqual({ found: true, path: join(dir, "go"), version: "go args=version" });
  });

  it("動かすと失敗するもの（macOS の案内用の java など）は、入っていない扱いにして理由を示す", async () => {
    const dir = bin({ java: 'echo "Unable to locate a Java Runtime." >&2; exit 1' });
    const r = await checkTool("java", dir);
    expect(r.found).toBe(false);
    expect(r.problem).toMatch(/「java」はありますが動きません：Unable to locate a Java Runtime/);
  });

  it("一覧に無い道具は動かさず、実行ファイルがあるかだけを見る", async () => {
    const mark = join(mkdtempSync(join(tmpdir(), "aidc-mark-")), "ran");
    const dir = bin({ sometool: `touch ${mark}` });
    expect(await checkTool("sometool", dir)).toEqual({ found: true, path: join(dir, "sometool") });
    expect(existsSync(mark)).toBe(false);
    // 実行できないファイルやフォルダは、道具とみなさない
    writeFileSync(join(dir, "plain"), "x");
    mkdirSync(join(dir, "folder"));
    expect((await checkTool("plain", dir)).found).toBe(false);
    expect((await checkTool("folder", dir)).found).toBe(false);
  });

  it("無いものは確かめ方を添えて示し、名前でないもの（パスや引数）は受け付けない", async () => {
    const dir = bin({});
    expect((await checkTool("go", dir)).problem).toMatch(/「go」が見つかりません/);
    for (const bad of ["../go", "/bin/sh", "go version", "-x", "", "a;b", "constructor ", "$(id)"])
      expect((await checkTool(bad, dir)).found, bad).toBe(false);
    expect(await checkTool("constructor", bin({ constructor: "exit 1" }))).toMatchObject({ found: true });
  });
});

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { areaWithCache, outsideEntries, resultEntries } from "../src/areas.ts";

// sandbox の中の Bash に書かせない場所（M13 段階C）。場所に向かう途中のフォルダは中を見て、場所の外にあるものを並べる。

describe("書き込み先の外にあるもの", () => {
  it("場所の外のファイル・フォルダを並べ、場所と .git は除く", () => {
    const cwd = mkdtempSync(join(tmpdir(), "aidc-areas-"));
    for (const d of ["src/ui/parts", "src/store", "docs", ".git"]) mkdirSync(join(cwd, d), { recursive: true });
    for (const f of ["README.md", "src/main.js", "src/ui/a.js", "src/store/s.js", "index.html"]) {
      writeFileSync(join(cwd, f), "x");
    }
    expect(outsideEntries(cwd, ["src/ui/"]).sort()).toEqual([
      "README.md",
      "docs",
      "index.html",
      "src/main.js",
      "src/store",
    ]);
    expect(outsideEntries(cwd, ["src/ui/", "index.html"]).sort()).toEqual([
      "README.md",
      "docs",
      "src/main.js",
      "src/store",
    ]);
    // まだない場所でも、外にあるものは並べる
    expect(outsideEntries(cwd, ["src/new/"]).sort()).toEqual([
      "README.md",
      "docs",
      "index.html",
      "src/main.js",
      "src/store",
      "src/ui",
    ]);
  });

  it("取り置きと確認用の置き場（.aidc-cache）は、書き込み先を絞っても書ける", () => {
    const cwd = mkdtempSync(join(tmpdir(), "aidc-areas-"));
    for (const d of ["app", "docs", ".aidc-cache/npm"]) mkdirSync(join(cwd, d), { recursive: true });
    expect(areaWithCache(["app/"])).toEqual(["app/", ".aidc-cache/"]);
    expect(areaWithCache(["app/", ".aidc-cache/"])).toEqual(["app/", ".aidc-cache/"]);
    expect(outsideEntries(cwd, areaWithCache(["app/"]))).toEqual(["docs"]);
  });
});

describe("部長のコマンドに書かせないもの（Q120）", () => {
  it("成果を並べ、ライブラリと一時ファイルの場所だけを除く。それらを置くアプリのフォルダは中のものを並べる", () => {
    const cwd = mkdtempSync(join(tmpdir(), "aidc-results-"));
    for (const d of ["app/src", "app/node_modules/x", "docs/img", "lib", ".git", ".aidc-cache/npm"])
      mkdirSync(join(cwd, d), { recursive: true });
    for (const f of ["README.md", "app/package.json", "app/src/a.ts", "docs/spec.md", "lib/package.json", "lib/a.js"])
      writeFileSync(join(cwd, f), "x");
    expect(resultEntries(cwd).sort()).toEqual([
      ".git",
      "README.md",
      "app/package.json",
      "app/src",
      "docs",
      "lib/a.js",
      "lib/package.json",
    ]);
    // 多すぎるときは、上の階層ごと止める
    for (let i = 0; i < 1_001; i++) writeFileSync(join(cwd, "lib", `f${i}.txt`), "");
    expect(resultEntries(cwd).sort()).toEqual([".git", "README.md", "app", "docs", "lib"]);
    expect(resultEntries(mkdtempSync(join(tmpdir(), "aidc-empty-")))).toEqual([]);
  });
});

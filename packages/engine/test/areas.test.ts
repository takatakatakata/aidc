import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { outsideEntries } from "../src/areas.ts";

// sandbox の中の Bash に書かせない場所（M13 段階C）。場所に向かう途中のフォルダは中を見て、場所の外にあるものを並べる。

describe("書いてよい場所の外にあるもの", () => {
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
});

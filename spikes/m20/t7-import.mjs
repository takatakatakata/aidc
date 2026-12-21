// t7 の続き：できた .unitypackage を、別のプロジェクトに囲いの中で取り込む
import { cpSync, mkdirSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { unity } from "./fence.mjs";

const here = import.meta.dirname;
const out = join(here, "out");
const wd = mkdtempSync(join(out, "pack-b-"));
const no = join(out, "base2", "Build");
cpSync(join(out, "base2"), wd, { recursive: true, mode: 2, filter: (f) => !f.startsWith(no) });
cpSync(join(here, "unity/Editor/AidcPack.cs"), join(wd, "Assets/Editor/AidcPack.cs"));
mkdirSync(join(wd, "purchased"));
cpSync(join(process.cwd(), process.argv[2]), join(wd, "purchased/sample.unitypackage"));
const show = (n, r) =>
  console.log(n, r.code, `${r.sec}s`, r.lines.filter((l) => /^AIDC_|error|rror:|Exception/.test(l)).join("\n"));
// 引数の -importPackage は、画面なしでは終わらなかった（t7）
show("import", await unity(wd, { limit: 80, quit: false, method: "AidcPack.Import" }));
show("count", await unity(wd, { limit: 60, method: "AidcPack.Count" }));

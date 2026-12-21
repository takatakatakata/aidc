// 技術検証 M20 t7：囲いの中で .unitypackage を作り、別のプロジェクトに取り込む（取り込みは素材の中の C# も動かすので、必ず囲いの中で行う）
import { cpSync, mkdirSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { unity } from "./fence.mjs";

const here = import.meta.dirname;
const out = join(here, "out");
const make = (name) => {
  const wd = mkdtempSync(join(out, `${name}-`));
  cpSync(join(out, "base2"), wd, {
    recursive: true,
    mode: 2,
    filter: (f) => !f.startsWith(join(out, "base2", "Build")),
  });
  mkdirSync(join(wd, ".aidc-cache"), { recursive: true });
  cpSync(join(here, "unity/Editor/AidcPack.cs"), join(wd, "Assets/Editor/AidcPack.cs"));
  return wd;
};
const show = (n, r) =>
  console.log(n, r.code, `${r.sec}s`, r.lines.filter((l) => /^AIDC_|error|rror:|Exception/.test(l)).join("\n"));
const a = make("pack-a");
show("export", await unity(a, { method: "AidcPack.Export" }));
const b = make("pack-b");
mkdirSync(join(b, "purchased"));
cpSync(join(a, "sample.unitypackage"), join(b, "purchased/sample.unitypackage"));
show("import", await unity(b, { extra: ["-importPackage", join(b, "purchased/sample.unitypackage")] }));
show("count", await unity(b, { method: "AidcPack.Count" }));

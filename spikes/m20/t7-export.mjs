import { cpSync } from "node:fs";
import { join } from "node:path";
import { unity } from "./fence.mjs";

const wd = join(process.cwd(), process.argv[2]);
cpSync(join(import.meta.dirname, "unity/Editor/AidcPack.cs"), join(wd, "Assets/Editor/AidcPack.cs"));
const r = await unity(wd, { method: "AidcPack.Export", limit: 50, extra: process.argv.slice(3) });
console.log(
  process.argv.slice(3).join(" ") || "(なし)",
  r.code,
  `${r.sec}s`,
  r.lines.filter((l) => /^AIDC_|error|Exception/.test(l)).join("\n"),
);

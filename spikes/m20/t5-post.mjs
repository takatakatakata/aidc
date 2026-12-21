import { cpSync } from "node:fs";
import { join } from "node:path";
import { runFenced, unity } from "./fence.mjs";

const wd = join(process.cwd(), process.argv[2]);
cpSync(join(import.meta.dirname, "unity/Editor/AidcUrp.cs"), join(wd, "Assets/Editor/AidcUrp.cs"));
const r = await unity(wd, { method: "AidcUrp.FixPost", limit: 110 });
console.log("post", r.code, `${r.sec}s`, r.lines.filter((l) => /^AIDC_|error/.test(l)).join("\n"));
const s = await runFenced({
  wd,
  player: true,
  limit: 30,
  cmd: join(wd, "Build/mac/AidcSample.app/Contents/MacOS/AidcSample"),
  args: ["-batchmode", "-aidcShot", join(wd, ".aidc-cache/shot2.png"), "-logFile", join(wd, ".aidc-cache/player.log")],
});
console.log("shot", s.code);

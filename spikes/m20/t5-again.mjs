import { join } from "node:path";
import { runFenced, unity } from "./fence.mjs";

const wd = join(process.cwd(), process.argv[2]);
for (const method of ["BuildShrine.Run", "AidcSample.BuildMac"]) {
  const r = await unity(wd, { method, limit: 100 });
  console.log(method, r.code, `${r.sec}s`);
}
const s = await runFenced({
  wd,
  player: true,
  limit: 30,
  cmd: join(wd, "Build/mac/AidcSample.app/Contents/MacOS/AidcSample"),
  args: ["-batchmode", "-aidcShot", join(wd, ".aidc-cache/shot3.png"), "-logFile", join(wd, ".aidc-cache/player.log")],
});
console.log("shot", s.code);

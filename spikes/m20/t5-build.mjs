import { join } from "node:path";
import { runFenced, unity } from "./fence.mjs";

const wd = process.argv[2] ? join(process.cwd(), process.argv[2]) : join(import.meta.dirname, "out", "base");
console.log("build", JSON.stringify(await unity(wd, { method: "AidcSample.BuildMac", limit: 560 }), null, 1));
console.log(
  "shot",
  JSON.stringify(
    await runFenced({
      wd,
      player: true,
      limit: 40,
      cmd: join(wd, "Build/mac/AidcSample.app/Contents/MacOS/AidcSample"),
      args: [
        "-batchmode",
        "-aidcShot",
        join(wd, ".aidc-cache/shot.png"),
        "-logFile",
        join(wd, ".aidc-cache/player.log"),
      ],
    }),
  ),
);

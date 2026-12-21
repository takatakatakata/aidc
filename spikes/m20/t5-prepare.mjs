// 技術検証 M20 t5 の準備：URP を入れたひな形を out/base に作り、囲いの中で書き出しと写しまで通す
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runFenced, unity } from "./fence.mjs";

const here = import.meta.dirname;
const wd = join(here, "out", "base");
rmSync(wd, { recursive: true, force: true });
for (const d of ["Packages", "ProjectSettings"]) cpSync(join(here, "out/empty", d), join(wd, d), { recursive: true });
rmSync(join(wd, "Packages/packages-lock.json"), { force: true });
const m = JSON.parse(readFileSync(join(wd, "Packages/manifest.json"), "utf8"));
const list =
  "/Applications/Unity/Hub/Editor/6000.7.1f1/Unity.app/Contents/Resources/PackageManager/BuiltInPackages/com.unity.render-pipelines.universal/package.json";
m.dependencies["com.unity.render-pipelines.universal"] = JSON.parse(readFileSync(list, "utf8")).version;
writeFileSync(join(wd, "Packages/manifest.json"), JSON.stringify(m, null, 2));
mkdirSync(join(wd, "Assets/Editor"), { recursive: true });
mkdirSync(join(wd, ".aidc-cache"));
for (const f of ["AidcSample.cs", "AidcUrp.cs"]) cpSync(join(here, "unity/Editor", f), join(wd, "Assets/Editor", f));
cpSync(join(here, "unity/AidcShot.cs"), join(wd, "Assets/AidcShot.cs"));
console.log("urp + build", JSON.stringify(await unity(wd, { method: "AidcUrp.Setup" }), null, 1));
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

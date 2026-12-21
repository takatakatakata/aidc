// 技術検証 M20 t4（続き）：AIDC の組み立ての決まり（xcodeBuildProfile）の中で、Unity の Xcode のプロジェクトを署名なしで組み立て、断られたものを調べる
//   node --experimental-transform-types spikes/m20/t4-fence.mjs <名前> [足す決まり]
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { xcodeBuildProfile } from "../../packages/engine/src/iphone.ts";
import { macTempDir, ownTmpDir } from "../../packages/engine/src/temp.ts";

const [name, add = ""] = process.argv.slice(2);
const work = realpathSync(mkdtempSync(join(ownTmpDir(), "m20-t4-")));
cpSync(join(import.meta.dirname, "out/ios/Build/ios"), join(work, "src"), { recursive: true, mode: 2 });
mkdirSync(join(work, "dd"));
const profile = `${xcodeBuildProfile({ work, macTmp: macTempDir(), ownTmp: ownTmpDir(), denyRead: [] })
  .replace("(deny network*)", '(deny network* (with message "AIDCM20"))')
  .replace("(deny file-write*)", '(deny file-write* (with message "AIDCM20"))')}\n${add}`;
const t0 = Date.now();
const r = spawnSync(
  "/usr/bin/sandbox-exec",
  [
    "-p",
    profile,
    "/usr/bin/xcodebuild",
    "-project",
    "Unity-iPhone.xcodeproj",
    "-scheme",
    "Unity-iPhone",
    "-configuration",
    "Debug",
    "-derivedDataPath",
    join(work, "dd"),
    "-destination",
    "generic/platform=iOS",
    "CODE_SIGNING_ALLOWED=NO",
    "build",
  ],
  { cwd: join(work, "src"), encoding: "utf8", timeout: 300000, maxBuffer: 1 << 28 },
);
import("node:fs").then((f) => f.rmSync(work, { recursive: true, force: true }));
const text = `${r.stdout}${r.stderr}`;
console.log(`== ${name} exit=${r.status} ${Math.round((Date.now() - t0) / 1000)}s ${work}`);
if (process.env.SHOW) console.log(profile);
console.log(
  [...new Set(text.split("\n").filter((l) => /denied|not permitted|Exception:|rror:|EPERM|BUILD (SUCC|FAIL)/.test(l)))]
    .slice(0, 10)
    .map((l) => l.slice(0, 260))
    .join("\n"),
);

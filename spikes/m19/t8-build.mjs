// 技術検証 M19 t8（段階Bの実機での確かめ）：Godot が書き出した Xcode のプロジェクトを、AIDC の部品
// （checkIosProject・IphoneInstalls・MacIphone の build）で、AIDC のサンドボックスの中で組み立て、署名して、
// つないだ iPhone に入れて起動する。終わったあと、外の組み立て（CEO の Xcode と同じ）が壊れていないことも確かめる。
// 出力に名前・ID は出さない。
//   node --experimental-transform-types spikes/m19/t8-build.mjs
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { checkIosProject, IphoneInstalls, iphoneBundleId, MacIphone } from "../../packages/engine/src/iphone.ts";
import { copyTree } from "../../packages/engine/src/tryout.ts";

const proj = join(import.meta.dirname, "out", "t6-project");
const started = Date.now();
const sec = () => `${((Date.now() - started) / 1000).toFixed(1)}s`;
const checked = checkIosProject(proj, "ios/AidcSample.xcodeproj");
console.log(`checkIosProject ok ${(checked.bytes / 1e6).toFixed(1)}MB ${sec()}`);
const helpers = () =>
  execFileSync("/bin/ps", ["-axo", "pid=,ppid=,comm="], { encoding: "utf8" })
    .split("\n")
    .filter((l) => /ibtoold|IBAgent/.test(l)).length;
console.log(`常駐の道具（前）：${helpers()}`);
const installs = new IphoneInstalls({
  tool: new MacIphone(),
  copy: copyTree,
  onChange: () => {
    const j = installs.job;
    if (j) console.log(`${sec()} ${j.state}${j.error ? ` ${j.error}` : ""}`);
  },
});
await new Promise((done) => {
  installs.start(
    {
      projectId: "t6-sample",
      title: "見本",
      source: { kind: "project", path: checked.project },
      bundleId: iphoneBundleId("t6-sample"),
    },
    (model, bytes) => console.log(`入れた：${model}（${(bytes / 1e6).toFixed(1)}MB）`),
  );
  const t = setInterval(() => {
    if (!installs.busy()) {
      clearInterval(t);
      if (installs.job?.log) console.log(installs.job.log.slice(-1500));
      done();
    }
  }, 300);
});
await new Promise((ok) => setTimeout(ok, 1500));
console.log(`常駐の道具（後）：${helpers()}`);
// 外の組み立て（CEO の Xcode と同じ形）が通るか
const dd = join(import.meta.dirname, "out", "t8-outside-dd");
let outside = "";
try {
  outside = execFileSync(
    "/usr/bin/xcrun",
    [
      "xcodebuild",
      "-project",
      checked.project,
      "-scheme",
      "AidcSample",
      "-sdk",
      "iphoneos",
      "-configuration",
      "Debug",
      "-derivedDataPath",
      dd,
      "-destination",
      "generic/platform=iOS",
      "CODE_SIGNING_ALLOWED=NO",
      "build",
    ],
    { encoding: "utf8", maxBuffer: 64 * 1024 ** 2 },
  );
} catch (e) {
  outside = String(e.stdout ?? e.message);
}
console.log(`外の組み立て：${/BUILD SUCCEEDED/.test(outside) ? "通った" : "失敗"} ${sec()}`);
rmSync(dd, { recursive: true, force: true });

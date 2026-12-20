// M19 段階A：見本の Godot のゲームを署名なしで組み立て（社員が作る形）、AIDC の「iPhone に入れる」の部品
// （checkIosApp・IphoneInstalls・MacIphone）で、つないだ iPhone に入れて起動する。出力に名前・ID は出さない。
//   node --experimental-transform-types spikes/m19/t6-device.mjs [prepare]
//   prepare：プロファイルがあっても、見本のプロジェクトで Xcode の自動署名を動かす道も通す
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { checkIosApp, IphoneInstalls, iphoneBundleId, MacIphone } from "../../packages/engine/src/iphone.ts";
import { copyTree } from "../../packages/engine/src/tryout.ts";
import { writeIosSample } from "./ios-sample.mjs";

const out = join(import.meta.dirname, "out");
const GODOT = join(out, "godot", "Godot.app", "Contents", "MacOS", "Godot");
const proj = join(out, "t6-project");
const t0 = Date.now();
const sec = () => `${Math.round((Date.now() - t0) / 100) / 10}s`;
const run = (cmd, args, o = {}) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 900000, maxBuffer: 64 << 20, ...o });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
};
if (!existsSync(join(proj, "build", "Build", "Products", "Debug-iphoneos", "AidcSample.app"))) {
  rmSync(proj, { recursive: true, force: true });
  writeIosSample(
    proj,
    join(out, "templates", "web_nothreads_release.zip"),
    join(out, "templates", "ios.zip"),
    "gl_compatibility",
  );
  run(GODOT, ["--headless", "--path", proj, "--import"]);
  mkdirSync(join(proj, "ios"), { recursive: true });
  const ex = run(GODOT, ["--headless", "--path", proj, "--export-debug", "iOS", "ios/AidcSample.ipa"]);
  console.log(`godot export exit=${ex.code} ${sec()}`);
  const b = run(
    "xcodebuild",
    [
      "-project",
      "AidcSample.xcodeproj",
      "-scheme",
      "AidcSample",
      "-sdk",
      "iphoneos",
      "-configuration",
      "Debug",
      "-derivedDataPath",
      join(proj, "build"),
      "-destination",
      "generic/platform=iOS",
      "CODE_SIGNING_ALLOWED=NO",
      "build",
    ],
    { cwd: join(proj, "ios") },
  );
  console.log(`unsigned build exit=${b.code} ${sec()}`);
}
const checked = await checkIosApp(proj, "build/Build/Products/Debug-iphoneos/AidcSample.app");
console.log(`checkIosApp ok ${(checked.bytes / 1e6).toFixed(1)}MB ${sec()}`);

const tool = new MacIphone();
if (process.argv[2] === "prepare") {
  const orig = tool.facts.bind(tool);
  let once = true;
  // 1回目だけ、プロファイルが iPhone を含まないことにする
  tool.facts = async () => {
    const f = await orig();
    if (once) {
      once = false;
      for (const p of f.profiles) p.devices = [];
    }
    return f;
  };
}
const installs = new IphoneInstalls({
  tool,
  copy: copyTree,
  onChange: () => {
    const j = installs.job;
    if (j) console.log(`${sec()} ${j.state}${j.error ? ` ${j.error}` : ""}`);
  },
});
await new Promise((done) => {
  installs.start(
    { projectId: "t6-sample", title: "見本", app: checked.app, bundleId: iphoneBundleId("t6-sample") },
    (model) => console.log(`入れた：${model}`),
  );
  const t = setInterval(() => {
    if (!installs.busy()) {
      clearInterval(t);
      if (installs.job?.log) console.log(installs.job.log.slice(-1500));
      done();
    }
  }, 300);
});

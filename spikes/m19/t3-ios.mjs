// 技術検証 M19 t3：Godot で iOS 用（Xcode のプロジェクト）に書き出し、xcodebuild でシミュレーター用に組み立て、
// 使い捨ての端末の置き場（simctl --set。CEO のシミュレーターには触れない）の端末で開いて、画面の写しを撮る。AI は使わない。
//   node spikes/m19/t3-ios.mjs [gl_compatibility|mobile]
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeIosSample } from "./ios-sample.mjs";

const renderer = process.argv[2] === "mobile" ? "mobile" : "gl_compatibility";
const out = join(import.meta.dirname, "out");
const GODOT = join(out, "godot", "Godot.app", "Contents", "MacOS", "Godot");
const proj = join(out, `t3-${renderer}`);
rmSync(proj, { recursive: true, force: true });
writeIosSample(proj, join(out, "templates", "web_nothreads_release.zip"), join(out, "templates", "ios.zip"), renderer);
const t = Date.now();
const sec = () => `${Math.round((Date.now() - t) / 100) / 10}s`;
const run = (cmd, args, o = {}) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 900000, maxBuffer: 64 << 20, ...o });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
};
run(GODOT, ["--headless", "--path", proj, "--import"]);
mkdirSync(join(proj, "ios"), { recursive: true });
const ex = run(GODOT, ["--headless", "--path", proj, "--export-debug", "iOS", "ios/AidcSample.ipa"]);
console.log(`export exit=${ex.code} ${sec()}`);
console.log(
  ex.out
    .split("\n")
    .filter((l) => /ERROR|error|WARN/i.test(l))
    .slice(0, 12)
    .join("\n"),
);
console.log("ios:", existsSync(join(proj, "ios")) ? readdirSync(join(proj, "ios")) : "なし");
const xcp = readdirSync(join(proj, "ios")).find((f) => f.endsWith(".xcodeproj"));
if (!xcp) process.exit(1);
const scheme = xcp.replace(/\.xcodeproj$/, "");
const dd = join(proj, "dd");
const b = run(
  "xcodebuild",
  [
    "-project",
    join(proj, "ios", xcp),
    "-scheme",
    scheme,
    "-sdk",
    "iphonesimulator",
    "-configuration",
    "Debug",
    "-derivedDataPath",
    dd,
    "-destination",
    "generic/platform=iOS Simulator",
    "CODE_SIGNING_ALLOWED=NO",
    "ARCHS=x86_64",
    "ONLY_ACTIVE_ARCH=NO",
    "EXCLUDED_ARCHS=",
    "build",
  ],
  { cwd: join(proj, "ios") },
);
console.log(`xcodebuild exit=${b.code} ${sec()}`);
console.log(
  b.out
    .split("\n")
    .filter((l) => /error:|BUILD (SUCCEEDED|FAILED)/.test(l))
    .slice(0, 15)
    .join("\n"),
);
const prod = join(dd, "Build", "Products", "Debug-iphonesimulator");
const app = existsSync(prod) ? readdirSync(prod).find((f) => f.endsWith(".app")) : undefined;
console.log("app:", app ?? "なし");
if (!app) process.exit(1);
// 使い捨ての端末の置き場で開く
const set = join(out, `t3-set-${renderer}`);
rmSync(set, { recursive: true, force: true });
mkdirSync(set, { recursive: true });
const sim = (...a) => run("xcrun", ["simctl", "--set", set, ...a]);
const types = execFileSync("xcrun", ["simctl", "list", "devicetypes", "-j"], { encoding: "utf8" });
const rt = JSON.parse(execFileSync("xcrun", ["simctl", "list", "runtimes", "-j"], { encoding: "utf8" })).runtimes.find(
  (r) => r.platform === "iOS" && r.isAvailable,
);
const type =
  rt.supportedDeviceTypes.filter((d) => /^iPhone \d+$/.test(d.name)).pop() ?? JSON.parse(types).devicetypes[0];
const udid = sim("create", "aidc-m19", type.identifier, rt.identifier).out.trim();
console.log("device:", type.name, rt.name, udid);
try {
  console.log("boot", sim("boot", udid).code, sec());
  sim("bootstatus", udid);
  console.log("install", sim("install", udid, join(prod, app)).code, sec());
  const log = join(out, `t3-${renderer}-app.log`);
  const l = sim("launch", `--stdout=${log}`, `--stderr=${log}`, udid, "com.example.aidcsample");
  console.log("launch", l.code, l.out.trim());
  await new Promise((r) => setTimeout(r, 10000));
  sim("io", udid, "screenshot", join(out, `t3-${renderer}-1.png`));
  await new Promise((r) => setTimeout(r, 1500));
  sim("io", udid, "screenshot", join(out, `t3-${renderer}-2.png`));
  console.log("app log:\n" + (existsSync(log) ? execFileSync("tail", ["-25", log], { encoding: "utf8" }) : "なし"));
} finally {
  sim("shutdown", "all");
  sim("delete", "all");
  rmSync(set, { recursive: true, force: true });
  console.log("done", sec());
}

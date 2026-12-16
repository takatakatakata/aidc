// M15 段階Cの技術検証2(c) の続き：端末の起動のときから、中のすべてのプロセスに柵をかける決まりを探す。
//   node spikes/m15/t12-boot.mjs <決まりの名前>...
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const here = import.meta.dirname;
const env = { ...process.env, DEVELOPER_DIR: "/Applications/Xcode.app/Contents/Developer" };
const run = (cmd, args, timeout = 60_000, extra = {}) =>
  new Promise((r) =>
    execFile(cmd, args, { env: { ...env, ...extra }, timeout, maxBuffer: 64e6 }, (e, so, se) =>
      r({ ok: !e, out: String(so).trim(), err: String(se).trim() || (e ? e.message : "") }),
    ),
  );
const out = join(here, "out", "t12");
mkdirSync(out, { recursive: true });
const canary = join(homedir(), "aidc-sim-probe.txt");
writeFileSync(canary, "probe-data", { mode: 0o600 });
for (const name of process.argv.slice(2)) {
  const set = realpathSync(mkdtempSync(join(tmpdir(), "aidc-m15-sim-")));
  const rules = {
    none: "",
    net: `(deny network-outbound (remote ip "*:*"))`,
    home: `(deny file-read* file-write* (subpath "/Users") (subpath "/Volumes"))\n(allow file-read* file-write* (subpath "${set}"))`,
    write: `(deny file-write*)\n(allow file-write* (subpath "${set}") (subpath "/dev") (subpath "/private/tmp") (subpath "/private/var/folders") (subpath "/private/var/tmp"))`,
  };
  const lib = join(set, "guard.dylib");
  execFileSync(
    "xcrun",
    [
      "-sdk",
      "iphonesimulator",
      "clang",
      "-arch",
      "arm64",
      "-mios-simulator-version-min=16.4",
      "-dynamiclib",
      "-o",
      lib,
      join(here, "ios-probe", "guard.c"),
    ],
    { env, stdio: "ignore" },
  );
  execFileSync("xcrun", ["-sdk", "macosx", "clang", "-o", join(set, "compile"), join(here, "ios-probe", "compile.c")], {
    env,
  });
  writeFileSync(
    join(set, "guard.sb"),
    ["(version 1)", "(allow default)", ...name.split("+").map((n) => rules[n])].join("\n"),
  );
  execFileSync(join(set, "compile"), [join(set, "guard.sb"), join(set, "guard.bin")]);
  const log = join(set, "guard.log");
  writeFileSync(log, "");
  const g = {
    AIDC_GUARD: join(set, "guard.bin"),
    AIDC_GUARD_LOG: log,
    AIDC_GUARD_CANARY: canary,
    DYLD_INSERT_LIBRARIES: lib,
  };
  const udid = (
    await run("xcrun", [
      "simctl",
      "--set",
      set,
      "create",
      "aidc-boot",
      "com.apple.CoreSimulator.SimDeviceType.iPhone-17",
      "com.apple.CoreSimulator.SimRuntime.iOS-26-3",
    ])
  ).out;
  const t = Date.now();
  const b = await run(
    "xcrun",
    ["simctl", "--set", set, "boot", udid],
    60_000,
    Object.fromEntries(
      Object.entries(g).flatMap(([k, v]) => [
        [`SIMCTL_CHILD_${k}`, v],
        [`SIMCTL_CHILD___XPC_${k}`, v],
      ]),
    ),
  );
  const s = await run("xcrun", ["simctl", "--set", set, "bootstatus", udid], 60_000);
  const text = existsSync(log) ? readFileSync(log, "utf8") : "";
  const rows = text.trim().split("\n").filter(Boolean);
  const bad = rows.filter((l) => !/rc=0/.test(l));
  console.log(
    `== ${name}：起動 ${b.ok} ${b.err.slice(0, 160)} 終わり ${s.ok} ${((Date.now() - t) / 1000).toFixed(1)}s 柵 ${rows.length} 失敗 ${bad.length}`,
  );
  console.log([...new Set(bad.map((l) => l.replace(/pid=\d+ /, "")))].slice(0, 12).join("\n"));
  writeFileSync(join(out, `${name}.log`), text);
  await run("xcrun", ["simctl", "--set", set, "shutdown", udid]);
  await run("xcrun", ["simctl", "--set", set, "delete", udid]);
  rmSync(set, { recursive: true, force: true });
}
rmSync(canary, { force: true });

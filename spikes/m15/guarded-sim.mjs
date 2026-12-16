// 専用の置き場に、中のすべてのプロセスへ柵をかけた端末を起動する道具（M15 段階Cの技術検証2）。
// 柵の中からは、ホームフォルダを読み書きできず、port のサーバーだけにつながる
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const here = import.meta.dirname;
const env = { ...process.env, DEVELOPER_DIR: "/Applications/Xcode.app/Contents/Developer" };
export const run = (cmd, args, { timeout = 200_000, extra = {}, input } = {}) =>
  new Promise((r) => {
    const c = execFile(cmd, args, { env: { ...env, ...extra }, timeout, maxBuffer: 64e6 }, (e, so, se) =>
      r({ ok: !e, out: String(so).trim(), err: String(se).trim() || (e ? e.message : "") }),
    );
    if (input !== undefined) c.stdin.end(input);
  });

/** guard: false は、柵なしとの比べのためだけに使う（読ませるのは試験用のファイルだけ） */
export async function guardedSim({ type, port, guard = true }) {
  const set = realpathSync(mkdtempSync(join(tmpdir(), "aidc-m15-sim-")));
  const canary = join(homedir(), "aidc-sim-probe.txt");
  writeFileSync(canary, "probe-data", { mode: 0o600 });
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
  for (const c of ["compile", "check"])
    execFileSync("xcrun", ["-sdk", "macosx", "clang", "-o", join(set, c), join(here, "ios-probe", `${c}.c`)], { env });
  writeFileSync(
    join(set, "guard.sb"),
    `(version 1)
(allow default)
(deny file-read* file-write* (subpath "/Users") (subpath "/Volumes"))
(deny file-write*)
(allow file-write* (subpath "/dev") (subpath "/private/tmp") (subpath "/private/var/folders") (subpath "/private/var/tmp"))
(allow file-read* file-write* (subpath "${set}"))
(deny network-outbound (remote ip "*:*"))
(allow network-outbound (remote ip "localhost:${port}"))`,
  );
  execFileSync(join(set, "compile"), [join(set, "guard.sb"), join(set, "guard.bin")]);
  const sim = (...a) => run("xcrun", ["simctl", "--set", set, ...a]);
  const udid = (
    await sim(
      "create",
      "aidc-expo",
      `com.apple.CoreSimulator.SimDeviceType.${type}`,
      "com.apple.CoreSimulator.SimRuntime.iOS-26-3",
    )
  ).out;
  // 言葉は日本語のまま、キーボードだけ英語にする（日本語のキーボードだと、英数字の入力が変換の途中になる）
  const prefs = join(set, udid, "data", "Library", "Preferences");
  mkdirSync(prefs, { recursive: true });
  const plist = join(prefs, ".GlobalPreferences.plist");
  writeFileSync(
    plist,
    `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>AppleLanguages</key><array><string>ja-JP</string></array><key>AppleLocale</key><string>ja_JP</string><key>AppleKeyboards</key><array><string>en_US@sw=QWERTY;hw=Automatic</string></array></dict></plist>`,
  );
  const g = { AIDC_GUARD: join(set, "guard.bin"), AIDC_GUARD_CANARY: canary, DYLD_INSERT_LIBRARIES: lib };
  const boot = await run("xcrun", ["simctl", "--set", set, "boot", udid], {
    extra: Object.fromEntries(
      Object.entries(guard ? g : {}).flatMap(([k, v]) => [
        [`SIMCTL_CHILD_${k}`, v],
        [`SIMCTL_CHILD___XPC_${k}`, v],
      ]),
    ),
  });
  const status = await run("xcrun", ["simctl", "--set", set, "bootstatus", udid], { timeout: 120_000 });
  return {
    set,
    udid,
    canary,
    sim,
    booted: boot.ok && status.ok,
    axe: (...a) => run("/opt/homebrew/bin/axe", [...a, "--udid", udid, "--device-set", set], { timeout: 60_000 }),
    /** 柵の外にいるプロセスの名前 */
    async outside() {
      const ps = (await run("ps", ["-axo", "pid=,ppid=,comm="])).out
        .split("\n")
        .map((l) => /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(l));
      const launchd = (await run("pgrep", ["-f", `launchd_sim.*${udid}`])).out.split("\n")[0];
      const mine = ps.filter((m) => m && m[2] === launchd);
      const ok = new Set(
        execFileSync(join(set, "check"), [canary, ...mine.map((m) => m[1])], { encoding: "utf8" })
          .trim()
          .split("\n")
          .map((l) => l.split(" "))
          .filter(([, any, read]) => any !== "0" && read !== "0")
          .map(([pid]) => pid),
      );
      return { total: mine.length, names: mine.filter((m) => !ok.has(m[1])).map((m) => m[3].split("/").at(-1)) };
    },
    async close() {
      await sim("shutdown", udid);
      await sim("delete", udid);
      rmSync(set, { recursive: true, force: true });
      rmSync(canary, { force: true });
    },
  };
}

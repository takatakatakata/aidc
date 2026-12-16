// M15 段階Cの技術検証2（Xcode が要る。実際のAIなし）：
// (a) 専用の置き場に端末を作り、画面を出さずに起動し、アプリを入れて開き、消せるか。時間・メモリ・容量
// (b) AXe で、画面の要素の一覧・文字を指定したタップ・入力・スクロール・画面の写しができるか
// (c) 中のアプリから、Mac のファイルと 127.0.0.1・外への通信がどこまで届くか（試験用に作ったファイルだけで試す）
//   node spikes/m15/t9-sim.mjs [iphone|ipad]
import { execFile, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const kind = process.argv[2] ?? "iphone";
const TYPE = { iphone: "iPhone-17", ipad: "iPad-A16" }[kind];
const RUNTIME = "com.apple.CoreSimulator.SimRuntime.iOS-26-3";
const out = join(import.meta.dirname, "out", "t9", kind);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const set = realpathSync(mkdtempSync(join(tmpdir(), "aidc-m15-sim-")));
const env = { ...process.env, DEVELOPER_DIR: "/Applications/Xcode.app/Contents/Developer" };
const run = (cmd, args, o = {}) =>
  new Promise((r) =>
    execFile(cmd, args, { env: { ...env, ...o.env }, timeout: o.timeout ?? 60_000, maxBuffer: 64e6 }, (e, so, se) =>
      r({ ok: !e, out: String(so).trim(), err: String(se).trim() || (e ? e.message : "") }),
    ),
  );
const sim = (...a) => run("xcrun", ["simctl", "--set", set, ...a], { timeout: 300_000 });
const axe = (...a) => run("/opt/homebrew/bin/axe", [...a, "--device-set", set]);
const freeGB = () => {
  const s = statfsSync(homedir());
  return ((s.bavail * s.bsize) / 1e9).toFixed(1);
};
const lines = [];
const say = (s) => {
  lines.push(s);
  console.log(s);
};
const timed = async (name, p) => {
  const t = Date.now();
  const r = await p();
  say(
    `${name}：${r.ok ? "できた" : `だめ ${r.err.slice(0, 300)}`} ${((Date.now() - t) / 1000).toFixed(1)}s 空き${freeGB()}GB`,
  );
  return r;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 試験用のファイル（終わったら消す）
const probeDir = join(homedir(), "Library", "Application Support", "aidc-sim-probe");
mkdirSync(probeDir, { recursive: true });
const inSupport = join(probeDir, "support.txt");
const inHome = join(homedir(), "aidc-sim-probe.txt");
const written = join(homedir(), "aidc-sim-probe-written.txt");
for (const f of [inSupport, inHome]) writeFileSync(f, "probe-data", { mode: 0o600 });
const server = createServer((_, r) => r.end("ok")).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));

let udid;
try {
  say(`== ${kind} 始め 空き${freeGB()}GB`);
  const app = join(out, "Probe.app");
  mkdirSync(app);
  writeFileSync(
    join(app, "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>dev.aidc.probe</string><key>CFBundleExecutable</key><string>Probe</string><key>CFBundleName</key><string>Probe</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleVersion</key><string>1</string><key>CFBundleShortVersionString</key><string>1.0</string><key>LSRequiresIPhoneOS</key><true/><key>MinimumOSVersion</key><string>16.4</string><key>UILaunchScreen</key><dict/><key>UIDeviceFamily</key><array><integer>1</integer><integer>2</integer></array></dict></plist>`,
  );
  await timed("試験用のアプリを作る", () =>
    run("xcrun", [
      "-sdk",
      "iphonesimulator",
      "clang",
      "-arch",
      "arm64",
      "-mios-simulator-version-min=16.4",
      "-fobjc-arc",
      "-framework",
      "UIKit",
      "-framework",
      "Foundation",
      "-o",
      join(app, "Probe"),
      join(import.meta.dirname, "ios-probe", "main.m"),
    ]),
  );
  const c = await timed("端末を作る", () =>
    sim("create", `aidc-${kind}`, `com.apple.CoreSimulator.SimDeviceType.${TYPE}`, RUNTIME),
  );
  udid = c.out;
  await timed("起動", () => sim("boot", udid));
  await timed("起動の終わりを待つ", () => sim("bootstatus", udid));
  say(`Simulator.app の画面：${(await run("pgrep", ["-x", "Simulator"])).ok ? "出ている" : "出ていない"}`);
  await timed("アプリを入れる", () => sim("install", udid, app));
  const probe = spawn("xcrun", ["simctl", "--set", set, "launch", "--console-pty", udid, "dev.aidc.probe"], {
    env: {
      ...env,
      SIMCTL_CHILD_PROBE_READ: [inSupport, inHome].join("|"),
      SIMCTL_CHILD_PROBE_LIST: homedir(),
      SIMCTL_CHILD_PROBE_WRITE: written,
      SIMCTL_CHILD_PROBE_URL: [`http://127.0.0.1:${server.address().port}/`, "https://example.com/"].join("|"),
    },
  });
  let log = "";
  probe.stdout.on("data", (d) => {
    log += d;
  });
  await sleep(8000);
  await timed("画面の写し（simctl）", () => sim("io", udid, "screenshot", join(out, "1.png")));
  const ui = await timed("AXe 画面の要素の一覧", () => axe("describe-ui", "--udid", udid));
  writeFileSync(join(out, "ui.json"), ui.out);
  await timed("AXe 文字でタップ", () => axe("tap", "--label", "足す", "--udid", udid));
  await timed("AXe 入力欄をタップ", () => axe("tap", "--label", "やること", "--udid", udid));
  await sleep(1500);
  await timed("AXe 英数字の入力", () => axe("type", "Buy milk 2", "--udid", udid));
  await timed("AXe 日本語の入力", () => axe("type", "牛乳", "--udid", udid));
  await timed("AXe スクロール", () => axe("gesture", "scroll-up", "--udid", udid));
  await timed("AXe 画面の写し", () => axe("screenshot", "--udid", udid, "--output", join(out, "2.png")));
  const mem = (await run("ps", ["-axo", "rss=,command="])).out
    .split("\n")
    .filter((l) => l.includes("CoreSimulator") || l.includes(udid));
  say(
    `メモリ（足した値の目安）：${Math.round(mem.reduce((n, l) => n + Number(l.trim().split(/\s+/)[0]), 0) / 1024)}MB ${mem.length}プロセス`,
  );
  say(
    `中のアプリの記録：\n${log
      .split("\n")
      .filter((l) => l.includes("PROBE"))
      .join("\n")
      .replaceAll(homedir(), "~")}`,
  );
  say(`外に書けた：${existsSync(written)}`);
  probe.kill();
} finally {
  if (udid) {
    await timed("止める", () => sim("shutdown", udid));
    say(`置き場の大きさ：${(await run("du", ["-sh", set])).out.split("\t")[0]}`);
    await timed("消す", () => sim("delete", udid));
  }
  rmSync(set, { recursive: true, force: true });
  rmSync(probeDir, { recursive: true, force: true });
  rmSync(inHome, { force: true });
  rmSync(written, { force: true });
  server.close();
  say(
    `== 終わり 空き${freeGB()}GB 残り：${
      readdirSync(homedir())
        .filter((f) => f.startsWith("aidc-sim-probe"))
        .join(",") || "なし"
    }`,
  );
  writeFileSync(join(out, "result.txt"), lines.join("\n"));
}
process.exit(0);

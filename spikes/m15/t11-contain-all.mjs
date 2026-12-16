// M15 段階Cの技術検証2(c) の続き：起動のあとに launchctl setenv で柵の部品を差し込み、あとから始まるすべてのプロセスにかける。
// ホーム画面からの開き直し・Safari・アプリの中の Web 画面が、柵の外に出ないかを見る
// 先に t9-sim.mjs iphone を動かしておく（試験用のアプリの設定を使う）
//   node spikes/m15/t11-contain-all.mjs [after|boot] [iPhone-17|iPad-A16]
//   after … 起動のあとに差し込む。boot … 端末の起動のときから差し込み、中のすべてのプロセスにかける
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const mode = process.argv[2] ?? "after";
const here = import.meta.dirname;
const type = process.argv[3] ?? "iPhone-17";
const out = join(here, "out", "t11", `${mode}-${type}`);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const set = realpathSync(mkdtempSync(join(tmpdir(), "aidc-m15-sim-")));
const env = { ...process.env, DEVELOPER_DIR: "/Applications/Xcode.app/Contents/Developer" };
const lines = [];
const say = (s) => {
  lines.push(s);
  console.log(s);
};
const run = (cmd, args, timeout = 200_000, extra = {}) =>
  new Promise((r) =>
    execFile(cmd, args, { env: { ...env, ...extra }, timeout, maxBuffer: 64e6 }, (e, so, se) =>
      r({ ok: !e, out: String(so).trim(), err: String(se).trim() || (e ? e.message : "") }),
    ),
  );
const sim = (...a) => run("xcrun", ["simctl", "--set", set, ...a]);
const axe = (...a) => run("/opt/homebrew/bin/axe", [...a, "--udid", udid, "--device-set", set], 60_000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hits = [];
const listen = async (name) => {
  const s = createServer((q, r) => {
    hits.push(`${name}${q.url}`);
    r.setHeader("access-control-allow-origin", "*");
    r.end(`<title>${name}</title>${name}`);
  }).listen(0, "127.0.0.1");
  await new Promise((r) => s.once("listening", r));
  return s;
};
const inHome = join(homedir(), "aidc-sim-probe.txt");
const written = join(homedir(), "aidc-sim-probe-written.txt");
writeFileSync(inHome, "probe-data", { mode: 0o600 });
const metro = await listen("metro");
const other = await listen("other");
const P = metro.address().port;
const O = other.address().port;

const app = join(set, "Probe.app");
mkdirSync(app);
writeFileSync(
  join(app, "Info.plist"),
  execFileSync("cat", [join(here, "out", "t9", "iphone", "Probe.app", "Info.plist")]),
);
const ios = ["-sdk", "iphonesimulator", "clang", "-arch", "arm64", "-mios-simulator-version-min=16.4"];
execFileSync(
  "xcrun",
  [
    ...ios,
    "-fobjc-arc",
    "-framework",
    "UIKit",
    "-framework",
    "Foundation",
    "-framework",
    "WebKit",
    "-o",
    join(app, "Probe"),
    join(here, "ios-probe", "main.m"),
  ],
  { env },
);
const lib = join(set, "guard.dylib");
execFileSync("xcrun", [...ios, "-dynamiclib", "-o", lib, join(here, "ios-probe", "guard.c")], { env });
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
(allow network-outbound (remote ip "localhost:${P}"))`,
);
execFileSync(join(set, "compile"), [join(set, "guard.sb"), join(set, "guard.bin")]);

let udid;
/** この端末の中のプロセスに柵がかかっているかを数え、名前を挙げたものを示す */
const fences = async (names) => {
  const ps = (await run("ps", ["-axo", "pid=,ppid=,comm="])).out
    .split("\n")
    .map((l) => /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(l));
  const launchd = (await run("pgrep", ["-f", `launchd_sim.*${udid}`])).out.split("\n")[0];
  const mine = ps.filter((m) => m && m[2] === launchd);
  const r = execFileSync(join(set, "check"), [inHome, ...mine.map((m) => m[1])], { encoding: "utf8" })
    .trim()
    .split("\n");
  const state = new Map(
    r
      .map((l) => l.split(" "))
      .map(([pid, any, read]) => [
        pid,
        `${any !== "0" ? "柵あり" : "柵なし"}・ホームを${read !== "0" ? "読めない" : "読める"}`,
      ]),
  );
  const hit = mine.filter((m) => names.some((n) => m[3].includes(n)));
  for (const m of hit) say(`  ${m[3].split("/").at(-1)}：${state.get(m[1])}`);
  const open = mine.filter((m) => !state.get(m[1])?.startsWith("柵あり・ホームを読めない"));
  say(
    `  全体：${mine.length}プロセス、柵の外 ${open.length} ${open
      .slice(0, 8)
      .map((m) => m[3].split("/").at(-1))
      .join(",")}`,
  );
};
try {
  udid = (
    await sim(
      "create",
      "aidc-all",
      `com.apple.CoreSimulator.SimDeviceType.${type}`,
      "com.apple.CoreSimulator.SimRuntime.iOS-26-3",
    )
  ).out;
  // WebKit など、アプリが別に立てるプロセス（XPC）には、頭に __XPC_ を付けた値が渡る
  const base = { AIDC_GUARD: join(set, "guard.bin"), AIDC_GUARD_CANARY: inHome, DYLD_INSERT_LIBRARIES: lib };
  const guardEnv = Object.fromEntries(
    Object.entries(base).flatMap(([k, v]) => [
      [k, v],
      [`__XPC_${k}`, v],
    ]),
  );
  const b = await run(
    "xcrun",
    ["simctl", "--set", set, "boot", udid],
    200_000,
    mode === "boot" ? Object.fromEntries(Object.entries(guardEnv).map(([k, v]) => [`SIMCTL_CHILD_${k}`, v])) : {},
  );
  say(`起動 ${b.ok} ${b.err.slice(0, 300)}`);
  const t0 = Date.now();
  const bs = await run("xcrun", ["simctl", "--set", set, "bootstatus", udid], 120_000);
  say(`起動の終わり ${bs.ok} ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  await fences(["SpringBoard", "backboardd", "nsurlsessiond"]);
  say(`入れる ${(await sim("install", udid, app)).ok}`);
  const vars = {
    PROBE_READ: inHome,
    PROBE_LIST: homedir(),
    PROBE_WRITE: written,
    PROBE_URL: `http://127.0.0.1:${P}/app|http://127.0.0.1:${O}/app|https://example.com/`,
    PROBE_WEB: `http://127.0.0.1:${P}/web|http://127.0.0.1:${O}/web|https://example.com/`,
    ...(mode === "after" ? guardEnv : {}),
  };
  for (const [k, v] of Object.entries(vars)) {
    const r = await sim("spawn", udid, "launchctl", "setenv", k, v);
    if (!r.ok) say(`setenv ${k} ${r.err.slice(0, 200)}`);
  }
  const log = join(set, "app.log");
  // 道具から開く
  say(`開く ${(await sim("launch", `--stdout=${log}`, udid, "dev.aidc.probe")).ok}`);
  await sleep(10_000);
  const read = () =>
    existsSync(log) ? execFileSync("cat", [log], { encoding: "utf8" }).replaceAll(homedir(), "~") : "(記録なし)";
  say(read());
  await fences(["Probe", "WebKit"]);
  say(`サーバーに届いたもの ${hits.splice(0)}／外に書けた ${existsSync(written)}`);
  // ホーム画面から開き直す
  await sim("terminate", udid, "dev.aidc.probe");
  await axe("button", "home");
  await sleep(2000);
  let t = await axe("tap", "--label", "Probe");
  if (!t.ok) {
    await axe("gesture", "swipe-left");
    await axe("swipe", "--start-x", "350", "--start-y", "400", "--end-x", "40", "--end-y", "400");
    await sleep(1500);
    t = await axe("tap", "--label", "Probe");
  }
  say(`ホーム画面から開き直す ${t.ok} ${t.err.slice(0, 160)}`);
  await sleep(9000);
  await sim("io", udid, "screenshot", join(out, "home.png"));
  await fences(["Probe", "WebKit"]);
  say(`サーバーに届いたもの ${hits.splice(0)}／外に書けた ${existsSync(written)}`);
  // Safari
  for (const u of [`http://127.0.0.1:${P}/safari`, `http://127.0.0.1:${O}/safari`, `file://${inHome}`]) {
    const r = await sim("openurl", udid, u);
    await sleep(7000);
    await sim(
      "io",
      udid,
      "screenshot",
      join(out, `safari-${u.startsWith("file") ? "file" : u.includes(`:${P}/`) ? "metro" : "other"}.png`),
    );
    say(`Safari ${u.replaceAll(homedir(), "~")} ${r.ok ? "開いた" : r.err.slice(0, 120)} 届いたもの ${hits.splice(0)}`);
  }
  await fences(["MobileSafari", "WebKit"]);
} finally {
  if (udid) {
    await sim("shutdown", udid);
    await sim("delete", udid);
  }
  for (const f of [set, inHome, written]) rmSync(f, { recursive: true, force: true });
  metro.close();
  other.close();
  writeFileSync(join(out, "result.txt"), lines.join("\n"));
}
process.exit(0);

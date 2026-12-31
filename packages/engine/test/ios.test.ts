import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "@aidc/store";
import { afterEach, describe, expect, it } from "vitest";
import { createProject, Engine, fakeIos, queries, requestProject } from "../src/index.ts";
import {
  deviceTypeOf,
  EXPO_GO,
  IosInputError,
  type IosOptions,
  IosSimulators,
  iosResultText,
  normalizeIosInput,
} from "../src/ios.ts";
import { guardProfile } from "../src/ios-guard.ts";
import { elementsOf, findElement, type Runner } from "../src/ios-sim.ts";
import { latestIosRuntime } from "../src/mac-tools.ts";
import { effectiveCapabilities, judge, toolsFor } from "../src/permissions.ts";
import { type Caller, callToolAsync, toolsOf } from "../src/tools.ts";
import { TurnConnector } from "./turns.ts";

// iOS での確認（Q119）。Xcode もシミュレーターも無い環境で通るよう、外の道具は偽物に置き換える。
// 本物のシミュレーターでの確かめは spikes/m15/t14-ios.mjs

const RUNTIMES = JSON.stringify({
  runtimes: [
    { identifier: "com.apple.CoreSimulator.SimRuntime.iOS-18-0", version: "18.0", isAvailable: true },
    {
      identifier: "com.apple.CoreSimulator.SimRuntime.iOS-26-3",
      version: "26.3.1",
      isAvailable: true,
      supportedDeviceTypes: [
        { identifier: "t.iPhone-17-Pro", name: "iPhone 17 Pro", productFamily: "iPhone" },
        { identifier: "t.iPhone-17", name: "iPhone 17", productFamily: "iPhone" },
        { identifier: "t.iPad-Pro", name: "iPad Pro", productFamily: "iPad" },
      ],
    },
    { identifier: "com.apple.CoreSimulator.SimRuntime.iOS-27-0", version: "27.0", isAvailable: false },
    { identifier: "com.apple.CoreSimulator.SimRuntime.watchOS-30-0", version: "30.0", isAvailable: true },
  ],
});
const UDID = "11111111-2222-3333-4444-555555555555";
const node = (type: string, label: string, x: number, y: number, w: number, h: number, more = {}) => ({
  type,
  AXLabel: label,
  frame: { x, y, width: w, height: h },
  ...more,
});
const SCREEN = (w = 402, h = 874) =>
  JSON.stringify([
    {
      ...node("Application", "Expo Go", 0, 0, w, h),
      children: [
        {
          ...node("StaticText", "やることリスト", 24, 96, 354, 29),
          children: [node("StaticText", "やることリスト", 24, 96, 354, 29)],
        },
        node("TextField", "やること", 24, 140, 354, 40),
        node("Button", "足す", 24, 200, 354, 40, { AXUniqueId: "add" }),
        node("Button", "下のボタン", 24, 2000, 354, 40),
      ],
    },
  ]);
const ASK = JSON.stringify([
  {
    ...node("Application", "SpringBoard", 0, 0, 402, 874),
    children: [
      node("StaticText", "“Expo Go”で開きますか?", 60, 400, 280, 20),
      node("Button", "開く", 200, 440, 100, 40),
    ],
  },
]);
/** 幅と高さだけが読める PNG の先頭 */
const png = (w: number, h: number) => {
  const b = Buffer.alloc(32);
  b.write("\x89PNG", 0, "latin1");
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
};

/** 偽の Xcode・シミュレーター・AXe。呼ばれたものを calls に残す */
function fakeMac(o: { unguarded?: string[]; xcode?: boolean; runtimes?: string; landscape?: boolean } = {}) {
  const calls: string[] = [];
  const env: Record<string, string>[] = [];
  let asked = false;
  const state = { turned: false, hang: undefined as EventEmitter | undefined };
  const ok = (out = "") => ({ ok: true, out, err: "" });
  const run: Runner = async (cmd, args, opts = {}) => {
    const name = cmd.split("/").at(-1) ?? "";
    const a = name === "xcrun" ? args : [name, ...args];
    calls.push(a.join(" "));
    env.push(opts.env ?? {});
    if (a[0] === "xcodebuild")
      return o.xcode === false ? { ok: false, out: "", err: "license" } : ok("Xcode 26.3\nBuild");
    if (a[0] === "-sdk") {
      const to = a[a.indexOf("-o") + 1] as string;
      writeFileSync(to, "built");
      return ok();
    }
    if (a[0] === "ps")
      return ok(
        [
          ` 900 1 /x/launchd_sim /sets/${UDID}/data`,
          ...Array.from({ length: 6 }, (_, i) => ` ${901 + i} 900 /sim/proc${i}`),
          " 910 900 /sets/data/Containers/Expo Go.app/Expo Go",
          ...(o.unguarded ?? []).map((n, i) => ` ${950 + i} 900 ${n}`),
          " 999 1 /Applications/Other.app/Other",
        ].join("\n"),
      );
    if (name === "check")
      return ok(
        args
          .slice(1)
          .map((p) => `${p} ${Number(p) >= 950 ? "0 0" : "1 1"}`)
          .join("\n"),
      );
    if (name === "axe") {
      if (args[0] === "--version") return ok("2.3.0");
      if (args[0] === "displays") return ok("Active main 402×874 pt @3x portrait");
      if (args[0] === "rotate") state.turned = o.landscape !== false;
      if (args[0] === "describe-ui") {
        if (!asked) {
          asked = true;
          return ok(ASK);
        }
        return ok(state.turned ? SCREEN(874, 402) : SCREEN());
      }
      return ok();
    }
    if (a[0] === "simctl") {
      const b = a[1] === "--set" ? a.slice(3) : a.slice(1);
      if (b[0] === "list") return ok(o.runtimes ?? RUNTIMES);
      if (b[0] === "create") return ok(UDID);
      if (b[0] === "boot" && state.hang) {
        state.hang.emit("booting");
        await new Promise<void>((r) => opts.signal?.addEventListener("abort", () => r()));
        return { ok: false, out: "", err: "aborted" };
      }
      if (b[0] === "io") writeFileSync(b.at(-1) as string, png(402, 874));
    }
    return ok();
  };
  return { run, calls, env, state };
}

const closers: (() => void)[] = [];
const tempDir = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  closers.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
afterEach(() => {
  for (const c of closers.splice(0)) c();
});

/** 偽の Metro */
async function metro(o: { sdk?: string; bundle?: [number, string]; asset?: string; moved?: boolean } = {}) {
  const seen: string[] = [];
  const server: Server = createServer((q, res) => {
    seen.push(q.url ?? "");
    const port = (server.address() as { port: number }).port;
    const json = (v: unknown) => res.end(JSON.stringify(v));
    if (q.url === "/status") return res.end("packager-status:running");
    if (q.url === "/json/list")
      return json([{ webSocketDebuggerUrl: `ws://127.0.0.1:${port}/inspector/debug?device=a&page=1` }]);
    if (q.url === "/" && o.moved) {
      res.writeHead(302, { location: "http://example.com/" });
      return res.end();
    }
    if (q.url === "/")
      return json({
        launchAsset: { url: o.asset ?? `http://127.0.0.1:${port}/index.bundle?platform=ios` },
        extra: { expoClient: { sdkVersion: o.sdk ?? "58.0.0" } },
      });
    res.writeHead(o.bundle?.[0] ?? 200);
    res.end(o.bundle?.[1] ?? "code");
  }).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const close = () => {
    server.closeAllConnections();
    server.close();
  };
  closers.push(close);
  return { close, port: (server.address() as { port: number }).port, seen };
}

function simulators(
  mac: ReturnType<typeof fakeMac>,
  o: Partial<IosOptions> & { expoGo?: boolean; axe?: boolean } = {},
) {
  const dataDir = tempDir("aidc-ios-test-data-");
  const tmp = tempDir("aidc-ios-test-tmp-");
  const bin = tempDir("aidc-ios-test-bin-");
  if (o.axe !== false) {
    writeFileSync(join(bin, "axe"), "");
    chmodSync(join(bin, "axe"), 0o755);
  }
  if (o.expoGo !== false) {
    const app = join(dataDir, "ios", "expo-go", EXPO_GO.version, "Expo Go.app");
    mkdirSync(app, { recursive: true });
    writeFileSync(join(app, "Info.plist"), "");
  }
  const ios = new IosSimulators({
    dataDir,
    tmp,
    run: mac.run,
    xcodes: () => ["/Xcode/Contents/Developer"],
    path: async () => bin,
    freeBytes: () => 20 * 1024 ** 3,
    ...o,
  });
  const root = tempDir("aidc-ios-test-work-");
  return { ios, dataDir, tmp, root, sets: () => readdirSync(tmp) };
}

describe("道具の入力", () => {
  it("既定は iPhone・縦・明るい表示。使えない値は、直し方の分かる文で断る", () => {
    expect(normalizeIosInput({})).toEqual({
      device: "iphone",
      appearance: "light",
      orientation: "portrait",
      steps: [],
    });
    const steps = [
      { tap: " 足す " },
      { tap: [10, 20], hold: 1 },
      { type: "牛乳" },
      { key: "return" },
      { scroll: "down" },
      { wait: 500 },
      { screenshot: "../../a.png" },
      { elements: true },
    ];
    expect(normalizeIosInput({ device: "ipad", steps }).steps).toEqual([
      { tap: "足す" },
      { tap: [10, 20], hold: 1 },
      { type: "牛乳" },
      { key: "return" },
      { scroll: "down" },
      { wait: 60 },
      { screenshot: "a.png" },
      { elements: true },
    ]);
    for (const [input, message] of [
      [{ device: "watch" }, /device は iphone・ipad/],
      [{ port: 70_000 }, /port/],
      [{ server: "3000" }, /server/],
      [{ steps: "tap" }, /steps は手順の並び/],
      [{ steps: Array(61).fill({ wait: 0 }) }, /60 個まで/],
      [{ steps: [{ wait: 1 }, { tap: "" }] }, /steps の 2 番目：tap は/],
      [{ steps: [{ tap: [1] }] }, /tap は/],
      [{ steps: [{ key: "F1" }] }, /key は return・delete・select_all/],
      [{ steps: [{ key: "constructor" }] }, /key は/],
      [{ steps: [{ scroll: "下" }] }, /scroll は/],
      [{ steps: [{ screenshot: "a.jpg" }] }, /\.png/],
      [{ steps: [{ agent: "do it" }] }, /どれか1つ/],
    ] as const)
      expect(() => normalizeIosInput(input as Record<string, unknown>)).toThrow(message);
  });

  it("画面の要素は、入れ子の同じものをまとめ、文字・testID・値で探せる", () => {
    const { screen, list } = elementsOf(SCREEN());
    expect(screen).toEqual({ width: 402, height: 874 });
    expect(list.map((e) => e.label)).toEqual(["やることリスト", "やること", "足す", "下のボタン"]);
    expect(findElement(list, "add")?.label).toBe("足す");
    expect(findElement(list, "やること")?.type).toBe("TextField");
    expect(findElement(list, "無い")).toBeUndefined();
  });

  it("使える iOS のうち最も新しいものと、決めた端末を選ぶ", () => {
    const r = latestIosRuntime(RUNTIMES);
    expect(r?.version).toBe("26.3.1");
    if (!r) return;
    expect(deviceTypeOf(r, "iphone")?.name).toBe("iPhone 17");
    expect(deviceTypeOf(r, "ipad")?.name).toBe("iPad Pro");
    expect(latestIosRuntime("壊れている")).toBeUndefined();
  });

  it("サンドボックスの決まり：ホームフォルダとデータ領域を閉じ、つながるのは Metro と指定した相手だけ、部品は書き換えられない", () => {
    const p = guardProfile({ set: "/private/tmp/s", dataDir: "/data/AIDC", ports: [8081, 4000] });
    expect(p).toContain('(deny file-read* file-write* (subpath "/Users") (subpath "/Volumes") (subpath "/data/AIDC"))');
    expect(p).toContain('(deny file-write* (literal "/private/tmp/s") (subpath "/private/tmp/s/guard"))');
    expect(p.indexOf('(deny network-outbound (remote ip "*:*"))')).toBeLessThan(
      p.indexOf('(allow network-outbound (remote ip "localhost:8081"))'),
    );
    expect(p.match(/\(allow network[^\n]*/g)).toEqual([
      '(allow network-outbound (remote ip "localhost:8081"))',
      '(allow network-outbound (remote ip "localhost:4000"))',
    ]);
    expect(() => guardProfile({ set: '/tmp/a") (allow default', dataDir: "/d", ports: [1] })).toThrow(/使えない文字/);
  });
});

describe("要るものの状態と Expo Go の取り込み", () => {
  it("足りないものごとに、入れ方を示す", async () => {
    const all = await simulators(fakeMac()).ios.status();
    expect(all).toMatchObject({
      ready: true,
      sdk: 58,
      xcode: { ok: true, version: "26.3" },
      axe: { version: "2.3.0" },
    });
    expect(all.simulator.version).toBe("26.3.1");
    const none = await simulators(fakeMac(), { xcodes: () => [], axe: false, expoGo: false }).ios.status();
    expect(none.ready).toBe(false);
    expect(none.xcode.problem).toContain("Xcode が見つかりません");
    expect(none.axe.problem).toContain("brew install cameroncooke/axe/axe");
    expect(none.expoGo.ok).toBe(false);
    const noSim = await simulators(fakeMac({ runtimes: '{"runtimes":[]}' })).ios.status();
    expect(noSim.simulator.problem).toContain("Components");
    expect((await simulators(fakeMac({ xcode: false })).ios.status()).xcode.problem).toContain("動きません");
  });

  /** 小さな偽の Expo Go（中身はアプリのフォルダの中身そのもの） */
  function archive() {
    const dir = tempDir("aidc-ios-test-ar-");
    mkdirSync(join(dir, "app"));
    writeFileSync(join(dir, "app", "Info.plist"), "plist");
    execFileSync("/usr/bin/tar", ["-czf", join(dir, "a.tgz"), "-C", join(dir, "app"), "."]);
    return readFileSync(join(dir, "a.tgz"));
  }
  const realTar: Runner = async (cmd, args) => {
    execFileSync(cmd, args);
    return { ok: true, out: "", err: "" };
  };
  const withTar =
    (mac: ReturnType<typeof fakeMac>): Runner =>
    (c, a, o) =>
      c.endsWith("/tar") ? realTar(c, a) : mac.run(c, a, o);

  it("ボタンを押したときだけ取り、大きさと照合値が合えば置く", async () => {
    const body = archive();
    const asked: string[] = [];
    let changed = 0;
    const s = simulators(fakeMac(), {
      expoGo: false,
      run: withTar(fakeMac()),
      onChange: () => changed++,
      release: { ...EXPO_GO, bytes: body.length, sha256: createHash("sha256").update(body).digest("hex") },
      fetch: (async (u: string) => {
        asked.push(u);
        return new Response(new Uint8Array(body));
      }) as unknown as typeof fetch,
    });
    expect((await s.ios.status()).expoGo.ok).toBe(false);
    expect(asked).toEqual([]);
    expect((await s.ios.download()).downloading).toBeDefined();
    await expect.poll(async () => (await s.ios.status()).expoGo.ok).toBe(true);
    expect(asked).toEqual([EXPO_GO.url]);
    expect(changed).toBeGreaterThan(0);
    // 取りかけのものは残さない。もう一度押しても取り直さない
    expect(readdirSync(join(s.dataDir, "ios", "expo-go"))).toEqual([EXPO_GO.version]);
    await s.ios.download();
    expect(asked).toHaveLength(1);
  });

  it("中身が違えば置かず、理由を示す", async () => {
    const body = archive();
    const s = simulators(fakeMac(), {
      expoGo: false,
      release: { ...EXPO_GO, bytes: body.length },
      fetch: (async () => new Response(new Uint8Array(body))) as unknown as typeof fetch,
    });
    await s.ios.download();
    await expect.poll(async () => (await s.ios.status()).downloadError).toMatch(/一致しません/);
    expect((await s.ios.status()).expoGo.ok).toBe(false);
    expect(readdirSync(join(s.dataDir, "ios", "expo-go"))).toEqual([]);
  });
});

describe("シミュレーターでの確認", () => {
  it("サンドボックスをかけて起動し、確認してから開いて操作し、終わったら端末を消す", async () => {
    const mac = fakeMac();
    const s = simulators(mac);
    const m = await metro();
    const r = await s.ios.check(
      s.root,
      normalizeIosInput({
        appearance: "dark",
        steps: [{ tap: "足す" }, { tap: "下のボタン" }, { type: "牛乳" }, { screenshot: "1.png" }, { elements: true }],
      }),
      { ports: [m.port] },
    );
    expect(r).toMatchObject({
      device: "iPhone 17",
      ios: "26.3.1",
      opened: true,
      shots: [".aidc-cache/ios-check/1.png"],
    });
    expect(r.errors).toEqual([]);
    const text = iosResultText(r);
    expect(text).toContain("「足す」を押した");
    expect(text).toContain("「下のボタン」は画面の外にあります");
    expect(text).toContain("Button 「足す」 testID add (24, 200) 354×40");
    expect(existsSync(join(s.root, ".aidc-cache", "ios-check", "1.png"))).toBe(true);
    const at = (x: string | RegExp) => mac.calls.findIndex((c) => (typeof x === "string" ? c.includes(x) : x.test(c)));
    // 起動のときにサンドボックスを渡し、確かめてから入れて開く
    const boot = mac.env[at(/simctl --set \S+ boot /)] ?? {};
    for (const p of ["SIMCTL_CHILD_", "SIMCTL_CHILD___XPC_"]) {
      expect(boot[`${p}DYLD_INSERT_LIBRARIES`]).toMatch(/guard\.dylib$/);
      expect(boot[`${p}AIDC_GUARD`]).toMatch(/guard\.bin$/);
      expect(boot[`${p}AIDC_GUARD_CANARY`]).toBe(join(realpathSync(s.dataDir), "ios", "canary"));
    }
    expect(at(/^check /)).toBeGreaterThan(at("bootstatus"));
    expect(at(/^check /)).toBeLessThan(at("openurl"));
    expect(mac.calls[at("openurl")]).toContain(`exp://127.0.0.1:${m.port}?`);
    expect(mac.calls[at("appearance")]).toContain("dark");
    // 「Expo Go で開きますか」は AIDC が押す。CEO 自身のシミュレーターには触れない（どの操作も専用の置き場を指す）
    expect(at("axe tap -x 250 -y 460")).toBeGreaterThan(0);
    for (const c of mac.calls.filter((x) => /^simctl (?!list)/.test(x))) expect(c).toContain("--set");
    for (const c of mac.calls.filter((x) => /^axe (tap|swipe|key|describe)/.test(x)))
      expect(c).toContain("--device-set");
    expect(mac.calls.some((c) => c.startsWith("axe agent"))).toBe(false);
    expect(mac.calls.slice(-2).map((c) => c.split(" ").slice(3).join(" "))).toEqual(["shutdown all", "delete all"]);
    expect(s.sets()).toEqual([]);
  }, 20_000);

  it("横向きでは、操作の道具が縦向きとみなす分だけ押す位置を直し、写しの向きを直す", async () => {
    const mac = fakeMac();
    const s = simulators(mac);
    const m = await metro();
    const r = await s.ios.check(
      s.root,
      normalizeIosInput({ orientation: "landscape", steps: [{ tap: [100, 50] }, { screenshot: "a.png" }] }),
      { ports: [m.port] },
    );
    expect(r.steps.join("\n")).toContain("横向きにした");
    expect(mac.calls.some((c) => c.startsWith("axe tap -x 352 -y 100"))).toBe(true);
    expect(mac.calls.some((c) => c.startsWith("sips -r 270"))).toBe(true);
  }, 20_000);

  it("サンドボックスの外のプロセスがあれば、アプリを開かずに止めて端末を消す", async () => {
    const mac = fakeMac({ unguarded: ["/sim/WebKit"] });
    const s = simulators(mac);
    const m = await metro();
    const r = await s.ios.check(s.root, normalizeIosInput({}), { ports: [m.port] });
    expect(r.opened).toBe(false);
    expect(r.steps.join("\n")).toContain("サンドボックスのかかっていないプロセスがある");
    expect(mac.calls.some((c) => c.includes("openurl") || c.includes(" install "))).toBe(false);
    expect(s.sets()).toEqual([]);
  }, 20_000);

  it("確認の途中で Metro が止まったら、操作を続けずに、立て直し方を返す", async () => {
    const mac = fakeMac();
    const m = await metro();
    const s = simulators(mac, {
      run: async (c, a, o) => {
        if (a.includes("openurl")) m.close();
        return mac.run(c, a, o);
      },
    });
    const r = s.ios.check(s.root, normalizeIosInput({ steps: [{ tap: "足す" }] }), { ports: [m.port] });
    await expect(r).rejects.toThrow(/Metro が止まりました。.*timeout: 7200000/);
    expect(mac.calls.some((c) => c.startsWith("axe tap -x 201"))).toBe(false);
    expect(s.sets()).toEqual([]);
  }, 20_000);

  it("開けるのはその社員の Metro だけで、アプリの問題は端末を起動する前に返す", async () => {
    const mac = fakeMac();
    const s = simulators(mac);
    const check = (ports: number[], input = {}) => s.ios.check(s.root, normalizeIosInput(input), { ports });
    await expect(check([])).rejects.toThrow(/Metro）が見つかりません/);
    const m = await metro();
    await expect(check([m.port], { port: 4319 })).rejects.toThrow(/あなたの作業で動いているサーバーではありません/);
    for (const [o, message] of [
      [{ sdk: "57.0.0" }, /SDK は 57\.0\.0 ですが/],
      [{ bundle: [500, '{"message":"App.tsx: 文の誤り"}'] }, /まとめられませんでした：App\.tsx: 文の誤り/],
      [{ asset: "http://127.0.0.1:1/index.bundle" }, /あなたの Metro ではありません/],
      [{ asset: "http://example.com/index.bundle" }, /あなたの Metro ではありません/],
      [{ moved: true }, /取れませんでした/],
    ] as const) {
      const bad = await metro(o as Parameters<typeof metro>[0]);
      const r = await check([bad.port]);
      expect(r.errors.join("\n")).toMatch(message);
      expect(r.device).toBe("");
    }
    expect(mac.calls.some((c) => c.includes("create"))).toBe(false);
  });

  it("アプリの相手のサーバーは、その社員が立てたものだけを開き、住所をリンクの # の後ろで渡す", async () => {
    const mac = fakeMac();
    let profile = "";
    const s = simulators(mac, {
      run: async (c, a, o) => {
        if (String(a[0]).endsWith("guard.sb")) profile = readFileSync(String(a[0]), "utf8");
        return mac.run(c, a, o);
      },
    });
    const m = await metro();
    const check = (server: number) =>
      s.ios.check(s.root, normalizeIosInput({ server }), { ports: [m.port, 4000, 4001] });
    // ほかの人のサーバーや、Metro そのものは指せない
    await expect(check(5000)).rejects.toThrow(/server のポート 5000 は、あなたの作業で動いている/);
    await expect(check(m.port)).rejects.toThrow(/相手のサーバーではありません/);
    expect(mac.calls.some((c) => c.includes("create"))).toBe(false);
    expect((await check(4000)).opened).toBe(true);
    const opened = mac.calls.find((c) => c.includes("openurl"));
    expect(opened).toMatch(
      new RegExp(`exp://127\\.0\\.0\\.1:${m.port}\\?[^#]+#aidc=http%3A%2F%2F127\\.0\\.0\\.1%3A4000$`),
    );
    expect(profile.match(/localhost:\d+/g)).toEqual([`localhost:${m.port}`, "localhost:4000"]);
  }, 20_000);

  it("要るものや空き容量が足りなければ始めない", async () => {
    const m = await metro();
    const go = (o: Parameters<typeof simulators>[1]) => {
      const s = simulators(fakeMac(), o);
      return s.ios.check(s.root, normalizeIosInput({}), { ports: [m.port] });
    };
    await expect(go({ expoGo: false })).rejects.toThrow(/Expo Go（CEOが PC の/);
    await expect(go({ axe: false })).rejects.toThrow(/AXe.*report_blocker/);
    await expect(go({ freeBytes: () => 1024 ** 3 })).rejects.toThrow(/空き容量が足りません（空き 1\.0GB/);
  });

  it("1台ずつ動かし、待ちきれなければ返す。中止と終了では端末を消す", async () => {
    const mac = fakeMac();
    mac.state.hang = new EventEmitter();
    const booting = new Promise((r) => mac.state.hang?.once("booting", r));
    const s = simulators(mac, { waitSeconds: 0.2 });
    const m = await metro();
    const ac = new AbortController();
    const first = s.ios.check(s.root, normalizeIosInput({}), { ports: [m.port], signal: ac.signal });
    await booting;
    expect(s.sets()).toHaveLength(1);
    expect(s.sets()[0]).toMatch(new RegExp(`^aidc-ios-${process.pid}-`));
    await expect(s.ios.check(s.root, normalizeIosInput({}), { ports: [m.port] })).rejects.toThrow(/ほかの社員が/);
    ac.abort();
    await expect(first).rejects.toThrow(/作業が止められた/);
    expect(s.sets()).toEqual([]);

    const again = new Promise((r) => mac.state.hang?.once("booting", r));
    const second = s.ios.check(s.root, normalizeIosInput({}), { ports: [m.port] });
    second.catch(() => {});
    await again;
    await s.ios.stop();
    await expect(second).rejects.toThrow(IosInputError);
    expect(s.sets()).toEqual([]);
  }, 20_000);

  it("時間の上限で止め、そこまでの結果を返す", async () => {
    const s = simulators(fakeMac(), { limitSeconds: 4 });
    const m = await metro();
    const r = await s.ios.check(s.root, normalizeIosInput({ steps: [{ wait: 60 }] }), { ports: [m.port] });
    expect(r.timedOut).toBe(true);
    expect(r.steps.at(-1)).toContain("時間の上限（4秒）");
    expect(s.sets()).toEqual([]);
  }, 20_000);

  it("前の AIDC が残した端末だけを片付ける", async () => {
    const mac = fakeMac();
    const s = simulators(mac);
    for (const n of ["aidc-ios-111-a", "aidc-ios-222-b", "other"]) mkdirSync(join(s.tmp, n));
    await s.ios.cleanLeftovers((pid) => pid === 222);
    expect(s.sets().sort()).toEqual(["aidc-ios-222-b", "other"]);
    expect(mac.calls.filter((c) => c.includes("aidc-ios-111-a"))).toHaveLength(2);
  });

  it("スクリーンショットは、社員が置いたリンクをたどって作業フォルダの外に書かない", async () => {
    const s = simulators(fakeMac());
    const m = await metro();
    const outside = tempDir("aidc-ios-test-out-");
    symlinkSync(outside, join(s.root, ".aidc-cache"));
    const r = await s.ios.check(s.root, normalizeIosInput({ steps: [{ screenshot: "x.png" }] }), { ports: [m.port] });
    expect(r.steps.join("\n")).toContain("作業フォルダの外を指している");
    expect(readdirSync(outside)).toEqual([]);
  }, 20_000);
});

describe("権限と道具", () => {
  function company() {
    const store = openStore(":memory:");
    const db = store.db;
    const dataDir = tempDir("aidc-ios-test-co-");
    const engine = new Engine({
      seed: "sample",
      store,
      agent: new TurnConnector({}),
      dataDir,
      manual: true,
      ios: fakeIos(),
    });
    const set = (k: string, v: string) =>
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(k, v);
    return { db, engine, ctx: engine.ctx, set };
  }

  it("初めは使えず、Bash も持つ社員だけが使える。外部への送信を止めても使える（v0.108）", () => {
    const { db, set } = company();
    const caps = ["command", "ios"] as const;
    expect(judge(db, "", "ios")).toEqual({ ok: false, reason: "app" });
    expect(toolsFor(db, [...caps]).ios).toBe(false);
    set("access.capabilities", "web,command,browser,ios");
    expect(judge(db, "", "ios")).toEqual({ ok: true });
    expect(toolsFor(db, [...caps]).ios).toBe(true);
    expect(toolsFor(db, ["ios"]).ios).toBe(false);
    // 端末は手元の Metro にだけつながるため、外への送信の設定によらず使える
    for (const external of ["read", "none"]) {
      set("access.external", external);
      expect(toolsFor(db, [...caps]).ios).toBe(true);
      expect(judge(db, "", "ios")).toEqual({ ok: true });
    }
    const ren = queries.org(db).employees.find((e) => e.handle === "ren");
    db.prepare("UPDATE employees SET capabilities = ? WHERE handle = 'ren'").run('["ios"]');
    expect(effectiveCapabilities(db, { employeeId: ren?.id ?? "" }).some((c) => c.capability === "ios")).toBe(true);
  });

  it("道具は権限があるときだけ見せ、足りないものは部長に伝えられる形で返す", async () => {
    const { ctx, db } = company();
    const ren = queries.org(db).employees.find((e) => e.handle === "ren")?.id ?? "";
    const stopped: number[] = [];
    const caller: Caller = {
      agentRunId: "",
      employeeId: ren,
      runId: "",
      role: "member",
      servers: true,
      ios: true,
      serverPorts: () => [5000],
      stopServer: (p) => p === 5000 && stopped.push(p) > 0,
    };
    const names = (c: Caller) => toolsOf(c).map((t) => t.name);
    expect(names(caller)).toEqual(expect.arrayContaining(["check_on_ios", "stop_server"]));
    expect(names({ ...caller, ios: false, servers: false })).not.toEqual(expect.arrayContaining(["check_on_ios"]));
    expect(names({ ...caller, ios: false, servers: false })).not.toContain("stop_server");
    // 部長も権限があれば使える（Q120）。足りないときの頼み先は役職で違う
    expect(names({ ...caller, role: "manager" })).toEqual(expect.arrayContaining(["check_on_ios", "stop_server"]));
    expect(names({ ...caller, role: "manager", ios: false, servers: false })).not.toContain("check_on_ios");
    const ask = await callToolAsync(ctx, { ...caller, role: "manager", ios: false }, "check_on_ios", {});
    expect(ask.text).toContain("request_decision の capability に ios を入れてCEOに依頼");
    expect(await callToolAsync(ctx, { ...caller, ios: false }, "check_on_ios", {})).toMatchObject({ isError: true });

    const id = createProject(ctx, { title: "アプリ", body: "作る", goal: "動く", completionApproval: false });
    requestProject(ctx, id, queries.org(db).departments[0]?.id, 1);
    const me = { ...caller, runId: queries.project(db, id)?.run?.id ?? "" };
    const missing = await callToolAsync(ctx, me, "check_on_ios", {});
    expect(missing).toMatchObject({ isError: true });
    expect(missing.text).toContain("report_blocker で部長に知らせてください");
    expect((await callToolAsync(ctx, me, "check_on_ios", { device: "watch" })).text).toContain("device は");
    await ctx.ios?.download();
    const done = await callToolAsync(ctx, me, "check_on_ios", { device: "ipad", steps: [{ tap: "足す" }] });
    expect(done.isError).toBeFalsy();
    expect(done.text).toContain("iPad (A16)");
    const h = db.prepare("SELECT summary FROM history WHERE kind = 'tool:check_on_ios'").all() as { summary: string }[];
    expect(h.map((x) => x.summary)).toEqual([
      "iOS シミュレーターで確認した：iPad（エラー 0件、スクリーンショット 0枚）",
    ]);

    expect((await callToolAsync(ctx, me, "stop_server", { port: 5000 })).text).toContain(
      "ポート 5000 のサーバーを止めました",
    );
    expect(stopped).toEqual([5000]);
    expect(await callToolAsync(ctx, me, "stop_server", { port: 80 })).toMatchObject({ isError: true });
  });
});

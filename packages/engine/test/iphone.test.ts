import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "@aidc/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createProject, Engine, queries, requestProject } from "../src/index.ts";
import { osRun } from "../src/ios-sim.ts";
import {
  checkIosApp,
  checkIosProject,
  deviceErrorText,
  fakeIphoneTool,
  type IphoneFacts,
  type IphoneUse,
  installIphone,
  iphoneBundleId,
  iphoneInfo,
  MacIphone,
  machOProblem,
  maskSigning,
  planIphone,
  readDevices,
  readProfile,
  xcodeBuildProfile,
  xcodeHelpersIn,
} from "../src/iphone.ts";
import { workspaceDir } from "../src/ops.ts";
import { parsePlist, plistXml } from "../src/plist.ts";
import { ownTmpDir } from "../src/temp.ts";
import { type Caller, callToolAsync } from "../src/tools.ts";
import { normalizeLaunch, tryInfo } from "../src/tryout.ts";
import { TurnConnector } from "./turns.ts";

// iPhone に入れる（要件 Q122 (9)）：社員が署名なしで組み立てた .app を確かめ、AIDC が署名して iPhone に入れる

const temp = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `aidc-${name}-`)));
const DAY = 24 * 60 * 60_000;
const NOW = Date.parse("2026-12-20T00:00:00Z");
const TEAM = "TEAM000001";

/** 64bit の Mach-O の頭（読み込みの指示は LC_BUILD_VERSION の1つ） */
function machO(o: { cpu?: number; platform?: number } = {}) {
  const b = Buffer.alloc(32 + 24);
  b.writeUInt32LE(0xfeedfacf, 0);
  b.writeUInt32LE(o.cpu ?? 0x0100000c, 4);
  b.writeUInt32LE(1, 16);
  b.writeUInt32LE(24, 20);
  b.writeUInt32LE(0x32, 32);
  b.writeUInt32LE(24, 36);
  b.writeUInt32LE(o.platform ?? 2, 40);
  return b;
}

/** 社員が署名なしで組み立てた形の .app */
function fakeApp(root: string, name = "Game.app", o: { platforms?: string[]; exe?: Buffer } = {}) {
  const app = join(root, "build", name);
  mkdirSync(join(app, "Frameworks"), { recursive: true });
  writeFileSync(
    join(app, "Info.plist"),
    plistXml({
      CFBundleExecutable: "Game",
      CFBundleIdentifier: "com.example.game",
      CFBundleSupportedPlatforms: o.platforms ?? ["iPhoneOS"],
    }),
  );
  writeFileSync(join(app, "Game"), o.exe ?? machO());
  writeFileSync(join(app, "Game.pck"), "x".repeat(1000));
  return { app, folder: `build/${name}` };
}

const facts = (o: Partial<IphoneFacts> = {}): IphoneFacts => ({
  xcode: true,
  team: { id: TEAM, free: false },
  certs: [{ sha1: "A".repeat(40), expires: NOW + 300 * DAY, team: TEAM }],
  profiles: [
    {
      path: "/p.mobileprovision",
      team: TEAM,
      appId: `${TEAM}.*`,
      expires: NOW + 200 * DAY,
      devices: ["UDID-1"],
      certs: ["A".repeat(40)],
      development: true,
      entitlements: {},
    },
  ],
  devices: [
    {
      identifier: "ID-1",
      udid: "UDID-1",
      model: "iPhone 17",
      os: "26.3.1",
      paired: true,
      developerMode: true,
      connected: true,
    },
  ],
  ...o,
});

describe("iPhone に入れる：準備の様子", () => {
  it("そろっていれば使うものを決め、画面にはチームの ID も端末の識別子も出さない", () => {
    const { view, use } = planIphone(facts(), NOW);
    expect(view).toMatchObject({
      team: "paid",
      certificate: { expires: new Date(NOW + 300 * DAY).toISOString() },
      profile: { device: true },
      device: { model: "iPhone 17", connected: true },
      missing: [],
      willPrepare: false,
    });
    expect(JSON.stringify(view)).not.toMatch(/TEAM000001|UDID-1|ID-1|AAAA/);
    expect(use).toMatchObject({ team: TEAM, cert: "A".repeat(40), device: { udid: "UDID-1" } });
    expect(use?.profile?.path).toBe("/p.mobileprovision");
  });

  it("足りないものは、CEO が直せる順に直し方を示す", () => {
    const missing = (o: Partial<IphoneFacts>) => planIphone(facts(o), NOW).view.missing;
    expect(missing({ xcode: false })[0]).toContain("Xcode を App Store から");
    expect(missing({ team: undefined })[0]).toContain("Apple Accounts で、開発者登録をした");
    expect(missing({ team: { id: TEAM, free: true } })[0]).toContain("無料のアカウントでは入れられません");
    expect(missing({ certs: [] })[0]).toContain("Manage Certificates");
    // 期限が近い証明書は使わない
    expect(missing({ certs: [{ sha1: "A".repeat(40), expires: NOW + 1000, team: TEAM }] })[0]).toContain(
      "Manage Certificates",
    );
    // ほかのチームの証明書は使わない
    expect(missing({ certs: [{ sha1: "A".repeat(40), expires: NOW + 300 * DAY, team: "OTHER00001" }] })[0]).toContain(
      "Manage Certificates",
    );
    const d = facts().devices[0];
    if (!d) throw new Error();
    expect(missing({ devices: [] })[0]).toContain("ケーブルでつなぎ");
    expect(missing({ devices: [{ ...d, paired: false }] })[0]).toContain("ペアリング");
    expect(missing({ devices: [{ ...d, developerMode: false }] })[0]).toContain("デベロッパモード");
    expect(missing({ devices: [{ ...d, connected: false }] })[0]).toContain("同じ Wi-Fi");
    // iOS 17 より古い端末は、iOS を上げるよう示す（v0.127）。使える端末があれば、そちらを先に選ぶ
    const old = { ...d, udid: "UDID-OLD", os: "", paired: false, developerMode: false, connected: false, tooOld: true };
    expect(missing({ devices: [old] })[0]).toContain("iOS 17 以降に上げ");
    const both = planIphone(facts({ devices: [old, d] }), NOW);
    expect(both.view.missing).toEqual([]);
    expect(both.view.devices.map((x) => x.tooOld ?? false)).toEqual([false, true]);
    expect(both.view.devices[1]?.ready).toBe(false);
    expect(planIphone(facts({ xcode: false }), NOW).use).toBeUndefined();
  });

  it("プロファイルが無い・iPhone を含まないときは、AIDC が用意してから入れる", () => {
    const p = facts().profiles[0];
    if (!p) throw new Error();
    const none = planIphone(facts({ profiles: [] }), NOW);
    expect(none.view).toMatchObject({ profile: null, willPrepare: true, missing: [] });
    expect(none.use?.profile).toBeUndefined();
    const other = planIphone(facts({ profiles: [{ ...p, devices: ["UDID-9"] }] }), NOW);
    expect(other.view).toMatchObject({ profile: { device: false }, willPrepare: true });
    // アプリごとのプロファイル、配布用、期限切れ、証明書の違うものは使わない
    for (const bad of [
      { ...p, appId: `${TEAM}.com.example` },
      { ...p, development: false },
      { ...p, expires: NOW - DAY },
      { ...p, certs: ["B".repeat(40)] },
    ])
      expect(planIphone(facts({ profiles: [bad] }), NOW).view.willPrepare).toBe(true);
  });

  it("プロファイルと devicectl の出力を読む", () => {
    const der = Buffer.from("証明書の中身");
    const xml = plistXml({
      TeamIdentifier: [TEAM],
      Platform: ["iOS", "xrOS"],
      ProvisionedDevices: ["UDID-1", "UDID-2"],
      Entitlements: { "application-identifier": `${TEAM}.*`, "get-task-allow": true },
      DeveloperCertificates: [der.toString("base64")],
    }).replace("<dict>", "<dict>\n\t<key>ExpirationDate</key>\n\t<date>2027-12-20T07:39:13Z</date>");
    const p = readProfile(xml, "/x");
    expect(p).toMatchObject({
      team: TEAM,
      appId: `${TEAM}.*`,
      devices: ["UDID-1", "UDID-2"],
      development: true,
      expires: Date.parse("2027-12-20T07:39:13Z"),
      certs: [createHash("sha1").update(der).digest("hex").toUpperCase()],
    });
    expect(readProfile("<plist><dict/></plist>", "/y")).toBeUndefined();
    const json = JSON.stringify({
      result: {
        devices: [
          {
            identifier: "ID-1",
            connectionProperties: { pairingState: "paired", tunnelState: "connected", transportType: "wired" },
            deviceProperties: { name: "名前の入った端末", developerModeStatus: "enabled", osVersionNumber: "26.3.1" },
            hardwareProperties: { platform: "iOS", reality: "physical", udid: "UDID-1", marketingName: "iPhone 17" },
          },
          {
            identifier: "ID-2",
            connectionProperties: { pairingState: "unpaired", tunnelState: "unavailable" },
            deviceProperties: { developerModeStatus: "disabled" },
            hardwareProperties: { platform: "iOS", reality: "physical", udid: "UDID-2", deviceType: "iPad" },
          },
          {
            identifier: "ID-3",
            connectionProperties: { pairingState: "unsupported", tunnelState: "unavailable" },
            deviceProperties: {},
            hardwareProperties: { platform: "iOS", reality: "physical", udid: "UDID-3", deviceType: "iPad" },
          },
          {
            identifier: "ID-4",
            connectionProperties: {
              pairingState: "paired",
              transportType: "localNetwork",
              tunnelState: "disconnected",
            },
            deviceProperties: { developerModeStatus: "enabled", osVersionNumber: "16.7.10" },
            hardwareProperties: { platform: "iOS", reality: "physical", udid: "UDID-4", deviceType: "iPhone" },
          },
          { identifier: "W", hardwareProperties: { platform: "watchOS", reality: "physical", udid: "W" } },
        ],
      },
    });
    expect(readDevices(json)).toEqual([
      {
        identifier: "ID-1",
        udid: "UDID-1",
        model: "iPhone 17",
        os: "26.3.1",
        paired: true,
        developerMode: true,
        connected: true,
      },
      {
        identifier: "ID-2",
        udid: "UDID-2",
        model: "iPad",
        os: "",
        paired: false,
        developerMode: false,
        connected: false,
      },
      {
        identifier: "ID-3",
        udid: "UDID-3",
        model: "iPad",
        os: "",
        paired: false,
        developerMode: false,
        connected: false,
        tooOld: true,
      },
      {
        identifier: "ID-4",
        udid: "UDID-4",
        model: "iPhone",
        os: "16.7.10",
        paired: true,
        developerMode: true,
        // 同じ Wi-Fi で見えている端末も、つながっているとする
        connected: true,
        tooOld: true,
      },
    ]);
    expect(JSON.stringify(readDevices(json))).not.toContain("名前の入った端末");
    expect(readDevices("壊れた")).toEqual([]);
  });

  it("失敗の出力を直せる言葉にし、証明書の名前・メールアドレス・伏せる値を出さない", () => {
    expect(deviceErrorText("ERROR: The device is locked.")).toContain("ロックを外して");
    expect(deviceErrorText("Developer Mode is disabled")).toContain("デベロッパモード");
    expect(deviceErrorText("The device is unavailable")).toContain("つながりませんでした");
    expect(deviceErrorText("A valid provisioning profile for this executable was not found")).toContain("署名が");
    expect(deviceErrorText("何か")).toBe("iPhone にインストールできませんでした");
    const masked = maskSigning(
      'Signing Identity: "Apple Development: 山田 太郎 (ABCDE12345)"\nyamada@example.com TEAM000001 端末の名前',
      [TEAM, "端末の名前"],
    );
    expect(masked).not.toMatch(/山田|example\.com|TEAM000001|端末の名前/);
    expect(masked).toContain("Apple Development: ＊＊＊");
  });
});

describe("iPhone に入れる：社員がビルドした .app の確認", () => {
  it("実機向けの arm64 なら通し、シミュレーター向け・ほかの CPU・Mach-O でないものは断る", () => {
    expect(machOProblem(machO())).toBeNull();
    expect(machOProblem(machO({ platform: 7 }))).toContain("シミュレーター向け");
    expect(machOProblem(machO({ platform: 1 }))).toContain("iPhone 向けではありません");
    expect(machOProblem(machO({ cpu: 0x01000007 }))).toContain("arm64 向けではありません");
    expect(machOProblem(Buffer.from("#!/bin/sh\n"))).toContain("実行ファイルではありません");
    // fat：arm64 の部分を見る
    const thin = machO();
    const fat = Buffer.alloc(8 + 20);
    fat.writeUInt32BE(0xcafebabe, 0);
    fat.writeUInt32BE(1, 4);
    fat.writeUInt32BE(0x0100000c, 8);
    fat.writeUInt32BE(28, 16);
    fat.writeUInt32BE(thin.length, 20);
    expect(machOProblem(Buffer.concat([fat, thin]))).toBeNull();
  });

  it("中身を確認して大きさを返す。拡張・外を指すリンク・シミュレーター向け・場所の誤りは断る", async () => {
    const root = temp("iapp");
    const { folder } = fakeApp(root);
    const ok = await checkIosApp(root, folder);
    expect(ok).toMatchObject({ bytes: expect.any(Number), bundleId: "com.example.game" });
    expect(ok.bytes).toBeGreaterThan(1000);

    await expect(checkIosApp(root, "build")).rejects.toThrow(/\.app の場所/);
    await expect(checkIosApp(root, "../x.app")).rejects.toThrow(/\.app の場所/);
    await expect(checkIosApp(root, "build/None.app")).rejects.toThrow(/ありません/);

    const sim = fakeApp(root, "Sim.app", { platforms: ["iPhoneSimulator"] });
    await expect(checkIosApp(root, sim.folder)).rejects.toThrow(/シミュレーター向け/);
    const simExe = fakeApp(root, "SimExe.app", { exe: machO({ platform: 7 }) });
    await expect(checkIosApp(root, simExe.folder)).rejects.toThrow(/シミュレーター向け/);

    const ext = fakeApp(root, "Ext.app");
    mkdirSync(join(ext.app, "PlugIns", "Widget.appex"), { recursive: true });
    await expect(checkIosApp(root, ext.folder)).rejects.toThrow(/拡張/);

    const link = fakeApp(root, "Link.app");
    symlinkSync(tmpdir(), join(link.app, "Frameworks", "outside"));
    await expect(checkIosApp(root, link.folder)).rejects.toThrow(/外を指すリンク/);
  });

  it("部長は種類 ios で .app を添え、プレビューには出さない", () => {
    expect(normalizeLaunch({ title: "ゲーム", folder: "build/Game.app", kind: "ios" })).toEqual({
      title: "ゲーム",
      folder: "build/Game.app",
      command: "",
      output: ".",
      device: "iphone",
      from: "manager",
      kind: "ios",
    });
    expect(() => normalizeLaunch({ title: "ゲーム", folder: "build", kind: "ios" })).toThrow(/\.xcodeproj/);
    expect(normalizeLaunch({ title: "ゲーム", folder: "./ios/Game.xcodeproj/", kind: "ios" })).toMatchObject({
      folder: "ios/Game.xcodeproj",
      kind: "ios",
    });
    expect(() => normalizeLaunch({ title: "ゲーム", folder: "b/G.app", command: "make", kind: "ios" })).toThrow(
      /command を書きません/,
    );
  });

  it("プロジェクトごとに、決まったアプリの ID を付ける", () => {
    expect(iphoneBundleId("p1")).toMatch(/^aidc\.app\.p[0-9a-f]{12}$/);
    expect(iphoneBundleId("p1")).toBe(iphoneBundleId("p1"));
    expect(iphoneBundleId("p1")).not.toBe(iphoneBundleId("p2"));
  });

  it("plist の読み書き", () => {
    const v = { a: "x<&>", b: true, c: 3, d: ["e"], f: { g: false } };
    expect(parsePlist(plistXml(v))).toEqual(v);
  });
});

/** Godot が書き出した形の Xcode のプロジェクト */
function fakeProject(root: string, name = "Game") {
  const dir = join(root, "ios");
  mkdirSync(join(dir, `${name}.xcodeproj`), { recursive: true });
  writeFileSync(join(dir, `${name}.xcodeproj`, "project.pbxproj"), "// !$*UTF8*$!\n{}\n");
  mkdirSync(join(dir, name), { recursive: true });
  writeFileSync(join(dir, `${name}.pck`), "pck");
  return { dir, folder: `ios/${name}.xcodeproj` };
}

describe("iPhone に入れる：Xcode のプロジェクトを AIDC がビルドする", () => {
  it("プロジェクトの場所と中身を確認し、プロジェクトのフォルダごとの大きさを返す", () => {
    const root = temp("iphone-proj");
    const { dir, folder } = fakeProject(root);
    expect(checkIosProject(root, folder)).toMatchObject({
      project: join(dir, "Game.xcodeproj"),
      dir,
      bytes: Buffer.byteLength("// !$*UTF8*$!\n{}\n") + 3,
    });
    expect(() => checkIosProject(root, "ios/Game")).toThrow(/\.xcodeproj/);
    expect(() => checkIosProject(root, "../x/Game.xcodeproj")).toThrow(/\.xcodeproj/);
    expect(() => checkIosProject(root, "ios/None.xcodeproj")).toThrow(/ありません/);
    mkdirSync(join(dir, "Empty.xcodeproj"));
    expect(() => checkIosProject(root, "ios/Empty.xcodeproj")).toThrow(/project\.pbxproj/);
    symlinkSync(tmpdir(), join(dir, "Game", "out"));
    expect(() => checkIosProject(root, folder)).toThrow(/外を指すリンク/);
  });

  it("サンドボックスの中で起動した Xcode の常駐の道具を、起動の時刻で選ぶ", () => {
    const ps = [
      "  101     1 Sun Dec 20 17:49:08 2026     /Applications/Xcode.app/Contents/Developer/usr/bin/ibtoold",
      "  102   101 Sun Dec 20 17:50:04 2026     /Applications/Xcode.app/Contents/Developer/Platforms/iPhoneSimulator.platform/Developer/Library/Xcode/Overlays/IBAgent-iOS",
      "  103     1 Sun Dec 20 17:50:04 2026     /usr/bin/ibtool",
      "  104     1 Mon Dec  7 09:01:02 2026     /Applications/Xcode.app/Contents/Developer/usr/bin/ibtoold",
      // Xcode の画面の編集が使う IBAgent（Xcode が起動したもの）は止めない
      "  105   200 Sun Dec 20 17:50:05 2026     /Applications/Xcode.app/Contents/Developer/Platforms/iPhoneSimulator.platform/Developer/Library/Xcode/Overlays/IBAgent-iOS",
      "  200     1 Sun Dec 20 09:00:00 2026     /Applications/Xcode.app/Contents/MacOS/Xcode",
    ].join("\n");
    expect(xcodeHelpersIn(ps)).toEqual([101, 102, 104]);
    expect(xcodeHelpersIn(ps, new Date("Sun Dec 20 17:50:00 2026").getTime())).toEqual([102]);
  });

  it("ビルドのサンドボックスは、通信を断り、写しと一時フォルダ（AIDC 自身のものを除く）にだけ書かせる", () => {
    const p = xcodeBuildProfile({
      work: "/T/aidc-own/aidc-iphone-x",
      macTmp: "/T",
      ownTmp: "/T/aidc-own",
      denyRead: ["/data", "/Users/ceo/.ssh"],
    });
    expect(p).toContain("(deny network*)");
    // Unity の組み立ての部品どうしの連絡だけを、名前の形で許す（一時フォルダのほかのアプリのソケットには届かせない）
    const nets = p.split("\n").filter((l) => l.startsWith("(allow network"));
    expect(nets).toHaveLength(1);
    const allowed = [...(nets[0] ?? "").matchAll(/\(local unix-socket \(path-regex #"([^"]+)"\)\)/g)].map(
      (m) => new RegExp(m[1] ?? ""),
    );
    const ok = (s: string) => allowed.some((r) => r.test(s));
    expect(ok("/T/hkfsmssc.0em/ipc_87274_htc_0")).toBe(true);
    expect(ok("/T/hkfsmssc.0em/ipc_87274_cth_0")).toBe(true);
    expect(ok("/T/dotnet-diagnostic-87274-1766-socket")).toBe(true);
    expect(ok("/T/vscode-git-0123.sock")).toBe(false);
    expect(ok("/private/tmp/com.apple.launchd.x/Listeners")).toBe(false);
    expect(nets[0]).not.toContain("subpath");
    // あとの決まりが勝つため、一時フォルダ → AIDC 自身のもの（断る）→ 写し（許す）の順に書く
    const order = [
      '(subpath "/T")',
      '(deny file-write* (subpath "/T/aidc-own"))',
      '(allow file-write* (subpath "/T/aidc-own/aidc-iphone-x"))',
    ];
    expect(order.map((x) => p.indexOf(x)).every((n, i, a) => n >= 0 && (i === 0 || n > (a[i - 1] ?? 0)))).toBe(true);
    expect(p).toContain('(deny file-read* (subpath "/data") (subpath "/Users/ceo/.ssh"))');
    expect(() => xcodeBuildProfile({ work: '/a"b', macTmp: "/T", ownTmp: "/T/o", denyRead: [] })).toThrow();
  });
});

describe("iPhone に入れる：プロジェクトから", () => {
  const engines: Engine[] = [];
  afterEach(async () => {
    for (const e of engines.splice(0)) await e.stop();
  });

  function setup(tool = fakeIphoneTool()) {
    const store = openStore(":memory:");
    const engine = new Engine({
      seed: "sample",
      store,
      agent: new TurnConnector({}),
      dataDir: temp("iphone-data"),
      replayScenario: "t",
      manual: true,
      iphone: tool,
    });
    engines.push(engine);
    const dept = queries.org(store.db).departments[0];
    const id = createProject(engine.ctx, { title: "ゲーム", body: "作る", goal: "遊べる", completionApproval: false });
    requestProject(engine.ctx, id, dept?.id, 1);
    const runId = queries.project(store.db, id)?.run?.id ?? "";
    const manager: Caller = { agentRunId: "a", employeeId: dept?.managerId ?? "", runId, role: "manager" };
    const until = async (states: string[]) => {
      for (let i = 0; i < 200; i++) {
        const j = iphoneInfo(engine.ctx, id).job;
        if (j && states.includes(j.state)) return j;
        await new Promise((ok) => setTimeout(ok, 20));
      }
      throw new Error("終わりませんでした");
    };
    return { store, engine, id, runId, manager, root: workspaceDir(engine.ctx, runId), tool, until };
  }
  const left = () => readdirSync(ownTmpDir()).filter((f) => f.startsWith("aidc-iphone-"));
  // 片付けは「入れ終わった」の知らせのあとに進むため、Mac が混んでいても、終わるまで待って確かめる
  const cleaned = (before: string[]) =>
    vi.waitFor(() => expect(left().filter((f) => !before.includes(f))).toEqual([]), { timeout: 5000 });

  it("添えた .app を、用意・署名・取り付け・起動の順に入れ、業務履歴に残す。写しは残さない", async () => {
    const s = setup(fakeIphoneTool({ needsPrepare: true }));
    const { folder } = fakeApp(s.root);
    const before = left();
    const r = await callToolAsync(s.engine.ctx, s.manager, "set_launch", {
      items: [{ title: "3D ゲーム", folder, device: "iphone", kind: "ios" }],
    });
    expect(r.isError).toBeFalsy();
    expect(tryInfo(s.engine.ctx, s.id).launches).toEqual([]);
    expect(iphoneInfo(s.engine.ctx, s.id)).toMatchObject({
      apps: [{ title: "3D ゲーム", folder }],
      blocked: null,
      job: null,
    });
    await installIphone(s.engine.ctx, s.id, 0);
    const j = await s.until(["done", "failed"]);
    expect(j).toMatchObject({ state: "done", model: "iPhone 17", error: null });
    const bundle = iphoneBundleId(s.id);
    expect(s.tool.calls).toEqual(["prepare", `sign Game.app ${bundle}`, "install Game.app", `launch ${bundle}`]);
    const h = s.store.db.prepare("SELECT summary, data FROM history WHERE kind = 'project_iphone_installed'").get() as {
      summary: string;
      data: string;
    };
    expect(h.summary).toContain("「3D ゲーム」を iPhone（iPhone 17）に入れて起動した");
    expect(`${h.summary}${h.data}`).not.toMatch(/FAKETEAM|FAKE-UDID|FAKE-ID/);
    await cleaned(before);
  });

  it("添えた Xcode のプロジェクトを、写してビルドしてから署名して入れ、ビルドしたアプリの大きさを残す", async () => {
    const s = setup();
    const { folder } = fakeProject(s.root);
    const before = left();
    const r = await callToolAsync(s.engine.ctx, s.manager, "set_launch", {
      items: [{ title: "3D ゲーム", folder, device: "iphone", kind: "ios" }],
    });
    expect(r.isError).toBeFalsy();
    await installIphone(s.engine.ctx, s.id, 0);
    expect(await s.until(["done", "failed"])).toMatchObject({ state: "done", error: null });
    const bundle = iphoneBundleId(s.id);
    expect(s.tool.calls).toEqual([
      "build Game.xcodeproj",
      `sign Game.app ${bundle}`,
      "install Game.app",
      `launch ${bundle}`,
    ]);
    const h = s.store.db.prepare("SELECT data FROM history WHERE kind = 'project_iphone_installed'").get() as {
      data: string;
    };
    // 大きさは、添えたプロジェクトではなく、組み立てたアプリのもの
    expect(JSON.parse(h.data).bytes).toBeGreaterThan(56);
    await cleaned(before);
  });

  it("ビルドできなければ、理由を示して入れない", async () => {
    const s = setup(fakeIphoneTool({ fail: "build" }));
    const { folder } = fakeProject(s.root);
    await callToolAsync(s.engine.ctx, s.manager, "set_launch", {
      items: [{ title: "3D ゲーム", folder, device: "iphone", kind: "ios" }],
    });
    await installIphone(s.engine.ctx, s.id, 0);
    expect(await s.until(["done", "failed"])).toMatchObject({
      state: "failed",
      error: expect.stringContaining("Xcode でビルドできませんでした"),
    });
    expect(s.tool.calls).toEqual(["build Game.xcodeproj"]);
  });

  it("入れられないときは理由を示し、同時には1つだけ入れる", async () => {
    const s = setup(fakeIphoneTool({ fail: "install" }));
    const { folder } = fakeApp(s.root);
    await callToolAsync(s.engine.ctx, s.manager, "set_launch", {
      items: [{ title: "3D ゲーム", folder, device: "iphone", kind: "ios" }],
    });
    await installIphone(s.engine.ctx, s.id, 0);
    await expect(installIphone(s.engine.ctx, s.id, 0)).rejects.toThrow(/インストールしています/);
    const j = await s.until(["done", "failed"]);
    expect(j).toMatchObject({ state: "failed", error: "iPhone のロックを外して、もう一度押してください" });
    expect(
      s.store.db.prepare("SELECT count(*) AS n FROM history WHERE kind = 'project_iphone_installed'").get(),
    ).toEqual({
      n: 0,
    });
  });

  it("準備が足りなければ入れ始めない。添えたあとで .app が消えていれば断る", async () => {
    const tool = fakeIphoneTool({ facts: { certs: [] } });
    const s = setup(tool);
    const { folder, app } = fakeApp(s.root);
    await callToolAsync(s.engine.ctx, s.manager, "set_launch", {
      items: [{ title: "3D ゲーム", folder, device: "iphone", kind: "ios" }],
    });
    await installIphone(s.engine.ctx, s.id, 0);
    expect(await s.until(["failed"])).toMatchObject({ error: expect.stringContaining("Manage Certificates") });
    expect(tool.calls).toEqual([]);
    writeFileSync(join(app, "Game"), "壊れた");
    await expect(installIphone(s.engine.ctx, s.id, 0)).rejects.toThrow(/「3D ゲーム」：実行ファイル/);
  });

  it("set_launch は .app を確認し、入れられないものは理由を返して記録しない", async () => {
    const s = setup();
    const sim = fakeApp(s.root, "Sim.app", { exe: machO({ platform: 7 }) });
    const r = await callToolAsync(s.engine.ctx, s.manager, "set_launch", {
      items: [{ title: "3D ゲーム", folder: sim.folder, device: "iphone", kind: "ios" }],
    });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("シミュレーター向け");
    expect(iphoneInfo(s.engine.ctx, s.id).apps).toEqual([]);
  });
});

describe.runIf(process.platform === "darwin")("署名のときに足す、アプリを開くリンクの名前（Q122 (13) の (g)）", () => {
  it("アプリの ID と同じ名前を足し、アプリが自分で決めたものは残す", async () => {
    // 署名そのものは試さない（この Mac の証明書を使わない）
    const tool = new MacIphone({
      runner: (c, a, o) => (c.endsWith("plutil") ? osRun(c, a, o) : Promise.resolve({ ok: true, out: "", err: "" })),
    });
    const own = [{ CFBundleURLSchemes: ["mygame"] }];
    for (const [extra, format, rest] of [
      [{}, "xml1", []],
      [{ CFBundleURLTypes: own }, "binary1", own],
      [{ CFBundleURLTypes: [] }, "xml1", []],
    ] as const) {
      const dir = mkdtempSync(join(tmpdir(), "aidc-sign-"));
      const app = join(dir, "Game.app");
      mkdirSync(app);
      const info = join(app, "Info.plist");
      writeFileSync(info, plistXml({ CFBundleIdentifier: "com.example.game", ...structuredClone(extra) } as never));
      execFileSync("/usr/bin/plutil", ["-convert", format, info]);
      const path = join(dir, "p.mobileprovision");
      writeFileSync(path, "x");
      const use = {
        team: "T",
        cert: "C",
        device: {},
        profile: { path, entitlements: {} },
      } as unknown as Required<IphoneUse>;
      await tool.sign(app, "aidc.app.p1", use, AbortSignal.timeout(20_000));
      const now = JSON.parse(
        execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", info], { encoding: "utf8" }),
      );
      expect(now.CFBundleIdentifier).toBe("aidc.app.p1");
      expect(now.CFBundleURLTypes).toEqual([
        { CFBundleURLName: "aidc.app.p1", CFBundleURLSchemes: ["aidc.app.p1"] },
        ...rest,
      ]);
    }
  });
});

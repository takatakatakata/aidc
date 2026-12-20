import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "@aidc/store";
import { afterEach, describe, expect, it } from "vitest";
import { createProject, Engine, queries, requestProject } from "../src/index.ts";
import {
  checkIosApp,
  deviceErrorText,
  fakeIphoneTool,
  type IphoneFacts,
  installIphone,
  iphoneBundleId,
  iphoneInfo,
  machOProblem,
  maskSigning,
  planIphone,
  readDevices,
  readProfile,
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
    expect(missing({ devices: [{ ...d, connected: false }] })[0]).toContain("つないでください");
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
    ]);
    expect(JSON.stringify(readDevices(json))).not.toContain("名前の入った端末");
    expect(readDevices("壊れた")).toEqual([]);
  });

  it("失敗の出力を直せる言葉にし、証明書の名前・メールアドレス・伏せる値を出さない", () => {
    expect(deviceErrorText("ERROR: The device is locked.")).toContain("ロックを外して");
    expect(deviceErrorText("Developer Mode is disabled")).toContain("デベロッパモード");
    expect(deviceErrorText("The device is unavailable")).toContain("つながりませんでした");
    expect(deviceErrorText("A valid provisioning profile for this executable was not found")).toContain("署名が");
    expect(deviceErrorText("何か")).toBe("iPhone に入れられませんでした");
    const masked = maskSigning(
      'Signing Identity: "Apple Development: 山田 太郎 (ABCDE12345)"\nyamada@example.com TEAM000001 端末の名前',
      [TEAM, "端末の名前"],
    );
    expect(masked).not.toMatch(/山田|example\.com|TEAM000001|端末の名前/);
    expect(masked).toContain("Apple Development: ＊＊＊");
  });
});

describe("iPhone に入れる：社員が組み立てた .app の確かめ", () => {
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

  it("中身を確かめて大きさを返す。拡張・外を指すリンク・シミュレーター向け・場所の誤りは断る", async () => {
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

  it("部長は種類 ios で .app を添え、動かしてみるには出さない", () => {
    expect(normalizeLaunch({ title: "ゲーム", folder: "build/Game.app", kind: "ios" })).toEqual({
      title: "ゲーム",
      folder: "build/Game.app",
      command: "",
      output: ".",
      device: "iphone",
      from: "manager",
      kind: "ios",
    });
    expect(() => normalizeLaunch({ title: "ゲーム", folder: "build", kind: "ios" })).toThrow(/\.app の場所/);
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
    expect(left()).toEqual(before);
  });

  it("入れられないときは理由を示し、同時には1つだけ入れる", async () => {
    const s = setup(fakeIphoneTool({ fail: "install" }));
    const { folder } = fakeApp(s.root);
    await callToolAsync(s.engine.ctx, s.manager, "set_launch", {
      items: [{ title: "3D ゲーム", folder, device: "iphone", kind: "ios" }],
    });
    await installIphone(s.engine.ctx, s.id, 0);
    await expect(installIphone(s.engine.ctx, s.id, 0)).rejects.toThrow(/入れています/);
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

  it("set_launch は .app を確かめ、入れられないものは理由を返して記録しない", async () => {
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

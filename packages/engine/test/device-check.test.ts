import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "@aidc/store";
import { afterEach, describe, expect, it } from "vitest";
import {
  deviceCheckAllowed,
  launchProblem,
  normalizeDeviceInput,
  notableLines,
  pickDevice,
  placePulled,
  pulledUnder,
  setProjectDevices,
} from "../src/device-check.ts";
import { createProject, Engine, queries, requestProject, updateSettings } from "../src/index.ts";
import {
  deviceKey,
  fakeIphoneTool,
  type IphoneDevice,
  installIphone,
  iphoneBundleId,
  iphoneInfo,
  planIphone,
  readLaunch,
} from "../src/iphone.ts";
import { workspaceDir } from "../src/ops.ts";
import { deviceBlock } from "../src/prompts.ts";
import { type Caller, callToolAsync, toolsOf } from "../src/tools.ts";
import { TurnConnector } from "./turns.ts";

// 部署が実機で確かめる（要件 Q128）：CEO がプロジェクトで許した端末で、プロジェクトのアプリを起動し、記録を持ち帰る

const temp = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `aidc-${name}-`)));

const dev = (o: Partial<IphoneDevice> = {}): IphoneDevice => ({
  identifier: "ID-1",
  udid: "UDID-1",
  model: "iPhone 17",
  os: "26.3",
  paired: true,
  developerMode: true,
  connected: true,
  ...o,
});

describe("実機で確認する：入力と端末の選び方", () => {
  it("入力を確認し、既定を入れる", () => {
    expect(normalizeDeviceInput({ args: ["-aidcBench", "All"], pull: ["./Documents/AidcLogs/"] })).toEqual({
      launch: true,
      args: ["-aidcBench", "All"],
      seconds: 120,
      pull: ["Documents/AidcLogs"],
    });
    expect(normalizeDeviceInput({ install: true, launch: false }).install).toBe(true);
    expect(normalizeDeviceInput({ launch: false, pull: ["Library/x.txt"], device: " iPad " })).toMatchObject({
      launch: false,
      device: "iPad",
    });
    const bad = (i: Record<string, unknown>, m: RegExp) => expect(() => normalizeDeviceInput(i)).toThrow(m);
    bad({ pull: ["/etc/hosts"] }, /pull/);
    bad({ pull: ["Documents/../../x"] }, /pull/);
    bad({ pull: ["Caches/x"] }, /pull/);
    bad({ pull: Array.from({ length: 9 }, (_, i) => `Documents/${i}`) }, /8か所/);
    bad({ seconds: 4 }, /seconds/);
    bad({ seconds: 901 }, /seconds/);
    bad({ args: ["x".repeat(201)] }, /args/);
    bad({ args: Array.from({ length: 21 }, () => "a") }, /args/);
    bad({ install: "../other/Game.xcodeproj" }, /install/);
    bad({ launch: false }, /どれか/);
  });

  it("許された端末から、機種の名前で1台を選ぶ。選べなければ使える端末を示す", () => {
    const phone = dev();
    const pad = dev({ identifier: "ID-2", udid: "UDID-2", model: "iPad mini (A17 Pro)", os: "26.2" });
    const both = [deviceKey(phone.udid), deviceKey(pad.udid)];
    expect(pickDevice([phone, pad], both, "ipad")).toBe(pad);
    expect(pickDevice([phone, pad], both, "iPhone 17")).toBe(phone);
    expect(pickDevice([phone, pad], [deviceKey(pad.udid)])).toBe(pad);
    expect(() => pickDevice([phone, pad], both)).toThrow(/2台あります.*iPhone 17（iOS 26\.3）.*iPad mini/);
    expect(() => pickDevice([phone, pad], [deviceKey(phone.udid)], "iPad")).toThrow(/使える端末：iPhone 17/);
    expect(() => pickDevice([phone], [deviceKey(pad.udid)])).toThrow(/つながっていません/);
    // つながっていない端末は、ほかに候補がなければ選び、あとで「つないでください」と返す
    const away = dev({ connected: false });
    expect(pickDevice([away], [deviceKey(away.udid)])).toBe(away);
  });

  it("端末の印は UDID から作り、UDID を含まない。入れる先を印で選べる", () => {
    const k = deviceKey("00008140-0001");
    expect(k).toMatch(/^[0-9a-f]{12}$/);
    expect(k).not.toContain("00008140");
    const far = Date.now() + 365 * 24 * 60 * 60_000;
    const phone = dev();
    const pad = dev({ identifier: "ID-2", udid: "UDID-2", model: "iPad mini (A17 Pro)" });
    const facts = {
      xcode: true,
      team: { id: "TEAM000001", free: false },
      certs: [{ sha1: "A".repeat(40), expires: far, team: "TEAM000001" }],
      profiles: [
        {
          path: "/p",
          team: "TEAM000001",
          appId: "TEAM000001.*",
          expires: far,
          devices: ["UDID-1"],
          certs: ["A".repeat(40)],
          development: true,
          entitlements: {},
        },
      ],
      devices: [phone, pad],
    };
    expect(planIphone(facts).use?.device).toBe(phone);
    const p = planIphone(facts, Date.now(), deviceKey("UDID-2"));
    expect(p.use?.device).toBe(pad);
    expect(p.use?.profile).toBeUndefined();
    expect(p.view.willPrepare).toBe(true);
    expect(p.view.devices.map((d) => [d.model, d.inProfile, d.ready])).toEqual([
      ["iPhone 17", true, true],
      ["iPad mini (A17 Pro)", false, true],
    ]);
    expect(JSON.stringify(p.view)).not.toMatch(/UDID|ID-1|ID-2|TEAM/);
    expect(planIphone(facts, Date.now(), "000000000000").view.missing).toEqual([
      expect.stringContaining("選んだ端末が見つかりません"),
    ]);
  });

  it("起動の結果を JSON から読み、出力から要る行を選ぶ。ロックなら自動ロックの案内を返す", () => {
    expect(readLaunch('{"info":{"outcome":"success"},"result":{}}', { code: 0, stopped: false })).toBe(true);
    expect(readLaunch('{"error":{"code":1}}', { code: 1, stopped: false })).toBe(false);
    expect(readLaunch("", { code: null, stopped: true })).toBe(true);
    expect(readLaunch("", { code: 1, stopped: false })).toBe(false);
    expect(notableLines("x\nAIDC BENCH 1 58fps\nAIDC BENCH 1 58fps\nNullReferenceException: y\nok")).toEqual([
      "AIDC BENCH 1 58fps",
      "NullReferenceException: y",
    ]);
    expect(launchProblem("ERROR: The device is locked.")).toMatch(/自動ロック を「なし」/);
    expect(launchProblem("application is not installed")).toMatch(/install で入れて/);
  });

  it("持ち帰ったものは、リンクとふつうでないファイルを除いて置き、文字のファイルは伏せる", () => {
    const from = temp("pull-from");
    const out = temp("pull-out");
    mkdirSync(join(from, "sub"));
    writeFileSync(join(from, "boot_log.txt"), "端末：CEO の iPhone\n");
    writeFileSync(join(from, "sub", "shot.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0]));
    symlinkSync("/etc/hosts", join(from, "link.txt"));
    const r = placePulled(from, out, "Documents/AidcLogs", (t) => t.replace("CEO の iPhone", "＊＊＊"), {
      files: 0,
      bytes: 0,
    });
    expect(r.files.map((f) => f.path)).toEqual(["Documents/AidcLogs/boot_log.txt", "Documents/AidcLogs/sub/shot.png"]);
    expect(r.skipped).toEqual([expect.stringContaining("Documents/AidcLogs/link.txt")]);
    expect(readFileSync(join(out, "Documents/AidcLogs/boot_log.txt"), "utf8")).toBe("端末：＊＊＊\n");
    // 数の上限を超えたものは置かない
    const full = placePulled(from, temp("pull-out2"), "Documents/AidcLogs", (t) => t, { files: 499, bytes: 0 });
    expect(full.files).toHaveLength(1);
    expect(full.skipped.some((s) => s.includes("500ファイル"))).toBe(true);
  });

  it("指示文は道具を渡すときだけ足し、メンバーには install、部長には直しを返すことを伝える", () => {
    expect(deviceBlock(false, true)).toEqual([]);
    const m = deviceBlock(true, true).join("\n");
    expect(m).toContain("check_on_device");
    expect(m).toContain("install");
    expect(m).toContain("自動ロック");
    expect(deviceBlock(true, false).join("\n")).toContain("メンバーに任せます");
  });
});

describe("実機で確認する：プロジェクトから", () => {
  const engines: Engine[] = [];
  afterEach(async () => {
    for (const e of engines.splice(0)) await e.stop();
  });

  function setup(tool = fakeIphoneTool({ ipad: true })) {
    const store = openStore(":memory:");
    const engine = new Engine({
      seed: "sample",
      store,
      agent: new TurnConnector({}),
      dataDir: temp("device-data"),
      replayScenario: "t",
      manual: true,
      iphone: tool,
    });
    engines.push(engine);
    const dept = queries.org(store.db).departments[0];
    const id = createProject(engine.ctx, { title: "ゲーム", body: "作る", goal: "遊べる", completionApproval: false });
    requestProject(engine.ctx, id, dept?.id, 1);
    const runId = queries.project(store.db, id)?.run?.id ?? "";
    const member: Caller = {
      agentRunId: "a",
      employeeId: dept?.managerId ?? "",
      runId,
      role: "member",
      device: true,
    };
    const external = (v: string) =>
      updateSettings(engine.ctx, {
        values: { "access.external": v },
        version:
          (store.db.prepare("SELECT max(version) AS v FROM settings_history").get() as { v: number | null }).v ?? 0,
      });
    return { store, engine, id, runId, member, root: workspaceDir(engine.ctx, runId), tool, external };
  }
  const PAD = deviceKey("FAKE-UDID-2");
  const PHONE = deviceKey("FAKE-UDID");

  it("CEO が端末を選んだプロジェクトで、外部送信の制限が「権限に従う」のときだけ渡す", () => {
    const s = setup();
    expect(deviceCheckAllowed(s.engine.ctx, s.runId)).toBe(false);
    expect(setProjectDevices(s.engine.ctx, s.id, [PAD])).toEqual({ added: true });
    expect(queries.project(s.store.db, s.id)?.devices).toEqual([PAD]);
    expect(deviceCheckAllowed(s.engine.ctx, s.runId)).toBe(true);
    s.external("read");
    expect(deviceCheckAllowed(s.engine.ctx, s.runId)).toBe(false);
    s.external("all");
    expect(setProjectDevices(s.engine.ctx, s.id, [])).toEqual({ added: false });
    expect(deviceCheckAllowed(s.engine.ctx, s.runId)).toBe(false);
    expect(() => setProjectDevices(s.engine.ctx, s.id, ["UDID-raw"])).toThrow(/端末を選んで/);
    expect(toolsOf(s.member).some((t) => t.name === "check_on_device")).toBe(true);
    expect(toolsOf({ ...s.member, device: false }).some((t) => t.name === "check_on_device")).toBe(false);
    const h = s.store.db.prepare("SELECT summary FROM history WHERE kind = 'project_devices'").all();
    expect(h.map((x) => (x as { summary: string }).summary)).toEqual([
      "「ゲーム」で、部署が実機で確認するときに使ってよい端末を1台にした",
      "「ゲーム」で、部署が実機を使わないようにした",
    ]);
  });

  it("許した iPad で、プロジェクトのアプリを引数付きで起動し、記録を持ち帰る。端末の名前と識別子は伏せる", async () => {
    const tool = fakeIphoneTool({
      ipad: true,
      container: {
        "Documents/AidcLogs/boot_log.txt": "AIDC BOOT ok on CEO の iPhone FAKE-UDID-2\n",
        "Documents/AidcLogs/bench_results.txt": "1 Town 58.2fps\n",
      },
    });
    const s = setup(tool);
    setProjectDevices(s.engine.ctx, s.id, [PAD, PHONE]);
    const r = await callToolAsync(s.engine.ctx, s.member, "check_on_device", {
      device: "iPad",
      args: ["-aidcBench", "All"],
      seconds: 420,
      pull: ["Documents/AidcLogs"],
    });
    expect(r.isError).toBeFalsy();
    const bundle = iphoneBundleId(s.id);
    expect(tool.calls).toEqual([`run ${bundle} iPad mini (A17 Pro) -aidcBench All`, "pull Documents/AidcLogs"]);
    expect(r.text).toContain("実機（iPad mini (A17 Pro)・iOS 26.2）で確認しました。");
    expect(r.text).toContain("アプリが自分で終わりました（3秒）");
    expect(r.text).toContain("AIDC BOOT ok");
    expect(r.text).toContain("NullReferenceException: x");
    expect(r.text).not.toMatch(/FAKE-UDID|FAKE-ID/);
    const files = pulledUnder(s.root);
    expect(files).toHaveLength(3);
    expect(files.some((f) => f.endsWith("/console.txt"))).toBe(true);
    const boot = files.find((f) => f.endsWith("Documents/AidcLogs/boot_log.txt")) ?? "";
    expect(boot).toMatch(/^\.aidc-cache\/device\/\d{8}T\d{6}-iPad-mini-A17-Pro\//);
    const text = readFileSync(join(s.root, boot), "utf8");
    expect(text).toContain("AIDC BOOT ok");
    expect(text).not.toMatch(/CEO の iPhone|FAKE-UDID/);
    const console = readFileSync(join(s.root, files.find((f) => f.endsWith("console.txt")) ?? ""), "utf8");
    expect(console).not.toMatch(/FAKE-UDID|FAKE-ID/);
    const h = s.store.db.prepare("SELECT summary, data FROM history WHERE kind = 'tool:check_on_device'").get() as {
      summary: string;
      data: string;
    };
    expect(h.summary).toBe("実機（iPad mini (A17 Pro)）で確認した：起動して3秒で終わった・2ファイルを持ち帰った");
    expect(`${h.summary}${h.data}`).not.toMatch(/FAKE-UDID|FAKE-ID|FAKETEAM/);
    // 使い終わったら、CEO の「iPhone にインストール」を止めない
    expect(s.engine.ctx.iphone?.check).toBeUndefined();
  });

  it("install で入れられるのは、部長が set_launch で添えた iPhone アプリだけ。ビルドして署名し、選んだ端末に入れて起動する", async () => {
    const s = setup();
    setProjectDevices(s.engine.ctx, s.id, [PAD]);
    for (const name of ["Game", "Other"]) {
      mkdirSync(join(s.root, "ios", `${name}.xcodeproj`), { recursive: true });
      writeFileSync(join(s.root, "ios", `${name}.xcodeproj`, "project.pbxproj"), "// !$*UTF8*$!\n{}\n");
    }
    const call = (i: Record<string, unknown>) => callToolAsync(s.engine.ctx, s.member, "check_on_device", i);
    expect((await call({ install: true })).text).toMatch(/set_launch（kind ios）で iPhone アプリを添えていない/);
    const added = await callToolAsync(s.engine.ctx, { ...s.member, role: "manager" }, "set_launch", {
      items: [{ title: "3D ゲーム", folder: "ios/Game.xcodeproj", device: "iphone", kind: "ios" }],
    });
    expect(added.isError).toBeFalsy();
    const other = await call({ install: "ios/Other.xcodeproj" });
    expect(other).toMatchObject({ isError: true });
    expect(other.text).toContain("部長が set_launch で添えた iPhone アプリの場所を書いてください：ios/Game.xcodeproj");
    expect(s.tool.calls).toEqual([]);
    const r = await call({ install: true });
    expect(r.isError).toBeFalsy();
    const bundle = iphoneBundleId(s.id);
    expect(s.tool.calls).toEqual([
      "build Game.xcodeproj",
      `sign Game.app ${bundle}`,
      "install Game.app iPad mini (A17 Pro)",
      `run ${bundle} iPad mini (A17 Pro)`,
    ]);
    expect(r.text).toContain("入れました：ios/Game.xcodeproj");
  });

  it("許していない端末、許していないプロジェクト、渡していない作業では使えない", async () => {
    const s = setup();
    const call = (i: Record<string, unknown>, c = s.member) => callToolAsync(s.engine.ctx, c, "check_on_device", i);
    expect((await call({}, { ...s.member, device: false })).text).toBe("この作業では実機を使えません");
    expect((await call({})).text).toMatch(/許していません/);
    setProjectDevices(s.engine.ctx, s.id, [PHONE]);
    const r = await call({ device: "iPad" });
    expect(r).toMatchObject({ isError: true });
    expect(r.text).toMatch(/device「iPad」に合う端末がありません。使える端末：iPhone 17/);
    s.external("none");
    expect((await call({})).text).toMatch(/外部送信の制限/);
    expect(s.tool.calls).toEqual([]);
  });

  it("ロックで起動できなければ、部長に伝えるよう返し、持ち帰りは続ける", async () => {
    const tool = fakeIphoneTool({
      run: { launched: false, exited: false, output: "", log: "ERROR: The device is locked" },
      container: { "Documents/AidcLogs/boot_log_prev.txt": "前の起動\n" },
    });
    const s = setup(tool);
    setProjectDevices(s.engine.ctx, s.id, [PHONE]);
    const r = await callToolAsync(s.engine.ctx, s.member, "check_on_device", {
      pull: ["Documents/AidcLogs", "Documents/none"],
    });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/ロックされていて起動できませんでした.*部長に伝えて.*自動ロック を「なし」/);
    expect(r.text).toContain("boot_log_prev.txt");
    expect(r.text).toContain("持ち帰れませんでした（ない場所か、端末とつながっていません）：Documents/none");
  });

  it("実機は CEO の「iPhone にインストール」と同時に使わない。部署が使っている間は入れられない", async () => {
    const s = setup();
    setProjectDevices(s.engine.ctx, s.id, [PHONE]);
    const iphone = s.engine.ctx.iphone;
    if (!iphone) throw new Error("iPhone の道具がありません");
    const release = await iphone.acquire({ projectId: s.id, title: "ゲーム" }, 1000);
    expect(iphoneInfo(s.engine.ctx, s.id).blocked).toBe("部署が実機で確認しています（「ゲーム」）。終わると使えます");
    // 次の確かめは、前の作業が終わるのを待つ（上限を過ぎたら断る）
    await expect(iphone.acquire({ projectId: s.id, title: "ゲーム" }, 10)).rejects.toThrow(
      /待っても終わりませんでした/,
    );
    mkdirSync(join(s.root, "build"), { recursive: true });
    await expect(installIphone(s.engine.ctx, s.id, 0)).rejects.toThrow(/入れられるアプリが見つかりません/);
    expect(() =>
      iphone.start({ projectId: s.id, title: "x", source: { kind: "app", path: "/x.app" }, bundleId: "b" }, () => {}),
    ).toThrow(/部署が実機で確認しています/);
    release();
    expect(iphoneInfo(s.engine.ctx, s.id).blocked).toBeNull();
    const next = await iphone.acquire({ projectId: s.id, title: "ゲーム" }, 10);
    next();
  });
});

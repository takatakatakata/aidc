import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentRunRequest } from "@aidc/agent";
import { openStore } from "@aidc/store";
import { afterEach, describe, expect, it } from "vitest";
import { GODOT_SHOT, normalizeCaptureInput } from "../src/app-capture.ts";
import { createProject, decide, Engine, queries, requestProject } from "../src/index.ts";
import { SHOT_KEEP, unityBlock } from "../src/prompts.ts";
import { CAPTURE_TOOL, type Caller, callToolAsync, toolsOf, UNITY_TOOL } from "../src/tools.ts";
import {
  fakeUnity,
  planUnity,
  readUnity,
  type UnityFacts,
  unityFor,
  unitySetupView,
  unityVersion,
} from "../src/unity.ts";
import { runSealed, type SealInput, sealProfile } from "../src/unity-fence.ts";
import { TOOL_FILES, TOOL_METAS } from "../src/unity-files.ts";
import {
  keepSettings,
  normalizeUnityInput,
  notableLines,
  steadyFolders,
  UnityHost,
  type UnityOptions,
  unityHint,
  unityResultText,
} from "../src/unity-run.ts";
import { UNITY_SKILL } from "../src/unity-skill.ts";
import { type Turn, TurnConnector } from "./turns.ts";

// Unity（要件 Q122 (11)・(12)）：CEO が入れた Unity を確かめ、使える状態なら、AIDC のサンドボックスで囲んで動かす道具と
// スキル「unity」を、条件に合う社員に必ず渡す。本物の Unity は動かさない（段階の終わりの確認は spikes/m20/b1-run.mjs）

const temp = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `aidc-${name}-`)));
const touch = (...p: string[]) => {
  mkdirSync(join(...p.slice(0, -1)), { recursive: true });
  writeFileSync(join(...p), "");
};

function fakeMac(versions: Record<string, string[]>, o: { hub?: boolean; license?: boolean } = {}) {
  const apps = temp("unity-apps");
  const home = temp("unity-home");
  for (const [v, parts] of Object.entries(versions)) {
    const dir = join(apps, "Unity/Hub/Editor", v);
    touch(dir, "Unity.app/Contents/MacOS", "Unity");
    for (const p of parts) mkdirSync(join(dir, "PlaybackEngines", p), { recursive: true });
  }
  if (o.hub !== false) mkdirSync(join(apps, "Unity Hub.app"));
  if (o.license !== false) touch(home, "Library/Unity/licenses", "x.xml");
  return { apps, home };
}
const BOTH = ["iOSSupport", "MacStandaloneSupport"];

describe("Unity の確かめ", () => {
  it("Unity Hub で入れた版・部品・ライセンスの有無を読む。新しい順に並べる", () => {
    const m = fakeMac({
      "6000.0.9f1": BOTH,
      "6000.7.1f1": BOTH,
      "6000.8.0b2": ["iOSSupport"],
      "2022.3.5f1": [],
      x: BOTH,
    });
    const f = readUnity(m);
    expect(f.hub).toBe(true);
    expect(f.license).toBe(true);
    expect(f.editors.map((e) => e.version)).toEqual(["6000.8.0b2", "6000.7.1f1", "6000.0.9f1", "2022.3.5f1"]);
    expect(f.editors[1]).toMatchObject({ ios: true, mac: true });
    expect(readUnity({ apps: temp("none"), home: temp("none") })).toEqual({ hub: false, editors: [], license: false });
    expect(unityVersion("6000.7.1f1")).toEqual([6000, 7, 1, 2, 1]);
    expect(unityVersion("Unity")).toBeUndefined();
  });

  it("使うのは、部品のそろった、いちばん新しい Unity 6 の正式版。足りないものは入れ方を示す", () => {
    const e = (version: string, ios = true, mac = true) => ({ version, dir: `/u/${version}`, ios, mac });
    const plan = (f: Partial<UnityFacts>) => planUnity({ hub: true, license: true, editors: [], ...f });
    const ok = plan({ editors: [e("6000.8.0b2"), e("6000.7.2f1", false), e("6000.7.1f1"), e("6000.0.9f1")] });
    expect(ok.use?.version).toBe("6000.7.1f1");
    expect(ok.use?.bin).toBe("/u/6000.7.1f1/Unity.app/Contents/MacOS/Unity");
    expect(ok.view).toMatchObject({ usable: true, missing: [], skill: UNITY_SKILL });
    expect(ok.view.others).toEqual(["6000.8.0b2", "6000.7.2f1", "6000.0.9f1"]);
    expect(plan({ hub: false, license: false }).view.missing).toHaveLength(1);
    expect(plan({ hub: false }).view.missing[0]).toContain("Unity Hub が見つかりません");
    expect(plan({ editors: [e("2022.3.5f1"), e("6000.8.0b2")] }).view.missing[0]).toContain(
      "Unity 6 の正式版が見つかりません",
    );
    const parts = plan({ editors: [e("6000.7.1f1", false, false)] });
    expect(parts.use).toBeUndefined();
    expect(parts.view.missing[0]).toMatch(/iOS Build Support・Mac Build Support.*Add modules/);
    expect(plan({ license: false, editors: [e("6000.7.1f1")] }).view.missing[0]).toContain(
      "ライセンスが見つかりません",
    );
  });
});

const BASE: SealInput = {
  kind: "editor",
  write: ["/w/My Game"],
  denyRead: ["/h/.ssh"],
  allowRead: ["/w"],
  macTmp: "/private/var/folders/x/T",
  ownTmp: "/private/var/folders/x/T/aidc-own",
  user: "taro.y",
  license: "",
};

describe("Unity を囲うサンドボックス", () => {
  it("つなげるのは、Unity の部品の名前のソケットと、この Mac の中だけ。C# の常駐のコンパイラと Hub 本体には届かせない", () => {
    const p = sealProfile(BASE);
    expect(p).toContain("(deny network*)");
    expect(p).toContain('(remote ip "localhost:*")');
    const allowed = [...p.matchAll(/path-regex #"([^"]+)"/g)].map((m) => new RegExp(m[1] ?? ""));
    const can = (s: string) => allowed.some((r) => r.test(s));
    expect(can("/private/tmp/Unity-Upm-123.sock")).toBe(true);
    expect(can("/private/tmp/Unity-LicenseClient-taro.y.sock")).toBe(true);
    expect(can("/private/tmp/Unity-LicenseClient-taroxy.sock")).toBe(false);
    expect(can("/private/tmp/Unity-LicenseClient-taro.y-1.19.0.sock")).toBe(false);
    expect(can("/private/tmp/Unity-hubIPCService.sock")).toBe(false);
    expect(can("/private/tmp/XpHXh2s9JuP7XCLj_jEppLPz4C_ymPUn3MkKZm1MllI")).toBe(false);
    expect(can("/private/tmp/com.apple.launchd.abc/Listeners")).toBe(false);
    // Unity Hub が閉じているときは、AIDC が動かした部品（版の付いた名前）にだけつなぐ
    const own = sealProfile({ ...BASE, license: "1.19.0" });
    expect(own).toContain("Unity-LicenseClient-taro\\.y-1\\.19\\.0(-notifications)?\\.sock");
    // 書き出したゲームは、どこにもつなげない
    const player = sealProfile({ ...BASE, kind: "player" });
    expect(player).not.toContain("allow network");
    expect(player).toContain("com.apple.windowserver.active");
    // GPU を使うとき（ライトマップなど）だけ、画面の部品に触れさせる
    expect(p).not.toContain("com.apple.windowserver.active");
    expect(sealProfile({ ...BASE, graphics: true })).toContain("com.apple.windowserver.active");
  });

  it.skipIf(process.platform !== "darwin")(
    "実際に：書き込み先の外・git の設定・止めた場所に書けず、読ませない場所を読めず、ほかの道具を動かせず、残ったプロセスも止める",
    async () => {
      const root = temp("seal");
      const work = join(root, "作業 @1");
      const secret = join(root, "secret");
      mkdirSync(join(work, "sub/.git"), { recursive: true });
      mkdirSync(join(work, "area"));
      mkdirSync(join(secret, "mine"), { recursive: true });
      writeFileSync(join(secret, "key"), "k");
      writeFileSync(join(secret, "mine/a"), "a");
      const macTmp = join(root, "T");
      mkdirSync(join(macTmp, "aidc-own"), { recursive: true });
      const profile = sealProfile({
        ...BASE,
        write: [work],
        denyWrite: [join(work, "area")],
        denyRead: [secret],
        allowRead: [join(secret, "mine")],
        denyExec: ["/usr/bin/true"],
        macTmp,
        ownTmp: join(macTmp, "aidc-own"),
      });
      const script = `t() { n="$1"; shift; if "$@" >/dev/null 2>&1; then echo "$n=yes"; else echo "$n=no"; fi; }
t work touch ok; t tmp touch ../T/x; t own touch ../T/aidc-own/x; t out touch ../x; t area touch area/x
t git touch sub/.git/config; t gitroot mkdir .git; t aidc mkdir .aidc; t key cat ../secret/key; t mine cat ../secret/mine/a
t exec /usr/bin/true; t open /usr/bin/open -h; t security /usr/bin/security list-keychains
(sleep 60 & echo "child=$!") ; echo AIDC_EXIT 7; sleep 30`;
      const r = await runSealed({
        profile,
        cmd: "/bin/bash",
        args: ["-c", script],
        cwd: work,
        timeoutMs: 20_000,
        exitLine: /^AIDC_EXIT (\d+)/,
      });
      const got = Object.fromEntries(r.lines.map((l) => l.split("=")).filter((x) => x.length === 2));
      expect(got).toMatchObject({
        work: "yes",
        tmp: "yes",
        own: "no",
        out: "no",
        area: "no",
        git: "no",
        gitroot: "no",
        aidc: "no",
        key: "no",
        mine: "yes",
        exec: "no",
        open: "no",
        security: "no",
      });
      // 終わりの知らせの行を見て止め、その番号で終わったとする
      expect(r.code).toBe(7);
      expect(r.seconds).toBeLessThan(15);
      expect(() => process.kill(Number(got.child), 0)).toThrow();
    },
    20_000,
  );
});

/** Unity のプロジェクトのある作業フォルダ */
function project(at = "") {
  const root = temp("unity-work");
  touch(root, at, "ProjectSettings", "ProjectVersion.txt");
  return root;
}
const USE = planUnity({
  hub: true,
  license: true,
  editors: [{ version: "6000.7.1f1", dir: "/none/6000.7.1f1", ios: true, mac: true }],
}).use;
if (!USE) throw new Error();

describe("Unity を動かす道具の入力", () => {
  it("作業フォルダの外・リンク・git の中を指すものと、書き方の違うメソッドを断る", () => {
    const root = project("game");
    expect(normalizeUnityInput(root, { action: "run", project: "./game/", method: "Build.Run" })).toEqual({
      action: "run",
      project: "game",
      method: "Build.Run",
      target: "mac",
      graphics: false,
    });
    const bad = (i: Record<string, unknown>, m: RegExp) => expect(() => normalizeUnityInput(root, i)).toThrow(m);
    bad({ action: "open" }, /action は/);
    bad({ action: "run", project: "../x" }, /作業フォルダの中/);
    bad({ action: "run", project: "/tmp" }, /作業フォルダの中/);
    bad({ action: "run", project: ".git/x" }, /使えません/);
    bad({ action: "run", project: 'a"b' }, /作業フォルダの中/);
    bad({ action: "run" }, /Unity のプロジェクトではありません/);
    bad({ action: "run", project: "game", method: "Run; x" }, /クラス\.メソッド/);
    bad({ action: "build", project: "game", target: "web" }, /mac か ios/);
    bad({ action: "create", project: "game" }, /もう Unity のプロジェクト/);
    symlinkSync(temp("outside"), join(root, "link"));
    bad({ action: "create", project: "link/new" }, /リンク/);
    bad({ action: "import", project: "game", package: "a.unitypackage" }, /\.unitypackage/);
    writeFileSync(join(root, "a.unitypackage"), "");
    expect(normalizeUnityInput(root, { action: "import", project: "game", package: "a.unitypackage" }).package).toBe(
      join(root, "a.unitypackage"),
    );
    expect(normalizeUnityInput(root, { action: "create", project: "new" }).project).toBe("new");
  });

  it("画面を写す道具は、.app か Godot のどちらか1つ。時刻と大きさと引数を確かめる", () => {
    const root = project();
    touch(root, "Build/mac/G.app/Contents", "Info.plist");
    touch(root, "gd", "project.godot");
    const o = normalizeCaptureInput(root, { app: "Build/mac/G.app", at: [5, 1], args: ["-scene", "Boss"] });
    expect(o).toMatchObject({ at: [1, 5], width: 1280, height: 720, args: ["-scene", "Boss"] });
    expect(normalizeCaptureInput(root, { godot: "gd" }).at).toEqual([3]);
    const bad = (i: Record<string, unknown>, m: RegExp) => expect(() => normalizeCaptureInput(root, i)).toThrow(m);
    bad({}, /どちらか1つ/);
    bad({ app: "Build/mac/G.app", godot: "gd" }, /どちらか1つ/);
    bad({ app: "gd" }, /\.app/);
    bad({ godot: "Build" }, /project\.godot/);
    bad({ godot: "gd", at: [0] }, /at は/);
    bad({ godot: "gd", at: [91] }, /at は/);
    bad({ godot: "gd", width: 9999 }, /width/);
    bad({ app: "Build/mac/G.app", args: ["-aidcShot"] }, /args/);
    bad({ app: "Build/mac/G.app", args: ["-aidcAt", "1"] }, /args/);
    bad({ godot: "gd", args: ["--aidc-dir=/tmp/x"] }, /args/);
    bad({ app: "Build/mac/G.app", args: ["-logFile"] }, /args/);
    // ゲームが自分で決めた -aidc の引数（スキル「unity」の例と、実機で使うもの）は通す（v0.126）
    const own = ["-aidcScene", "Boss", "-aidcBench", "All", "--aidcAuto", "idle", "-aidcShotgun"];
    expect(normalizeCaptureInput(root, { app: "Build/mac/G.app", args: own }).args).toEqual(own);
    expect(GODOT_SHOT).toContain("force_draw");
  });
});

describe("Unity を動かす", () => {
  const done = { code: 0, timedOut: false, aborted: false, seconds: 3, lines: [] as string[] };
  const scope = (root: string) => ({ root, denyWrite: [] as string[], denyRead: ["/h/.ssh"], allowRead: [root] });
  const opts = (o: Partial<UnityOptions> = {}): UnityOptions => ({
    action: "run",
    project: "",
    target: "mac",
    graphics: false,
    ...o,
  });
  const host = (seal: typeof runSealed, free = 100 * 1024 ** 3) => {
    const licensing = { started: 0, stopped: 0 };
    const h = new UnityHost({
      seal,
      free: () => free,
      licensing: {
        start: async () => {
          licensing.started++;
          return "1.19.0";
        },
        stop: () => {
          licensing.stopped++;
        },
      },
    });
    return { h, licensing };
  };

  it("AIDC の C# を置き、囲いの中で画面なしの Unity を動かし、記録からライセンスの行を除いて残す", async () => {
    const root = project();
    const calls: Parameters<typeof runSealed>[0][] = [];
    const { h, licensing } = host(async (o) => {
      calls.push(o);
      return {
        ...done,
        code: 1,
        lines: [
          "[Licensing::Module] Error: secret-ish",
          "Assets/A.cs(3,5): error CS0103: The name 'x' does not exist",
          "Assets/A.cs(3,5): error CS0103: The name 'x' does not exist",
          "AIDC hello",
          "ふつうの行",
        ],
      };
    });
    const o = opts({ method: "A.Run" });
    const r = await h.run(USE, { ...scope(root), denyWrite: [join(root, "Assets/Other"), join(root, "Library")] }, o);
    expect(calls[0]?.cmd).toBe(USE.bin);
    expect(calls[0]?.args).toEqual(
      expect.arrayContaining(["-batchmode", "-quit", "-nographics", "-executeMethod", "A.Run", "-logFile", "-"]),
    );
    // 控えは AIDC 専用の場所に置く（CEO の Unity と分ける）
    expect(calls[0]?.env?.BEE_CACHE_DIRECTORY).toMatch(/Library\/Caches\/AIDC\/unity\/bee$/);
    const profile = calls[0]?.profile ?? "";
    expect(profile).toContain(USE.licensing);
    expect(profile).toContain(`(deny file-write* (subpath "${join(root, "Assets/Other")}"))`);
    expect(profile).not.toContain(`"${join(root, "Library")}"`);
    expect(readFileSync(join(root, "Assets/AidcTools/Editor/AidcTools.cs"), "utf8")).toContain("class Tools");
    // 写しは、読み出しを待たず、PNG にするのも遊びと別のスレッド（写すたびに遊びが止まらない。M20 段階C）
    const shot = readFileSync(join(root, "Assets/AidcTools/AidcShot.cs"), "utf8");
    expect(shot).toContain("AsyncGPUReadback.Request");
    expect(shot).toContain("Task.Run");
    expect(shot).not.toContain("ReadPixels");
    // 番号は決めておき、写しで進むステップどうしで食い違わない
    expect(new Set(Object.values(TOOL_METAS).map((m) => /guid: (\w{32})\n/.exec(m)?.[1])).size).toBe(4);
    expect(r.notable).toEqual(["Assets/A.cs(3,5): error CS0103: The name 'x' does not exist", "AIDC hello"]);
    const log = readFileSync(join(root, r.log), "utf8");
    expect(log).toContain("ふつうの行");
    expect(log).not.toContain("secret-ish");
    expect(unityResultText(o, r)).toMatch(/^実行に失敗しました（終わりの番号 1、3秒）。\n\nAssets\/A\.cs/);
    expect(licensing).toEqual({ started: 1, stopped: 1 });
  });

  it("写しの C# は毎コマ描き、写す時刻には、そのコマの読み出しを頼むだけにする", () => {
    // 窓のない起動ではカメラはひとりでは描かない。写す時だけ描くと、初めて描く準備（シェーダーなど）が写す1コマにまとまり、
    // 遊びが止まって fps の記録が落ちる（要件 v0.120。試作 spikes/m20/shot-fps.mjs）
    const shot = TOOL_FILES["Assets/AidcTools/AidcShot.cs"] ?? "";
    const run = shot.slice(shot.indexOf("IEnumerator Run("), shot.indexOf("static byte[] Png("));
    expect(shot.match(/\.Render\(\)/g)).toHaveLength(1);
    expect(run).toMatch(/while \(n < times\.Length\)\s*\{\s*yield return end;/);
    const render = run.indexOf("cam.Render()");
    const due = run.indexOf("if (t0 < times[n]) continue;");
    expect(render).toBeGreaterThan(0);
    expect(due).toBeGreaterThan(render);
    expect(run.indexOf("AsyncGPUReadback.Request")).toBeGreaterThan(due);
  });

  it("新しいプロジェクトのもとを置き、設定の C# は終わったら消す。すでにある .gitignore は変えない", async () => {
    const root = temp("unity-new");
    mkdirSync(join(root, "g"));
    writeFileSync(join(root, "g/.gitignore"), "mine\n");
    let during = false;
    const { h } = host(async () => {
      during = existsSync(join(root, "g/Assets/AidcTools/Editor/AidcSetup.cs"));
      return done;
    });
    await h.run(USE, scope(root), opts({ action: "create", project: "g" }));
    expect(during).toBe(true);
    expect(existsSync(join(root, "g/Assets/AidcTools/Editor/AidcSetup.cs"))).toBe(false);
    expect(readFileSync(join(root, "g/ProjectSettings/ProjectVersion.txt"), "utf8")).toBe(
      "m_EditorVersion: 6000.7.1f1\n",
    );
    expect(readFileSync(join(root, "g/.gitignore"), "utf8")).toBe("mine\n");
  });

  it("フォルダの .meta の番号を場所から決め、別々に作った同じ親フォルダが統合でぶつからないようにする", async () => {
    const meta = (root: string, p: string) => readFileSync(join(root, `${p}.meta`), "utf8");
    const random = (n: string) => `fileFormatVersion: 2\nguid: ${n.repeat(32)}\nfolderAsset: yes\nDefaultImporter:\n`;
    const made = async (n: string, action: UnityOptions["action"] = "run") => {
      const root = project();
      touch(root, "Assets/Old", "a.txt");
      writeFileSync(join(root, "Assets/Old.meta"), random("9"));
      touch(root, "Assets/Game", `${n}.cs`);
      mkdirSync(join(root, "Assets/.hidden"));
      symlinkSync(temp("unity-link"), join(root, "Assets/Link"));
      // Unity は、動いている間に作ったフォルダに、でたらめな番号を付ける
      const { h } = host(async () => {
        mkdirSync(join(root, "Assets/Shared"));
        writeFileSync(join(root, "Assets/Shared.meta"), random(n));
        return done;
      });
      await h.run(USE, scope(root), opts({ action }));
      return root;
    };
    const [a, b] = [await made("a"), await made("b")];
    expect(meta(a, "Assets/Game")).toBe(meta(b, "Assets/Game"));
    expect(meta(a, "Assets/Game")).toContain("folderAsset: yes");
    expect(meta(a, "Assets/Shared")).toBe(meta(b, "Assets/Shared"));
    // もとからあるものと、取り込んだ素材の番号は変えない。リンクと隠しフォルダには置かない
    expect(meta(a, "Assets/Old")).toBe(random("9"));
    expect(meta(await made("c", "import"), "Assets/Shared")).toBe(random("c"));
    for (const p of ["Link", ".hidden"]) expect(existsSync(join(a, `Assets/${p}.meta`))).toBe(false);
    expect(steadyFolders(temp("unity-none")).size).toBe(0);
  });

  it("素材が書き換えた設定を元に戻し、求める部品は Unity に同梱されたものだけを足す", async () => {
    const editor = temp("unity-editor");
    const ugui = join(editor, "Unity.app/Contents/Resources/PackageManager/BuiltInPackages/com.unity.ugui");
    mkdirSync(ugui, { recursive: true });
    writeFileSync(join(ugui, "package.json"), '{"version":"2.7.0"}');
    const use = { ...USE, dir: editor };
    const deps = (o: Record<string, string>) => JSON.stringify({ dependencies: o });
    const make = () => {
      const root = project();
      mkdirSync(join(root, "Packages"));
      writeFileSync(join(root, "Packages/manifest.json"), deps({ "com.unity.modules.audio": "1.0.0" }));
      writeFileSync(join(root, "ProjectSettings/GraphicsSettings.asset"), "urp");
      return root;
    };
    const root = make();
    const { h } = host(async () => {
      const wants = { "com.unity.ugui": "1.0.0", "com.unity.toonshader": "0.10.2-preview" };
      writeFileSync(join(root, "Packages/manifest.json"), deps(wants));
      writeFileSync(join(root, "ProjectSettings/GraphicsSettings.asset"), "built-in");
      return done;
    });
    const r = await h.run(use, scope(root), opts({ action: "import" }));
    expect(JSON.parse(readFileSync(join(root, "Packages/manifest.json"), "utf8")).dependencies).toEqual({
      "com.unity.modules.audio": "1.0.0",
      "com.unity.ugui": "2.7.0",
    });
    expect(readFileSync(join(root, "ProjectSettings/GraphicsSettings.asset"), "utf8")).toBe("urp");
    const said = r.notable.join("\n");
    expect(said).toContain("元に戻しました：GraphicsSettings.asset");
    expect(said).toContain("足しました：com.unity.ugui 2.7.0");
    expect(said).toMatch(/入れなかったもの：com\.unity\.toonshader 0\.10\.2-preview/);

    // 変わらなければ何も言わない。フォルダごとリンクに替えられていたら、その先には書かない
    const same = make();
    expect(keepSettings(same, use)()).toEqual([]);
    const settle = keepSettings(same, use);
    const away = temp("unity-away");
    writeFileSync(join(away, "GraphicsSettings.asset"), "外");
    rmSync(join(same, "ProjectSettings"), { recursive: true });
    symlinkSync(away, join(same, "ProjectSettings"));
    settle();
    expect(readFileSync(join(away, "GraphicsSettings.asset"), "utf8")).toBe("外");
  });

  it("社員が置いたリンクの先には、AIDC のファイルを書かない", async () => {
    const root = project();
    const outside = temp("unity-out");
    symlinkSync(outside, join(root, "Assets"));
    const { h } = host(async () => done);
    await expect(h.run(USE, scope(root), opts())).rejects.toThrow("作業フォルダの外を指している");
    expect(existsSync(join(outside, "AidcTools"))).toBe(false);
  });

  it("写しで進むステップの初めての実行では、専用フォルダの Library を複製する", async () => {
    const main = project();
    touch(main, "Library", "ArtifactDB");
    const root = project();
    const { h } = host(async () => done);
    await h.run(USE, { ...scope(root), main }, opts());
    expect(existsSync(join(root, "Library/ArtifactDB"))).toBe(true);
  });

  it("同時に動かすのは1つ。空きが足りなければ動かさず、使い終わったらライセンスの部品を止める", async () => {
    const root = project();
    let now = 0;
    let most = 0;
    const { h, licensing } = host(async () => {
      most = Math.max(most, ++now);
      await new Promise((r) => setTimeout(r, 20));
      now--;
      return done;
    });
    await Promise.all([1, 2, 3].map(() => h.run(USE, scope(root), opts())));
    expect(most).toBe(1);
    expect(licensing).toEqual({ started: 3, stopped: 1 });
    const full = host(async () => done, 1024).h;
    await expect(full.run(USE, scope(root), opts())).rejects.toThrow("5GB より少ない");
    // 断ったあとも、次の人が動かせる
    await expect(full.run(USE, scope(root), opts())).rejects.toThrow("5GB より少ない");
  });

  it("よくある止まり方を言葉にし、結果の行を選ぶ", () => {
    const ng = { code: 1, timedOut: false };
    expect(unityHint(["It looks like another Unity instance is running with this project open."], ng)).toContain(
      "ほかの Unity",
    );
    expect(unityHint(["No valid Unity Editor license found. Please activate your license."], ng)).toContain(
      "Unity Hub を開いてログイン",
    );
    expect(unityHint([], { code: null, timedOut: true })).toContain("20分");
    expect(unityHint(["x"], ng)).toBeUndefined();
    const parts = [
      "An error occurred while resolving packages:",
      "  Project has invalid dependencies:",
      "    com.unity.toonshader: Cannot connect to 'packages.unity.com' (error code: ENOTFOUND).",
    ];
    expect(unityHint(parts, { code: null, timedOut: false })).toContain("（com.unity.toonshader）");
    expect(unityHint(parts, { code: 0, timedOut: false })).toBeUndefined();
    const cut = { ...done, code: null, notable: [], log: "l" };
    expect(unityResultText(opts(), cut)).toContain("Unity が途中で止まった");
    expect(
      notableLines([
        "Rebuilding Library because the asset database could not be found!",
        "X:Y (System.Exception&) (at ./Library/PackageCache/a.cs:1)",
        "NullReferenceException: Object reference not set",
        "AIDC_EXIT 0",
        "AIDC licenses を書いた",
      ]),
    ).toEqual(["NullReferenceException: Object reference not set", "AIDC licenses を書いた"]);
  });
});

describe("Unity を社員に使わせる", () => {
  it("条件は Godot と同じ。スキルに、段階A で分かった落とし穴がある", () => {
    expect(unityFor(USE, ["command"], "wide")).toEqual(USE);
    expect(unityFor(USE, ["command"], "none")).toEqual(USE);
    expect(unityFor(USE, ["command"], "standard")).toBeUndefined();
    expect(unityFor(USE, ["web"], "wide")).toBeUndefined();
    expect(unityBlock(USE, ["command"], "wide").join("\n")).toMatch(
      /6000\.7\.1f1[\s\S]*run_unity[\s\S]*aidc-tools:unity/,
    );
    expect(unityBlock(USE, ["command"], "wide", false).join("\n")).toContain("あなたは Unity を動かせません");
    // 見た目の数の目安は、部長にもメンバーにも「見た目を優先する」と伝える
    for (const member of [true, false]) {
      const text = unityBlock(USE, ["command"], "wide", member).join("\n");
      expect(text).toContain("見た目を優先します");
      // 写しは一時の置き場に置いたままにし、git に入れるのは根拠に挙げる写しだけ（v0.121）
      expect(text).toContain(SHOT_KEEP);
    }
    expect(UNITY_SKILL).toContain("まず一覧を見て");
    expect(CAPTURE_TOOL.description).toContain("一覧の絵");
    expect(UNITY_SKILL).not.toContain("assets/LICENSES.md");
    expect(unityBlock(USE, ["command"], "standard")).toEqual([]);
    for (const w of [
      "PostProcessData",
      "AddObjectToAsset",
      ".meta",
      "docs/LICENSES.md",
      "ぶつかったら",
      "Unity-iPhone.xcodeproj",
      "xcodebuild",
      // サーバーの住所は、開いたリンクから受け取る（M25 F7）
      "Application.absoluteURL",
      "Application.deepLinkActivated",
      "aidc=([^&]+)",
    ])
      expect(UNITY_SKILL).toContain(w);
  });

  const engines: Engine[] = [];
  afterEach(async () => {
    for (const e of engines.splice(0)) await e.stop();
  });

  it("実行では、条件に合うメンバーに道具とスキルを渡し、部長には写す道具だけを渡す。合わなければどちらも渡さない", async () => {
    const seen: Record<string, string[]> = {};
    const runs: unknown[] = [];
    async function go(o: { fence: string; caps: string[]; usable?: boolean }) {
      const turns: Record<string, Turn> = {
        "misaki-01": {
          actions: [
            {
              tool: "submit_plan",
              input: {
                summary: "作ります",
                steps: [
                  { title: "ゲーム", detail: "作る", assignee: "@ren", deliverable: "g.md", check_method: "遊ぶ" },
                ],
              },
            },
          ],
        },
        "misaki-02": { actions: [{ tool: "request_work", input: { step: 1, instruction: "作る" } }] },
        "ren-01": {
          actions: [
            { write: "ProjectSettings/ProjectVersion.txt", content: "x" },
            { tool: "run_unity", input: { action: "check" } },
            { write: "g.md", content: "g" },
            // 書き出したもの（.app など）はフォルダなので、報告のファイルには入れられないことを伝える
            { tool: "submit_report", input: { summary: "作りました", files: ["ProjectSettings"] } },
            { tool: "submit_report", input: { summary: "作りました", files: ["g.md"] } },
          ],
        },
      };
      const store = openStore(":memory:");
      const agent = new TurnConnector(turns);
      const engine = new Engine({
        seed: "sample",
        store,
        agent,
        dataDir: temp("unity-data"),
        replayScenario: "t",
        manual: true,
        unity: fakeUnity({ usable: o.usable }),
        unityHost: {
          run: async (_use, scope) => {
            runs.push(scope);
            return {
              code: 0,
              timedOut: false,
              aborted: false,
              seconds: 1,
              lines: [],
              notable: ["AIDC CHECK OK"],
              log: "l",
            };
          },
          stop: () => {},
        },
      });
      engines.push(engine);
      const db = store.db;
      for (const [k, v] of Object.entries({
        "access.fence": o.fence,
        "access.capabilities": "web,command,browser,ios",
      }))
        db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(k, v);
      const dept = queries.org(db).departments[0];
      if (!dept) throw new Error();
      db.prepare("UPDATE employees SET capabilities = ? WHERE department_id = ?").run(JSON.stringify(o.caps), dept.id);
      const pid = createProject(engine.ctx, {
        title: "ゲーム",
        body: "作る",
        goal: "遊べる",
        completionApproval: false,
      });
      requestProject(engine.ctx, pid, dept.id, 1);
      await engine.step();
      const plan = queries.requests(db).find((r) => r.kind === "plan_review");
      if (plan) decide(engine.ctx, plan.id, { decision: "approve", version: plan.version });
      await engine.step();
      await engine.step();
      const last = (key: string) => agent.requests.find((r) => r.replayKey === `t/${key}`) as AgentRunRequest;
      const history = db.prepare("SELECT summary FROM history WHERE kind = 'tool:run_unity'").all();
      return { engine, boss: last("misaki-02"), ren: last("ren-01"), history, results: agent.results["ren-01"] };
    }

    const wide = await go({ fence: "wide", caps: ["command"] });
    expect(wide.ren.prompt).toContain("【Unity】");
    expect(wide.ren.claudeTools?.pluginDirs[0]).toMatch(/\.tools\/aidc-tools$/);
    expect(wide.boss.prompt).toContain("Unity：この Mac に Unity 6000.7.1f1 が入っている");
    expect(wide.boss.prompt).toContain("あなたは Unity を動かせません");
    expect(unitySetupView(wide.engine.ctx).usable).toBe(true);
    expect(runs).toHaveLength(1);
    const scope = runs[0] as { denyRead: string[]; allowRead: string[] };
    // AIDC の保存データとログイン情報の置き場は読めず、自分の作業フォルダは読み直せる
    expect(scope.denyRead).toContain(wide.engine.ctx.dataDir);
    expect(scope.denyRead.some((p) => p.endsWith("Library/Unity/licenses"))).toBe(true);
    expect(scope.allowRead[0]).toContain("workspaces");
    expect(wide.history).toEqual([{ summary: "Unity を動かした：check（成功、1秒）" }]);
    seen.wide = wide.ren.allowedTools ?? [];
    expect(wide.results?.join("\n")).toContain("ProjectSettings はフォルダです");

    // サンドボックスなしのプロジェクトでも、Unity に読ませない場所は同じ
    const none = await go({ fence: "none", caps: ["command"] });
    expect(runs).toHaveLength(2);
    expect((runs[1] as { denyRead: string[] }).denyRead).toContain(none.engine.ctx.dataDir);

    for (const o of [
      { fence: "standard", caps: ["command"] },
      { fence: "wide", caps: ["web"] },
      { fence: "wide", caps: ["command"], usable: false },
    ]) {
      const r = await go(o);
      expect(r.ren.prompt).not.toContain("【Unity】");
      expect(r.ren.claudeTools).toBeUndefined();
      expect(r.history).toEqual([]);
    }
    expect(runs).toHaveLength(2);
  }, 20_000);

  it("道具は、渡した社員にだけ見せる", async () => {
    const base = { agentRunId: "a", employeeId: "e", runId: "r" };
    const names = (c: Partial<Caller>) => toolsOf({ ...base, role: "member", ...c } as Caller).map((t) => t.name);
    const seal = { denyRead: [], allowRead: [] };
    expect(names({})).not.toContain(UNITY_TOOL.name);
    expect(names({})).not.toContain(CAPTURE_TOOL.name);
    expect(names({ capture: seal })).toContain(CAPTURE_TOOL.name);
    expect(names({ unity: { use: USE, scope: { ...seal, denyWrite: [] } } })).toContain(UNITY_TOOL.name);
    expect(names({ role: "manager", unity: { use: USE, scope: { ...seal, denyWrite: [] } } })).not.toContain(
      UNITY_TOOL.name,
    );
    const r = await callToolAsync({} as never, { ...base, role: "member" }, UNITY_TOOL.name, { action: "check" });
    expect(r).toMatchObject({ isError: true });
  });
});

it.skipIf(process.platform !== "darwin")("サンドボックスの決まりは、macOS が読める形になっている", () => {
  for (const kind of ["editor", "player"] as const)
    expect(
      execFileSync("/usr/bin/sandbox-exec", [
        "-p",
        sealProfile({ ...BASE, kind, license: "1.19.0" }),
        "/bin/echo",
        "ok",
      ])
        .toString()
        .trim(),
    ).toBe("ok");
});

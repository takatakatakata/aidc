import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Fence, UnitySetupView } from "@aidc/shared";
import type { Ctx } from "./ops.ts";
import { UNITY_SKILL } from "./unity-skill.ts";
import { OperationError } from "./util.ts";

// Unity（要件 Q122 (11)、技術検証 M20）。CEO が Unity Hub で入れた Unity 6 と部品、ライセンスの有無を AIDC が確かめる。
// AIDC は Unity を入れたり更新したりせず、ログインもしない。ライセンスのファイルは有無だけを見て、中身は読まない。
// 使える状態のとき、権限「Bash」を持ち、サンドボックスが「広い」かサンドボックスなしの社員に、Unity を動かす道具と
// AIDC のスキル「unity」を必ず渡す

/** 確かめを使い回す時間 */
const CACHE_MS = 60_000;

export interface UnityFacts {
  /** Unity Hub があるか */
  hub: boolean;
  /** 入っている版（新しい順） */
  editors: { version: string; dir: string; ios: boolean; mac: boolean }[];
  /** ライセンスのファイルがあるか */
  license: boolean;
}

/** 使う Unity */
export interface UnityUse {
  version: string;
  /** 版のフォルダ（中に Unity.app） */
  dir: string;
  bin: string;
  /** ライセンスの部品（AIDC が囲いの外で動かす） */
  licensing: string;
}

/** 社員が Unity を使えるか：権限「Bash」を持ち、サンドボックスが「広い」かサンドボックスなし（Godot と同じ条件） */
export const unityFor = (use: UnityUse | undefined, caps: readonly string[], fence: Fence): UnityUse | undefined =>
  use && caps.includes("command") && fence !== "standard" ? use : undefined;

/** 版を比べる形にする（6000.7.1f1 → [6000, 7, 1, 段, 1]。正式版 f は試験版 a・b より後） */
export function unityVersion(v: string): number[] | undefined {
  const m = /^(\d+)\.(\d+)\.(\d+)([abfp])(\d+)$/.exec(v);
  if (!m) return undefined;
  return [Number(m[1]), Number(m[2]), Number(m[3]), "abfp".indexOf(m[4] ?? "a"), Number(m[5])];
}
const newer = (a: string, b: string) => {
  const [x, y] = [unityVersion(a) ?? [], unityVersion(b) ?? []];
  for (let i = 0; i < 5; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (y[i] ?? 0) - (x[i] ?? 0);
  return 0;
};

const useOf = (dir: string, version: string): UnityUse => ({
  version,
  dir,
  bin: join(dir, "Unity.app/Contents/MacOS/Unity"),
  licensing: join(dir, "Unity.app/Contents/Helpers/UnityLicensingClient.app/Contents/MacOS/Unity.Licensing.Client"),
});

/** この Mac の Unity を読む（有無だけ。何も動かさない） */
export function readUnity(o: { apps?: string; home?: string } = {}): UnityFacts {
  const apps = o.apps ?? "/Applications";
  const home = o.home ?? homedir();
  const root = join(apps, "Unity/Hub/Editor");
  const editors = (existsSync(root) ? readdirSync(root) : [])
    .filter((v) => unityVersion(v) && existsSync(useOf(join(root, v), v).bin))
    .sort(newer)
    .map((version) => {
      const dir = join(root, version);
      const part = (p: string) => existsSync(join(dir, "PlaybackEngines", p));
      return { version, dir, ios: part("iOSSupport"), mac: part("MacStandaloneSupport") };
    });
  const licenses = join(home, "Library/Unity/licenses");
  return {
    hub: existsSync(join(apps, "Unity Hub.app")),
    editors,
    license: existsSync(licenses) && readdirSync(licenses).some((f) => !f.startsWith(".")),
  };
}

const ADD_PARTS =
  "Unity Hub の「Installs」で、その版の歯車から「Add modules」を開き、「iOS Build Support」と「Mac Build Support (IL2CPP)」を入れてください";

/** 確かめた様子から、画面に示すものと使う Unity を決める。部品のそろった、いちばん新しい Unity 6 の正式版を使う */
export function planUnity(f: UnityFacts, at = new Date()): { view: UnitySetupView; use?: UnityUse } {
  const missing: string[] = [];
  const six = f.editors.filter((e) => {
    const v = unityVersion(e.version);
    return v?.[0] === 6000 && (v[3] ?? 0) >= 2;
  });
  const chosen = six.find((e) => e.ios && e.mac) ?? six[0];
  if (!f.hub && !chosen)
    missing.push(
      "Unity Hub が見つかりません。unity.com から Unity Hub をダウンロードし、「アプリケーション」フォルダに入れてください",
    );
  else if (!chosen)
    missing.push(
      "Unity 6 の正式版が見つかりません。Unity Hub の「Installs」で、Unity 6（6000 から始まる版）を入れてください",
    );
  else {
    const no = [!chosen.ios && "iOS Build Support", !chosen.mac && "Mac Build Support"].filter(Boolean);
    if (no.length) missing.push(`Unity ${chosen.version} に、部品（${no.join("・")}）がありません。${ADD_PARTS}`);
  }
  if (!f.license && (f.hub || chosen))
    missing.push(
      "ライセンスが見つかりません。Unity Hub にログインし、Unity Personal などのライセンスを有効にしてください",
    );
  const usable = missing.length === 0 && Boolean(chosen);
  return {
    view: {
      usable,
      hub: f.hub,
      version: chosen?.version ?? null,
      path: chosen ? join(chosen.dir, "Unity.app") : null,
      others: f.editors.map((e) => e.version).filter((v) => v !== chosen?.version),
      ios: Boolean(chosen?.ios),
      mac: Boolean(chosen?.mac),
      license: f.license,
      missing,
      skill: UNITY_SKILL,
      checkedAt: at.toISOString(),
    },
    ...(usable && chosen && { use: useOf(chosen.dir, chosen.version) }),
  };
}

/** Unity の確かめ（使い回す）。read を差し替えると試験に使える */
export class UnityChecks {
  private cache?: { at: number; plan: ReturnType<typeof planUnity> };
  constructor(private readonly read: () => UnityFacts = () => readUnity()) {}

  check(fresh = false) {
    if (fresh || !this.cache || Date.now() - this.cache.at > CACHE_MS) {
      let facts: UnityFacts = { hub: false, editors: [], license: false };
      try {
        facts = this.read();
      } catch (e) {
        console.error("[unity]", e);
      }
      this.cache = { at: Date.now(), plan: planUnity(facts) };
    }
    return this.cache.plan;
  }
}

/** 画面の試験の Unity（使える状態の偽物。何も動かさない） */
export const fakeUnity = (o: { usable?: boolean } = {}) =>
  new UnityChecks(() =>
    o.usable === false
      ? { hub: false, editors: [], license: false }
      : {
          hub: true,
          editors: [{ version: "6000.7.1f1", dir: "/fake/Unity/Hub/Editor/6000.7.1f1", ios: true, mac: true }],
          license: true,
        },
  );

/** 設定 › 外部ツールの「Unity」 */
export function unitySetupView(ctx: Ctx, fresh = false): UnitySetupView {
  if (!ctx.unity) throw new OperationError("この AIDC では Unity を確かめられません", 404);
  return ctx.unity.check(fresh).view;
}

/** Unity に同梱された部品（パッケージ）の版。通信なしで使えるのは、同梱されたものだけ */
export function bundledPackage(use: UnityUse, name: string): string | undefined {
  const file = join(use.dir, "Unity.app/Contents/Resources/PackageManager/BuiltInPackages", name, "package.json");
  try {
    return (JSON.parse(readFileSync(file, "utf8")) as { version?: string }).version;
  } catch {
    return undefined;
  }
}

export const isUnityProject = (dir: string) => existsSync(join(dir, "ProjectSettings/ProjectVersion.txt"));

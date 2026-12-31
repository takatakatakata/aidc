import { spawn } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { existsSync, lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { mkdir, open, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { IphoneDeviceView, IphoneInfo, IphoneJobState, IphoneSetupView, Launch } from "@aidc/shared";
import { CREDENTIAL_DIRS } from "./command-fence.ts";
import { quote, SANDBOX_EXEC } from "./fence.ts";
import { osRun, type Runner, sleep } from "./ios-sim.ts";
import { xcodeDeveloperDir } from "./mac-tools.ts";
import { addHistory, type Ctx, ceoId, workspaceDir } from "./ops.ts";
import { asDict, asList, asText, type PlistValue, parsePlist, plistXml } from "./plist.ts";
import { latestRun, projectRow } from "./queries.ts";
import { macTempDir, ownTmp, ownTmpDir } from "./temp.ts";
import { now, OperationError, one } from "./util.ts";

// iPhone に入れる（要件 Q122 (9)、開発計画 M19、技術検証 M19 t5）。
// 社員が作った Xcode のプロジェクト（または署名なしに組み立てた .app）を、AIDC が写して組み立て・署名し、
// この Mac につないだ CEO の iPhone に入れて起動する（v0.116 から、組み立ては AIDC が行う。技術検証 M19 t7）。
// - 社員の書いた組み立ての処理やコードを、サンドボックスの外（署名の鍵がある場所）では動かさない。組み立ては AIDC のサンドボックスの
//   中で行い、書けるのは写しと Mac の一時フォルダだけ、通信なし、ログイン情報の置き場と AIDC の保存データは読めない
// - Xcode の常駐の道具 ibtoold はサンドボックスの制限を引き継いで残り、そのあとの CEO の Xcode の組み立てまで壊すため、
//   組み立ての前後と、社員の実行の終わりに止める
// - チームの ID・証明書の名前・端末の名前と識別子は、画面・記録・業務履歴に出さず、保存しない（出力は伏せてから返す）
// - プロファイルがない・iPhone を含まないときは、AIDC 自身の小さな見本で Xcode の自動署名を動かして用意する

/** 入れられるアプリの大きさの上限 */
export const IPHONE_MAX_BYTES = 2 * 1024 ** 3;
/** Xcode のプロジェクトのフォルダの上限。Unity の書き出しは、中身がほとんどなくても約800MB ある（技術検証 M20 t4） */
export const IPHONE_PROJECT_MAX_BYTES = 8 * 1024 ** 3;
/** 1回の入れる作業の時間の上限 */
const JOB_MS = 15 * 60_000;
/** 状態の確かめを使い回す時間 */
const SETUP_CACHE_MS = 20_000;
/** 期限がこれより近い証明書・プロファイルは使わない */
const MARGIN_MS = 24 * 60 * 60_000;

/** 入れられない理由（そのまま画面に示せる文） */
export class IphoneError extends Error {
  constructor(
    message: string,
    readonly log = "",
  ) {
    super(message);
  }
}

// ── 状態の確かめ ─────────────────────────────

export interface IphoneProfile {
  path: string;
  team: string;
  /** application-identifier（チーム共通のものは「チーム.*」） */
  appId: string;
  expires: number;
  /** 含む端末の UDID */
  devices: string[];
  /** 含む証明書（SHA-1、大文字の16進） */
  certs: string[];
  /** 開発用か（get-task-allow） */
  development: boolean;
  entitlements: Record<string, PlistValue>;
}

export interface IphoneDevice {
  /** devicectl の識別子 */
  identifier: string;
  udid: string;
  model: string;
  os: string;
  paired: boolean;
  developerMode: boolean;
  connected: boolean;
  /** iOS 17 より古く、devicectl で扱えない（v0.127） */
  tooOld?: boolean;
}

/** この Mac の署名と iPhone の準備の様子（ID を含む。engine の外に出さない） */
export interface IphoneFacts {
  xcode: boolean;
  team?: { id: string; free: boolean };
  /** キーチェーンにある、鍵のそろった Apple Development の証明書 */
  certs: { sha1: string; expires: number; team: string }[];
  profiles: IphoneProfile[];
  devices: IphoneDevice[];
}

/** 使うもの（見つかったもの） */
export interface IphoneUse {
  team: string;
  cert: string;
  device: IphoneDevice;
  /** つないだ iPhone を含むプロファイル。なければ用意する */
  profile?: IphoneProfile;
}

const iso = (t: number) => new Date(t).toISOString();

/**
 * 端末の印（Q128）。UDID は保存せず、画面・API にも出さないため、UDID から作った短い印で端末を覚える。
 * CEO が入れる先や、プロジェクトで部署が使ってよい端末を選ぶのに使う
 */
export const deviceKey = (udid: string) =>
  createHash("sha256").update(`aidc-device:${udid}`).digest("hex").slice(0, 12);

/** 端末が使える状態か（iOS 17 以降・ペアリング済み・デベロッパモードがオン・つながっている） */
export const deviceReady = (d: IphoneDevice) => !d.tooOld && d.paired && d.developerMode && d.connected;

/** devicectl が扱えない古い端末か（ペアリングが対応外か、iOS 17 より前。v0.127） */
export function tooOldDevice(pairingState: unknown, os: string): boolean {
  const major = Number.parseInt(os, 10);
  return pairingState === "unsupported" || (Number.isFinite(major) && major < 17);
}

export const XCODE_HOW = {
  xcode: "Xcode を App Store から入れてください",
  team: "Xcode › Settings › Apple Accounts で、開発者登録をした Apple ID でログインしてください",
  free: "有料の開発者登録（Apple Developer Program）のチームが要ります。無料のアカウントでは入れられません",
  cert: "Xcode › Settings › Apple Accounts › Manage Certificates で、「Apple Development」の証明書を作ってください",
  device: "iPhone をこの Mac にケーブルでつなぎ、iPhone に出る「このコンピュータを信頼」を選んでください",
  pair: "Xcode › Window › Devices and Simulators で iPhone を選び、ペアリングを済ませてください",
  devMode:
    "iPhone の 設定 › プライバシーとセキュリティ › デベロッパモード をオンにしてください（iPhone が再起動します）",
  old: "この端末は iOS が古く（17 より前）、AIDC から使えません。端末の 設定 › 一般 › ソフトウェアアップデート で iOS 17 以降に上げ、ケーブルでつないで信頼し直してください",
  connect:
    "iPhone をこの Mac にケーブルでつなぐか、Mac と同じ Wi-Fi につないでロックを外してください（Wi-Fi は、一度ケーブルでつないで信頼した端末だけ）",
  picked: "選んだ端末が見つかりません。ケーブルか同じ Wi-Fi でつないでから、再確認してください",
};

/** 端末がロックされていて起動できないときの案内（Q128 (5)） */
export const LOCK_HOW =
  "端末のロックを外してください。確認の間は、端末を電源につなぎ、設定 › 画面表示と明るさ › 自動ロック を「なし」にしておくと、途中で止まりません";

/**
 * 確かめた様子から、画面に示すものと使うものを決める。pick は使う端末の印（v0.126。省くと、つながっている最初の1台）
 */
export function planIphone(f: IphoneFacts, at = Date.now(), pick?: string): { view: IphoneSetupView; use?: IphoneUse } {
  const missing: string[] = [];
  if (!f.xcode) missing.push(XCODE_HOW.xcode);
  else if (!f.team) missing.push(XCODE_HOW.team);
  else if (f.team.free) missing.push(XCODE_HOW.free);
  const team = f.team && !f.team.free ? f.team.id : undefined;
  const certs = f.certs.filter((c) => c.team === team && c.expires > at + MARGIN_MS);
  if (team && !certs.length) missing.push(XCODE_HOW.cert);
  // 使えるもの（iOS 17 以降でつながっている）を先に
  const usableFirst = (d: IphoneDevice) => Number(!d.tooOld) * 2 + Number(d.connected);
  const devices = [...f.devices].sort((a, b) => usableFirst(b) - usableFirst(a));
  const device = pick ? devices.find((d) => deviceKey(d.udid) === pick) : devices[0];
  if (f.xcode) {
    if (!device) missing.push(pick && devices.length ? XCODE_HOW.picked : XCODE_HOW.device);
    else if (device.tooOld) missing.push(XCODE_HOW.old);
    else if (!device.paired) missing.push(XCODE_HOW.pair);
    else if (!device.developerMode) missing.push(XCODE_HOW.devMode);
    else if (!device.connected) missing.push(XCODE_HOW.connect);
  }
  // チーム共通の開発用プロファイル（チーム.*）で、使える証明書を含むもの。期限の遠いものから
  const usable = f.profiles
    .filter(
      (p) =>
        p.team === team &&
        p.appId === `${team}.*` &&
        p.development &&
        p.expires > at + MARGIN_MS &&
        certs.some((c) => p.certs.includes(c.sha1)),
    )
    .sort((a, b) => b.expires - a.expires);
  const covering = device ? usable.find((p) => p.devices.includes(device.udid)) : undefined;
  const shown = covering ?? usable[0];
  const cert = certs.find((c) => covering?.certs.includes(c.sha1)) ?? certs[0];
  const view: IphoneSetupView = {
    xcode: f.xcode,
    team: f.team ? (f.team.free ? "free" : "paid") : null,
    certificate: certs.length ? { expires: iso(Math.max(...certs.map((c) => c.expires))) } : null,
    profile: shown ? { expires: iso(shown.expires), device: Boolean(covering) } : null,
    device: device
      ? {
          model: device.model,
          os: device.os,
          connected: device.connected,
          paired: device.paired,
          developerMode: device.developerMode,
        }
      : null,
    devices: devices.map(
      (d): IphoneDeviceView => ({
        key: deviceKey(d.udid),
        model: d.model,
        os: d.os,
        connected: d.connected,
        paired: d.paired,
        developerMode: d.developerMode,
        ...(d.tooOld && { tooOld: true }),
        ready: deviceReady(d),
        inProfile: usable.some((p) => p.devices.includes(d.udid)),
      }),
    ),
    missing,
    willPrepare: !missing.length && !covering,
    checkedAt: iso(at),
  };
  if (missing.length || !team || !cert || !device) return { view };
  return { view, use: { team, cert: cert.sha1, device, profile: covering } };
}

/** プロファイル（security cms -D で取り出した XML）を読む */
export function readProfile(xml: string, path: string): IphoneProfile | undefined {
  const p = asDict(parsePlist(xml));
  const team = asText(asList(p.TeamIdentifier)[0]);
  const ent = asDict(p.Entitlements);
  const expires = Date.parse(asText(p.ExpirationDate));
  if (!team || Number.isNaN(expires)) return undefined;
  if (!asList(p.Platform).some((x) => x === "iOS")) return undefined;
  return {
    path,
    team,
    appId: asText(ent["application-identifier"]),
    expires,
    devices: asList(p.ProvisionedDevices).map(asText),
    certs: asList(p.DeveloperCertificates).map((d) =>
      createHash("sha1")
        .update(Buffer.from(asText(d), "base64"))
        .digest("hex")
        .toUpperCase(),
    ),
    development: ent["get-task-allow"] === true,
    entitlements: ent,
  };
}

/** devicectl list devices の JSON から、iPhone・iPad の実機を取り出す */
export function readDevices(json: string): IphoneDevice[] {
  let list: unknown[] = [];
  try {
    const v = JSON.parse(json) as { result?: { devices?: unknown[] } };
    list = v.result?.devices ?? [];
  } catch {
    return [];
  }
  const out: IphoneDevice[] = [];
  for (const d of list) {
    const o = (d ?? {}) as Record<string, Record<string, unknown> | string>;
    const hw = (o.hardwareProperties ?? {}) as Record<string, unknown>;
    const dp = (o.deviceProperties ?? {}) as Record<string, unknown>;
    const cp = (o.connectionProperties ?? {}) as Record<string, unknown>;
    if (hw.platform !== "iOS" || hw.reality !== "physical") continue;
    if (typeof o.identifier !== "string" || typeof hw.udid !== "string") continue;
    const os = String(dp.osVersionNumber ?? "").slice(0, 20);
    out.push({
      identifier: o.identifier,
      udid: hw.udid,
      model: String(hw.marketingName ?? hw.deviceType ?? "iPhone").slice(0, 40),
      os,
      paired: cp.pairingState === "paired",
      developerMode: dp.developerModeStatus === "enabled",
      connected: cp.tunnelState === "connected" || typeof cp.transportType === "string",
      ...(tooOldDevice(cp.pairingState, os) && { tooOld: true }),
    });
  }
  return out;
}

/** 入れるときの失敗の出力を、CEO が直せる言葉にする */
export function deviceErrorText(out: string): string {
  if (/locked|passcode/i.test(out)) return "iPhone のロックを外して、もう一度押してください";
  if (/developer mode/i.test(out)) return XCODE_HOW.devMode;
  if (/not paired|pairing/i.test(out)) return XCODE_HOW.pair;
  if (/unavailable|not connected|disconnected|no device|could not be found|timed out/i.test(out))
    return "iPhone とつながりませんでした。ケーブルか同じ Wi-Fi でつなぎ、ロックを外して、もう一度押してください";
  if (/storage|space|disk full/i.test(out)) return "iPhone の空き容量が足りません";
  if (/provision|profile|signature|entitlement|code ?sign/i.test(out))
    return "署名が iPhone に受け入れられませんでした。設定 › ツールの「iPhone・iPad の実機」で状態を再確認してください";
  return "iPhone にインストールできませんでした";
}

/** 署名の出力などから、証明書の名前やメールアドレスを伏せる */
export function maskSigning(text: string, secrets: string[]): string {
  let t = text;
  for (const s of secrets) if (s && s.length >= 4) t = t.split(s).join("＊＊＊");
  return t
    .replace(
      /(Apple (Development|Distribution)|iPhone (Developer|Distribution)|Developer ID [A-Za-z]+): [^"\n]*/g,
      "$1: ＊＊＊",
    )
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "＊＊＊");
}

// ── 社員が組み立てた .app の確かめ ─────────────────────────────

const LC_BUILD_VERSION = 0x32;
const LC_VERSION_MIN_IPHONEOS = 0x25;
const CPU_ARM64 = 0x0100000c;

/** Mach-O の実行ファイルが iPhone の実機向け（arm64・iOS）か。違えば理由 */
export function machOProblem(buf: Buffer): string | null {
  const thin = (b: Buffer): string | null => {
    if (b.length < 32 || b.readUInt32LE(0) !== 0xfeedfacf) return "iPhone のアプリの実行ファイルではありません";
    if (b.readUInt32LE(4) !== CPU_ARM64) return "arm64 向けではありません";
    const n = b.readUInt32LE(16);
    let at = 32;
    for (let i = 0; i < n && at + 16 <= b.length; i++) {
      const cmd = b.readUInt32LE(at);
      const size = b.readUInt32LE(at + 4);
      if (cmd === LC_VERSION_MIN_IPHONEOS) return null;
      if (cmd === LC_BUILD_VERSION) {
        const platform = b.readUInt32LE(at + 8);
        if (platform === 2) return null;
        if (platform === 7) return "シミュレーター向けにビルドされています（実機向けにビルドし直してください）";
        return "iPhone 向けではありません";
      }
      if (size < 8) break;
      at += size;
    }
    return "iPhone 向けかどうかを確認できませんでした";
  };
  if (buf.length >= 8 && buf.readUInt32BE(0) === 0xcafebabe) {
    const n = buf.readUInt32BE(4);
    for (let i = 0; i < n && 8 + i * 20 + 20 <= buf.length; i++) {
      const at = 8 + i * 20;
      if (buf.readUInt32BE(at) !== CPU_ARM64) continue;
      const off = buf.readUInt32BE(at + 8);
      return off < buf.length ? thin(buf.subarray(off)) : "実行ファイルを読めませんでした";
    }
    return "arm64 向けではありません";
  }
  return thin(buf);
}

/** Info.plist を読む（組み立てたものは binary のため、plutil で XML にする） */
async function readInfo(path: string, runner: Runner): Promise<Record<string, PlistValue>> {
  const raw = await readFile(path);
  if (raw.subarray(0, 6).toString() !== "bplist") return asDict(parsePlist(raw.toString("utf8")));
  const r = await runner("/usr/bin/plutil", ["-convert", "xml1", "-o", "-", path], { timeoutMs: 20_000 });
  return r.ok ? asDict(parsePlist(r.out)) : {};
}

/** 実行ファイルの頭（読み込みの指示まで）を読む。fat なら arm64 の部分の頭も読む */
async function machOHead(path: string): Promise<Buffer> {
  const f = await open(path, "r");
  try {
    const head = Buffer.alloc(64 * 1024);
    const { bytesRead } = await f.read(head, 0, head.length, 0);
    const b = head.subarray(0, bytesRead);
    if (b.length >= 8 && b.readUInt32BE(0) === 0xcafebabe) {
      // fat：arm64 の部分を、見出しの続きに並べて渡す
      const n = b.readUInt32BE(4);
      for (let i = 0; i < n && 8 + i * 20 + 20 <= b.length; i++) {
        const at = 8 + i * 20;
        if (b.readUInt32BE(at) !== CPU_ARM64) continue;
        const slice = Buffer.alloc(64 * 1024);
        const r = await f.read(slice, 0, slice.length, b.readUInt32BE(at + 8));
        const out = Buffer.concat([b.subarray(0, 8 + n * 20), slice.subarray(0, r.bytesRead)]);
        out.writeUInt32BE(8 + n * 20, at + 8);
        return out;
      }
    }
    return b;
  } finally {
    await f.close();
  }
}

/** 部長が添えた .app を確かめる。入れられなければ IphoneError */
export async function checkIosApp(
  root: string,
  folder: string,
  runner: Runner = osRun,
): Promise<{ app: string; bytes: number; bundleId: string }> {
  const app = resolve(root, folder);
  const rel = relative(root, app);
  if (!folder.endsWith(".app") || rel.startsWith("..")) throw new IphoneError("folder に、.app の場所を書いてください");
  let st: ReturnType<typeof lstatSync>;
  try {
    st = lstatSync(app);
  } catch {
    throw new IphoneError(`${folder} がありません。ビルドしてから添えてください`);
  }
  if (!st.isDirectory()) throw new IphoneError(`${folder} はアプリ（.app のフォルダ）ではありません`);
  const real = realpathSync(app);
  for (const top of ["PlugIns", "Extensions", "Watch", "AppClips", "SystemExtensions"])
    if (readdirSync(app).includes(top))
      throw new IphoneError("拡張（App Extension）やウォッチのアプリを含むアプリは、入れられません");
  // リンクの先はたどらない（readdirSync の recursive はフォルダへのリンクをたどるため、自分で歩く）
  let bytes = 0;
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const at = join(dir, e.name);
      if (e.isSymbolicLink()) {
        let to: string;
        try {
          to = realpathSync(at);
        } catch {
          throw new IphoneError(`アプリの中に、行き先のないリンクがあります：${relative(app, at)}`);
        }
        if (relative(real, to).startsWith(".."))
          throw new IphoneError(`アプリの外を指すリンクがあります：${relative(app, at)}`);
      } else if (e.isDirectory()) walk(at);
      else if (e.isFile()) {
        bytes += statSync(at).size;
        if (bytes > IPHONE_MAX_BYTES)
          throw new IphoneError(`アプリが大きすぎます（${IPHONE_MAX_BYTES / 1024 ** 3}GB まで）`);
      }
    }
  };
  walk(app);
  const info = await readInfo(join(app, "Info.plist"), runner).catch(() => ({}) as Record<string, PlistValue>);
  const exe = asText(info.CFBundleExecutable);
  if (!exe || exe.includes("/"))
    throw new IphoneError("Info.plist に実行ファイルの名前（CFBundleExecutable）がありません");
  const platforms = asList(info.CFBundleSupportedPlatforms);
  if (platforms.length && !platforms.includes("iPhoneOS"))
    throw new IphoneError(
      "シミュレーター向けにビルドされています（-sdk iphoneos で、実機向けにビルドし直してください）",
    );
  let head: Buffer;
  try {
    head = await machOHead(join(app, exe));
  } catch {
    throw new IphoneError(`実行ファイル ${exe} がありません`);
  }
  const problem = machOProblem(head);
  if (problem) throw new IphoneError(`実行ファイル ${exe}：${problem}`);
  return { app, bytes, bundleId: asText(info.CFBundleIdentifier) };
}

/** 部長が添えた Xcode のプロジェクト（.xcodeproj）を確かめる。写して組み立てるのは、そのプロジェクトのフォルダ */
export function checkIosProject(root: string, folder: string): { project: string; dir: string; bytes: number } {
  const project = resolve(root, folder.replace(/\/+$/, ""));
  const dir = dirname(project);
  if (!project.endsWith(".xcodeproj") || relative(root, dir).startsWith(".."))
    throw new IphoneError("folder に、Xcode のプロジェクト（.xcodeproj）の場所を書いてください");
  let st: ReturnType<typeof lstatSync>;
  try {
    st = lstatSync(project);
  } catch {
    throw new IphoneError(`${folder} がありません。書き出してから添えてください`);
  }
  if (!st.isDirectory() || !existsSync(join(project, "project.pbxproj")))
    throw new IphoneError(`${folder} は Xcode のプロジェクトではありません（project.pbxproj がありません）`);
  const real = realpathSync(dir);
  let bytes = 0;
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const at = join(d, e.name);
      if (e.isSymbolicLink()) {
        let to: string;
        try {
          to = realpathSync(at);
        } catch {
          throw new IphoneError(`プロジェクトの中に、行き先のないリンクがあります：${relative(dir, at)}`);
        }
        if (relative(real, to).startsWith(".."))
          throw new IphoneError(`プロジェクトのフォルダの外を指すリンクがあります：${relative(dir, at)}`);
      } else if (e.isDirectory()) walk(at);
      else if (e.isFile()) {
        bytes += statSync(at).size;
        if (bytes > IPHONE_PROJECT_MAX_BYTES)
          throw new IphoneError(
            `プロジェクトのフォルダが大きすぎます（${IPHONE_PROJECT_MAX_BYTES / 1024 ** 3}GB まで。Xcode のプロジェクトは、ほかのものと分けたフォルダに書き出してください）`,
          );
      }
    }
  };
  walk(dir);
  return { project, dir, bytes };
}

/** 添えた iPhone のアプリ（プロジェクトか .app）を確かめる */
export async function checkIosLaunch(root: string, folder: string, runner: Runner = osRun) {
  if (folder.replace(/\/+$/, "").endsWith(".xcodeproj")) {
    const p = checkIosProject(root, folder);
    return { kind: "project" as const, path: p.project, bytes: p.bytes };
  }
  const a = await checkIosApp(root, folder, runner);
  return { kind: "app" as const, path: a.app, bytes: a.bytes };
}

/**
 * ps（pid・ppid・起動の時刻・場所）の答えから、Xcode の常駐の道具を選ぶ：ibtoold と、ibtoold が起動した IBAgent
 * （サンドボックスの中で起動すると、制限を引き継いで残る。技術検証 M19 t7）。Xcode の画面の編集が使う IBAgent は選ばない。
 * since（ミリ秒）を付けると、それより後に起動したものだけ
 */
export function xcodeHelpersIn(ps: string, since?: number): number[] {
  const rows = ps.split("\n").flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\w{3} \w{3}\s+\d+ \d\d:\d\d:\d\d \d{4})\s+(.+)$/.exec(line);
    const [, pid = "", ppid = "", start = "", comm = ""] = m ?? [];
    return m
      ? [{ pid: Number(pid), ppid: Number(ppid), at: new Date(start).getTime(), name: basename(comm.trim()) }]
      : [];
  });
  const ib = new Set(rows.filter((r) => r.name === "ibtoold").map((r) => r.pid));
  return (
    rows
      .filter((r) => ib.has(r.pid) || (r.name.startsWith("IBAgent-") && ib.has(r.ppid)))
      // 起動の時刻は秒までのため、1秒の余裕をとる
      .filter((r) => since === undefined || r.at >= since - 1000)
      .map((r) => r.pid)
  );
}

/**
 * Unity の組み立ての部品（il2cpp）が、自分のプロセスどうしの連絡に使うソケット（技術検証 M20 t4）。Mac の一時フォルダにはほかのアプリの
 * ソケットもあるため、フォルダごとではなく、名前の形で許す
 */
const il2cppSockets = (macTmp: string) => {
  // sandbox の決まりの正規表現は、回数の指定（{8} など）が効かない
  const dir = macTmp.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (/["\n\r]/.test(dir)) throw new Error("一時フォルダの名前に、使えない文字があります");
  return [
    `^${dir}/[a-z0-9]+\\.[a-z0-9]+/ipc_[0-9]+_(htc|cth)_[0-9]+$`,
    `^${dir}/dotnet-diagnostic-[0-9]+-[0-9]+-socket$`,
  ];
};

/**
 * AIDC が Xcode のプロジェクトを組み立てるサンドボックス。書けるのは work と Mac の一時フォルダ（AIDC 自身のものを除く）。
 * 通信は、Unity の組み立ての部品どうしの連絡（Mac の中のソケット）のほかはなし
 */
export function xcodeBuildProfile(o: { work: string; macTmp: string; ownTmp: string; denyRead: string[] }): string {
  return `(version 1)
(allow default)
(deny network*)
(allow network-bind network-outbound ${il2cppSockets(o.macTmp)
    .flatMap((r) => [`(local unix-socket (path-regex #"${r}"))`, `(remote unix-socket (path-regex #"${r}"))`])
    .join(" ")})
(deny file-write*)
(allow file-write* (subpath ${quote(o.macTmp)}) (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper"))
(deny file-write* (subpath ${quote(o.ownTmp)}))
(allow file-write* (subpath ${quote(o.work)}))
${o.denyRead.length ? `(deny file-read* ${o.denyRead.map((p) => `(subpath ${quote(p)})`).join(" ")})` : ""}
`;
}

/** プロジェクトごとのアプリの ID（チーム共通のプロファイルで署名できる形） */
export const iphoneBundleId = (projectId: string) =>
  `aidc.app.p${createHash("sha256").update(projectId).digest("hex").slice(0, 12)}`;

// ── 道具（この Mac の Xcode・キーチェーン・devicectl） ─────────────────────────────

export interface IphoneTool {
  facts(signal?: AbortSignal): Promise<IphoneFacts>;
  /** AIDC 自身の見本で Xcode の自動署名を動かし、端末の登録とプロファイルを用意する */
  prepare(team: string, device: IphoneDevice, signal: AbortSignal): Promise<void>;
  /**
   * 写しの Xcode のプロジェクト（work の中）を、サンドボックスの中で署名なしに実機向けに組み立て、できた .app の場所を返す。
   * 前後に Xcode の常駐の道具を止める
   */
  build(project: string, work: string, signal: AbortSignal): Promise<string>;
  /** since（ミリ秒）より後に起動した Xcode の常駐の道具を止める（社員の実行の終わり） */
  stopHelpers(since: number): Promise<void>;
  /** 写しのアプリ（work の中）に ID を入れて署名する */
  sign(app: string, bundleId: string, use: Required<IphoneUse>, signal: AbortSignal): Promise<void>;
  install(app: string, device: IphoneDevice, signal: AbortSignal): Promise<void>;
  launch(bundleId: string, device: IphoneDevice, signal: AbortSignal): Promise<void>;
  /** 引数を付けて起動し、アプリが終わるのを seconds まで待つ。過ぎたら止める（Q128） */
  runApp(
    bundleId: string,
    device: IphoneDevice,
    o: { args: string[]; seconds: number; signal: AbortSignal },
  ): Promise<AppRun>;
  /** アプリの保存領域の source（Documents/… など）を、Mac の空のフォルダ to に持ち帰る（Q128） */
  pull(bundleId: string, device: IphoneDevice, source: string, to: string, signal: AbortSignal): Promise<void>;
  /** 出力から、端末の名前・識別子・チームの ID などを伏せる */
  mask(text: string): string;
}

/** 実機で起動した結果（Q128） */
export interface AppRun {
  /** 起動できたか */
  launched: boolean;
  /** アプリが自分で終わったか（false なら、時間の上限か中止で止めた） */
  exited: boolean;
  seconds: number;
  /** アプリの標準出力・標準エラー（伏せたもの） */
  output: string;
  /** 起動できなかったときの、devicectl の出力（伏せたもの） */
  log?: string;
}

/** アプリの出力として残す上限（文字） */
const MAX_OUTPUT = 2 * 1024 ** 2;

/**
 * devicectl の起動（--console）の結果を読む。JSON の出力があれば、それで起動できたかを決める
 * （--console ではアプリの出力と devicectl の出力が混ざるため、文字では決めない）
 */
export function readLaunch(json: string, o: { code: number | null; stopped: boolean }): boolean {
  try {
    const v = JSON.parse(json) as { error?: unknown; result?: unknown; info?: { outcome?: unknown } };
    if (v.error || v.info?.outcome === "failed") return false;
    if (v.result || v.info?.outcome === "success") return true;
  } catch {
    // 止めたときは JSON が書かれないことがある
  }
  return o.stopped || o.code === 0;
}

const PROFILE_DIRS = (home: string) => [
  join(home, "Library", "Developer", "Xcode", "UserData", "Provisioning Profiles"),
  join(home, "Library", "MobileDevice", "Provisioning Profiles"),
];

/** 自動署名に使う見本のプロジェクト（main だけのアプリ。入れない） */
const SETUP_PBX = (() => {
  const id = (n: number) => `A1DC000000000000000000${String(n).padStart(2, "0")}`;
  return `// !$*UTF8*$!
{
	archiveVersion = 1;
	classes = {};
	objectVersion = 56;
	objects = {
		${id(1)} = {isa = PBXBuildFile; fileRef = ${id(2)}; };
		${id(2)} = {isa = PBXFileReference; lastKnownFileType = sourcecode.c.objc; path = main.m; sourceTree = "<group>"; };
		${id(3)} = {isa = PBXFileReference; explicitFileType = wrapper.application; includeInIndex = 0; path = AidcSetup.app; sourceTree = BUILT_PRODUCTS_DIR; };
		${id(4)} = {isa = PBXGroup; children = (${id(2)}, ${id(5)}, ); sourceTree = "<group>"; };
		${id(5)} = {isa = PBXGroup; children = (${id(3)}, ); name = Products; sourceTree = "<group>"; };
		${id(6)} = {isa = PBXSourcesBuildPhase; buildActionMask = 2147483647; files = (${id(1)}, ); runOnlyForDeploymentPostprocessing = 0; };
		${id(7)} = {isa = PBXNativeTarget; buildConfigurationList = ${id(10)}; buildPhases = (${id(6)}, ); buildRules = (); dependencies = (); name = AidcSetup; productName = AidcSetup; productReference = ${id(3)}; productType = "com.apple.product-type.application"; };
		${id(8)} = {isa = PBXProject; buildConfigurationList = ${id(11)}; compatibilityVersion = "Xcode 14.0"; developmentRegion = en; hasScannedForEncodings = 0; knownRegions = (en, Base, ); mainGroup = ${id(4)}; productRefGroup = ${id(5)}; projectDirPath = ""; projectRoot = ""; targets = (${id(7)}, ); };
		${id(9)} = {isa = XCBuildConfiguration; buildSettings = {
			ALWAYS_SEARCH_USER_PATHS = NO;
			CODE_SIGN_STYLE = Automatic;
			GENERATE_INFOPLIST_FILE = YES;
			INFOPLIST_KEY_UILaunchScreen_Generation = YES;
			INFOPLIST_KEY_UIRequiresFullScreen = YES;
			IPHONEOS_DEPLOYMENT_TARGET = 16.0;
			PRODUCT_BUNDLE_IDENTIFIER = aidc.app.setup;
			PRODUCT_NAME = AidcSetup;
			SDKROOT = iphoneos;
			TARGETED_DEVICE_FAMILY = "1,2";
		}; name = Debug; };
		${id(12)} = {isa = XCBuildConfiguration; buildSettings = { SDKROOT = iphoneos; }; name = Debug; };
		${id(10)} = {isa = XCConfigurationList; buildConfigurations = (${id(9)}, ); defaultConfigurationName = Debug; };
		${id(11)} = {isa = XCConfigurationList; buildConfigurations = (${id(12)}, ); defaultConfigurationName = Debug; };
	};
	rootObject = ${id(8)};
}
`;
})();

/** この Mac の道具で行う */
export class MacIphone implements IphoneTool {
  /** 伏せる値（チームの ID、端末の名前・識別子） */
  private secrets: string[] = [];
  /** denyRead：組み立てに読ませない場所（AIDC の保存データなど。ログイン情報の置き場は足す） */
  constructor(private readonly o: { runner?: Runner; home?: string; denyRead?: string[] } = {}) {}

  private get run(): Runner {
    return this.o.runner ?? osRun;
  }

  mask(text: string) {
    return maskSigning(text, this.secrets);
  }

  private async env() {
    const dev = await xcodeDeveloperDir();
    return dev ? { DEVELOPER_DIR: dev } : undefined;
  }

  async facts(signal?: AbortSignal): Promise<IphoneFacts> {
    const env = await this.env();
    const f: IphoneFacts = { xcode: Boolean(env), certs: [], profiles: [], devices: [] };
    if (!env) return f;
    const home = this.o.home ?? homedir();
    // Xcode にログインしたチーム（チームの ID と種類だけを見る）
    const d = await this.run("/usr/bin/defaults", ["export", "com.apple.dt.Xcode", "-"], { timeoutMs: 20_000, signal });
    const teams = Object.values(asDict(asDict(parsePlist(d.out)).IDEProvisioningTeamByIdentifier)).flatMap((v) =>
      Array.isArray(v) ? v.map(asDict) : [asDict(v)],
    );
    const t = teams.find((x) => x.isFreeProvisioningTeam === false) ?? teams[0];
    if (t && asText(t.teamID)) f.team = { id: asText(t.teamID), free: t.isFreeProvisioningTeam !== false };
    // 鍵のそろった署名の証明書
    const ids = await this.run("/usr/bin/security", ["find-identity", "-v", "-p", "codesigning"], {
      timeoutMs: 20_000,
      signal,
    });
    const valid = new Set(
      ids.out
        .split("\n")
        .filter((l) => l.includes('"Apple Development:'))
        .map((l) => /\)\s+([0-9A-F]{40})\s/.exec(l)?.[1])
        .filter((x): x is string => Boolean(x)),
    );
    const pem = await this.run("/usr/bin/security", ["find-certificate", "-a", "-c", "Apple Development", "-Z", "-p"], {
      timeoutMs: 20_000,
      signal,
    });
    for (const block of pem.out.split(/(?=SHA-256 hash:)/)) {
      const sha1 = /SHA-1 hash:\s*([0-9A-F]{40})/.exec(block)?.[1];
      const body = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/.exec(block)?.[0];
      if (!sha1 || !body || !valid.has(sha1)) continue;
      try {
        const c = new X509Certificate(body);
        const team = /OU=([A-Z0-9]{10})/.exec(c.subject)?.[1] ?? "";
        f.certs.push({ sha1, expires: Date.parse(c.validTo), team });
      } catch {
        // 読めない証明書は使わない
      }
    }
    // 開発用のプロファイル
    for (const dir of PROFILE_DIRS(home)) {
      let files: string[] = [];
      try {
        files = readdirSync(dir).filter((x) => x.endsWith(".mobileprovision") || x.endsWith(".provisionprofile"));
      } catch {
        continue;
      }
      for (const file of files.slice(0, 200)) {
        const r = await this.run("/usr/bin/security", ["cms", "-D", "-i", join(dir, file)], {
          timeoutMs: 20_000,
          signal,
        });
        const p = r.ok ? readProfile(r.out, join(dir, file)) : undefined;
        if (p) f.profiles.push(p);
      }
    }
    // つないだ iPhone
    const work = await ownTmp("aidc-iphone-");
    try {
      const out = join(work, "devices.json");
      await this.run("/usr/bin/xcrun", ["devicectl", "list", "devices", "--quiet", "--json-output", out], {
        timeoutMs: 60_000,
        env,
        signal,
      });
      const json = await readFile(out, "utf8").catch(() => "");
      f.devices = readDevices(json);
      // 伏せる値：端末の名前は devicectl の出力に出るため、ここで覚える（保存しない）
      const names: string[] = [];
      try {
        for (const x of (JSON.parse(json) as { result?: { devices?: { deviceProperties?: { name?: unknown } }[] } })
          .result?.devices ?? [])
          if (typeof x.deviceProperties?.name === "string") names.push(x.deviceProperties.name);
      } catch {
        // 読めなければ名前は伏せられないが、出力は一部しか返さない
      }
      this.secrets = [...(f.team ? [f.team.id] : []), ...f.devices.flatMap((x) => [x.identifier, x.udid]), ...names];
    } finally {
      await rm(work, { recursive: true, force: true });
    }
    return f;
  }

  private async must(cmd: string, args: string[], what: string, o: Parameters<Runner>[2] = {}) {
    const r = await this.run(cmd, args, { timeoutMs: 5 * 60_000, ...o });
    if (!r.ok) {
      const log = this.mask(`${r.out}\n${r.err}`).trim().slice(-3000);
      throw new IphoneError(what === "device" ? deviceErrorText(log) : what, log);
    }
    return r;
  }

  async prepare(team: string, device: IphoneDevice, signal: AbortSignal) {
    const env = await this.env();
    const work = await ownTmp("aidc-iphone-setup-");
    try {
      await mkdir(join(work, "AidcSetup.xcodeproj"));
      await writeFile(join(work, "AidcSetup.xcodeproj", "project.pbxproj"), SETUP_PBX);
      await writeFile(join(work, "main.m"), "int main(void) { return 0; }\n");
      await this.must(
        "/usr/bin/xcrun",
        [
          "xcodebuild",
          "-project",
          join(work, "AidcSetup.xcodeproj"),
          "-scheme",
          "AidcSetup",
          "-configuration",
          "Debug",
          "-derivedDataPath",
          join(work, "dd"),
          "-destination",
          `id=${device.udid}`,
          "-allowProvisioningUpdates",
          "-allowProvisioningDeviceRegistration",
          `DEVELOPMENT_TEAM=${team}`,
          "build",
        ],
        "Xcode で開発用のプロファイルを用意できませんでした。設定 › ツールの「iPhone・iPad の実機」の状態を確認してください",
        { env, signal, timeoutMs: 10 * 60_000 },
      );
    } finally {
      await rm(work, { recursive: true, force: true, maxRetries: 3 });
    }
  }

  private async helpers(since?: number) {
    const ps = await this.run("/bin/ps", ["-axo", "pid=,ppid=,lstart=,comm=", "-U", String(process.getuid?.() ?? "")], {
      timeoutMs: 10_000,
    });
    for (const pid of xcodeHelpersIn(ps.out, since))
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        // もう終わっている
      }
  }

  stopHelpers(since: number) {
    return this.helpers(since);
  }

  async build(project: string, work: string, signal: AbortSignal) {
    const env = await this.env();
    const home = this.o.home ?? homedir();
    // 一時フォルダは Mac の決まったもの。work の中は深く、Unity の組み立ての部品のソケットの名前が上限（約100字）を超える（技術検証 M20 t4）
    const macTmp = macTempDir();
    const profile = xcodeBuildProfile({
      work,
      macTmp,
      ownTmp: ownTmpDir(),
      denyRead: [...(this.o.denyRead ?? []), ...CREDENTIAL_DIRS.map((d) => join(home, d)), join(home, ".expo")],
    });
    const fenced = (args: string[]) => ["-p", profile, "/usr/bin/xcrun", "xcodebuild", "-project", project, ...args];
    const o = { env: { ...env, TMPDIR: `${macTmp}/` }, signal, timeoutMs: 10 * 60_000 };
    const list = await this.run(SANDBOX_EXEC, fenced(["-list", "-json"]), o);
    let schemes: string[] = [];
    try {
      schemes = asList((JSON.parse(list.out) as { project?: { schemes?: unknown } }).project?.schemes as PlistValue)
        .map(asText)
        .filter(Boolean);
    } catch {
      // 下で断る
    }
    const name = basename(project, ".xcodeproj");
    const scheme = schemes.includes(name) ? name : schemes.length === 1 ? schemes[0] : undefined;
    if (!scheme)
      throw new IphoneError(
        schemes.length
          ? `Xcode のプロジェクトにビルドのしかた（スキーム）が複数あります。プロジェクトと同じ名前のスキーム（${name}）を作ってください`
          : "Xcode のプロジェクトを読めませんでした",
        this.mask(`${list.out}\n${list.err}`).slice(-3000),
      );
    const since = Date.now();
    await this.helpers();
    try {
      await this.must(
        SANDBOX_EXEC,
        fenced([
          "-scheme",
          scheme,
          "-sdk",
          "iphoneos",
          "-configuration",
          "Debug",
          "-derivedDataPath",
          join(work, "dd"),
          "-destination",
          "generic/platform=iOS",
          "CODE_SIGNING_ALLOWED=NO",
          "build",
        ]),
        "Xcode でビルドできませんでした（記録を見て、社員に直してもらってください）",
        o,
      );
    } finally {
      await this.helpers(since);
    }
    const products = join(work, "dd", "Build", "Products", "Debug-iphoneos");
    const apps = existsSync(products) ? readdirSync(products).filter((x) => x.endsWith(".app")) : [];
    const [only] = apps;
    if (apps.length !== 1 || !only)
      throw new IphoneError(
        apps.length ? "ビルドでアプリが2つ以上できました。1つにしてください" : "ビルドでアプリができませんでした",
      );
    return join(products, only);
  }

  async sign(app: string, bundleId: string, use: Required<IphoneUse>, signal: AbortSignal) {
    const info = join(app, "Info.plist");
    await this.must("/usr/bin/xattr", ["-cr", app], "アプリのコピーを整えられませんでした", { signal });
    await this.must(
      "/usr/bin/plutil",
      ["-replace", "CFBundleIdentifier", "-string", bundleId, info],
      "アプリの ID を書き換えられませんでした",
      { signal },
    );
    // プレビューのサーバーの住所を渡すリンクで開けるようにする（Q122 (13) の (g)）。アプリが自分で決めたリンクの名前は残す
    const scheme = JSON.stringify({ CFBundleURLName: bundleId, CFBundleURLSchemes: [bundleId] });
    const own = await this.run("/usr/bin/plutil", ["-extract", "CFBundleURLTypes", "json", "-o", "-", info], {
      timeoutMs: 20_000,
      signal,
    });
    await this.must(
      "/usr/bin/plutil",
      own.ok
        ? ["-insert", "CFBundleURLTypes.0", "-json", scheme, info]
        : ["-insert", "CFBundleURLTypes", "-json", `[${scheme}]`, info],
      "アプリを開くリンクの名前を足せませんでした",
      { signal },
    );
    await writeFile(join(app, "embedded.mobileprovision"), await readFile(use.profile.path));
    const ent: Record<string, PlistValue> = {};
    for (const k of ["get-task-allow", "com.apple.developer.team-identifier", "keychain-access-groups"])
      if (use.profile.entitlements[k] !== undefined) ent[k] = use.profile.entitlements[k] as PlistValue;
    ent["application-identifier"] = `${use.team}.${bundleId}`;
    const entFile = join(app, "..", "entitlements.plist");
    await writeFile(entFile, plistXml(ent));
    const sign = ["--force", "--sign", use.cert, "--timestamp=none"];
    const fw = join(app, "Frameworks");
    let parts: string[] = [];
    try {
      parts = readdirSync(fw).filter((x) => x.endsWith(".framework") || x.endsWith(".dylib"));
    } catch {
      // 部品のないアプリ
    }
    for (const x of parts)
      await this.must("/usr/bin/codesign", [...sign, join(fw, x)], `部品 ${x} に署名できませんでした`, { signal });
    await this.must("/usr/bin/codesign", [...sign, "--entitlements", entFile, app], "アプリに署名できませんでした", {
      signal,
    });
    await this.must("/usr/bin/codesign", ["--verify", "--deep", "--strict", app], "署名を確認できませんでした", {
      signal,
    });
  }

  async install(app: string, device: IphoneDevice, signal: AbortSignal) {
    await this.must(
      "/usr/bin/xcrun",
      ["devicectl", "device", "install", "app", "--device", device.identifier, app],
      "device",
      {
        env: await this.env(),
        signal,
        timeoutMs: 10 * 60_000,
      },
    );
  }

  async launch(bundleId: string, device: IphoneDevice, signal: AbortSignal) {
    await this.must(
      "/usr/bin/xcrun",
      ["devicectl", "device", "process", "launch", "--device", device.identifier, "--terminate-existing", bundleId],
      "device",
      { env: await this.env(), signal, timeoutMs: 60_000 },
    );
  }

  async runApp(bundleId: string, device: IphoneDevice, o: { args: string[]; seconds: number; signal: AbortSignal }) {
    const env = await this.env();
    const work = await ownTmp("aidc-device-");
    const json = join(work, "launch.json");
    const started = Date.now();
    try {
      // --console：アプリが終わるまで待ち、アプリの出力をつなぐ。devicectl が受けた SIGINT はアプリに渡る
      const r = await new Promise<{ code: number | null; out: string; stopped: boolean }>((done) => {
        const child = spawn(
          "/usr/bin/xcrun",
          [
            "devicectl",
            "device",
            "process",
            "launch",
            "--device",
            device.identifier,
            "--terminate-existing",
            "--console",
            "--json-output",
            json,
            bundleId,
            ...o.args,
          ],
          { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] },
        );
        let out = "";
        let stopped = false;
        let kill: NodeJS.Timeout | undefined;
        const add = (b: Buffer) => {
          out += b.toString("utf8");
          if (out.length > MAX_OUTPUT) out = out.slice(-MAX_OUTPUT);
        };
        child.stdout.on("data", add);
        child.stderr.on("data", add);
        const stop = () => {
          if (stopped) return;
          stopped = true;
          child.kill("SIGINT");
          kill = setTimeout(() => child.kill("SIGKILL"), 5000);
        };
        const timer = setTimeout(stop, o.seconds * 1000);
        if (o.signal.aborted) stop();
        o.signal.addEventListener("abort", stop, { once: true });
        const end = (code: number | null) => {
          clearTimeout(timer);
          clearTimeout(kill);
          o.signal.removeEventListener("abort", stop);
          done({ code, out, stopped });
        };
        child.on("error", () => end(-1));
        child.on("close", end);
      });
      const launched = readLaunch(await readFile(json, "utf8").catch(() => ""), r);
      const output = this.mask(r.out);
      return {
        launched,
        exited: launched && !r.stopped,
        seconds: Math.round((Date.now() - started) / 1000),
        output: launched ? output : "",
        ...(!launched && { log: output.trim().slice(-3000) }),
      };
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }

  async pull(bundleId: string, device: IphoneDevice, source: string, to: string, signal: AbortSignal) {
    await this.must(
      "/usr/bin/xcrun",
      [
        "devicectl",
        "device",
        "copy",
        "from",
        "--device",
        device.identifier,
        "--domain-type",
        "appDataContainer",
        "--domain-identifier",
        bundleId,
        "--source",
        source,
        "--destination",
        to,
        "--quiet",
      ],
      `${source} を持ち帰れませんでした（ない場所か、端末とつながっていません）`,
      { env: await this.env(), signal, timeoutMs: 5 * 60_000 },
    );
  }
}

/** 中身を確かめられる、最小の実機向けのアプリ（偽の道具と試験用） */
export async function writeFakeApp(app: string, exe = basename(app, ".app")): Promise<string> {
  await mkdir(app, { recursive: true });
  await writeFile(
    join(app, "Info.plist"),
    plistXml({
      CFBundleExecutable: exe,
      CFBundleIdentifier: "com.example.fake",
      CFBundleSupportedPlatforms: ["iPhoneOS"],
    }),
  );
  // 64 ビットの arm64 の Mach-O で、LC_BUILD_VERSION（iOS）を1つ持つもの
  const b = Buffer.alloc(32 + 24);
  b.writeUInt32LE(0xfeedfacf, 0);
  b.writeUInt32LE(0x0100000c, 4);
  b.writeUInt32LE(2, 12);
  b.writeUInt32LE(1, 16);
  b.writeUInt32LE(24, 20);
  b.writeUInt32LE(0x32, 32);
  b.writeUInt32LE(24, 36);
  b.writeUInt32LE(2, 40);
  await writeFile(join(app, exe), b);
  return app;
}

/**
 * 画面の試験と単体試験の道具（何も入れず、流れだけをたどる）。needsPrepare：プロファイルに iPhone がまだ入っていない。
 * container：アプリの保存領域にあるもの（場所 → 中身。pull で写す）。run：起動の結果の上書き。ipad：2台目に iPad をつなぐ
 */
export function fakeIphoneTool(
  o: {
    facts?: Partial<IphoneFacts>;
    needsPrepare?: boolean;
    fail?: "install" | "launch" | "prepare" | "build" | "pull";
    container?: Record<string, string>;
    run?: Partial<AppRun>;
    ipad?: boolean;
  } = {},
) {
  const far = Date.now() + 365 * 24 * 60 * 60_000;
  const device: IphoneDevice = {
    identifier: "FAKE-ID",
    udid: "FAKE-UDID",
    model: "iPhone 17",
    os: "26.3.1",
    paired: true,
    developerMode: true,
    connected: true,
  };
  const ipad: IphoneDevice = {
    identifier: "FAKE-ID-2",
    udid: "FAKE-UDID-2",
    model: "iPad mini (A17 Pro)",
    os: "26.2",
    paired: true,
    developerMode: true,
    connected: true,
  };
  const calls: string[] = [];
  let prepared = !o.needsPrepare;
  const tool: IphoneTool & { calls: string[] } = {
    calls,
    async facts() {
      return {
        xcode: true,
        team: { id: "FAKETEAM01", free: false },
        certs: [{ sha1: "F".repeat(40), expires: far, team: "FAKETEAM01" }],
        profiles: [
          {
            path: "/fake.mobileprovision",
            team: "FAKETEAM01",
            appId: "FAKETEAM01.*",
            expires: far,
            devices: prepared ? [device.udid, ipad.udid] : [],
            certs: ["F".repeat(40)],
            development: true,
            entitlements: { "get-task-allow": true },
          },
        ],
        devices: o.ipad ? [device, ipad] : [device],
        ...o.facts,
      };
    },
    async prepare() {
      calls.push("prepare");
      if (o.fail === "prepare") throw new IphoneError("Xcode で開発用のプロファイルを用意できませんでした");
      prepared = true;
    },
    async build(project, work) {
      calls.push(`build ${basename(project)}`);
      if (o.fail === "build")
        throw new IphoneError("Xcode でビルドできませんでした（記録を見て、社員に直してもらってください）");
      return writeFakeApp(join(work, "dd", `${basename(project, ".xcodeproj")}.app`));
    },
    async stopHelpers() {
      calls.push("stopHelpers");
    },
    async sign(app, bundleId) {
      calls.push(`sign ${basename(app)} ${bundleId}`);
    },
    async install(app, d) {
      calls.push(d.model === device.model ? `install ${basename(app)}` : `install ${basename(app)} ${d.model}`);
      if (o.fail === "install")
        throw new IphoneError("iPhone のロックを外して、もう一度押してください", "Device is locked");
    },
    async launch(bundleId) {
      calls.push(`launch ${bundleId}`);
      if (o.fail === "launch") throw new IphoneError("iPhone のロックを外して、もう一度押してください");
    },
    async runApp(bundleId, d, r) {
      calls.push(`run ${bundleId} ${d.model} ${r.args.join(" ")}`.trim());
      return {
        launched: true,
        exited: true,
        seconds: 3,
        output: `AIDC BOOT ok\nUnityEngine: ${d.udid} ${d.identifier}\nNullReferenceException: x\n`,
        ...o.run,
      };
    },
    async pull(bundleId, d, source, to) {
      calls.push(`pull ${source}`);
      if (o.fail === "pull") throw new IphoneError(`${source} を持ち帰れませんでした`);
      // devicectl と同じく、送り先のフォルダの中に、持ち帰ったものの名前で置く
      const entries = Object.entries(o.container ?? {}).filter(([k]) => k === source || k.startsWith(`${source}/`));
      if (!entries.length) throw new IphoneError(`${source} を持ち帰れませんでした`);
      for (const [k, v] of entries) {
        const at = join(to, basename(source), k.slice(source.length + 1));
        await mkdir(dirname(at), { recursive: true });
        await writeFile(k === source ? join(to, basename(source)) : at, v);
      }
    },
    mask(text) {
      return maskSigning(text, ["FAKE-UDID-2", "FAKE-UDID", "FAKE-ID-2", "FAKE-ID", "FAKETEAM01", "CEO の iPhone"]);
    },
  };
  return tool;
}

// ── 入れる作業（同時に1つ） ─────────────────────────────

interface Job {
  projectId: string;
  title: string;
  state: IphoneJobState;
  error: string | null;
  log: string;
  model: string | null;
  startedAt: string;
  finishedAt: string | null;
  ac: AbortController;
}

/** 部署が実機で確かめている作業（Q128）。実機を使う作業は、入れる作業と合わせて同時に1つ */
export interface DeviceCheck {
  projectId: string;
  title: string;
  startedAt: string;
}

export class IphoneInstalls {
  job?: Job;
  check?: DeviceCheck;
  private cache?: { at: number; facts: IphoneFacts };
  constructor(
    readonly o: {
      tool: IphoneTool;
      onChange(projectId: string | null): void;
      copy(from: string, to: string, signal: AbortSignal): Promise<void>;
    },
  ) {}

  get tool() {
    return this.o.tool;
  }

  /** この Mac の署名と端末の様子（使い回す） */
  async facts(fresh = false) {
    if (fresh || !this.cache || Date.now() - this.cache.at > SETUP_CACHE_MS) {
      const facts = await this.o.tool.facts();
      this.cache = { at: Date.now(), facts };
    }
    return this.cache.facts;
  }

  /** 署名と iPhone の準備の様子。pick は使う端末の印 */
  async setup(fresh = false, pick?: string) {
    return planIphone(await this.facts(fresh), Date.now(), pick);
  }

  /** 入れる作業の途中か */
  busy() {
    const s = this.job?.state;
    return Boolean(s && s !== "done" && s !== "failed");
  }

  /** 実機を使っているか（入れる作業か、部署の確かめ） */
  deviceBusy() {
    return this.busy() || Boolean(this.check);
  }

  /**
   * 部署の確かめで実機を使い始める（Q128 (4)）。ほかの作業が終わるのを waitMs まで待つ。返した関数で終える
   */
  async acquire(c: Omit<DeviceCheck, "startedAt">, waitMs: number, signal?: AbortSignal): Promise<() => void> {
    const until = Date.now() + waitMs;
    while (this.deviceBusy()) {
      if (signal?.aborted) throw new IphoneError("中止しました");
      if (Date.now() > until)
        throw new IphoneError(
          `ほかの作業が実機を使っていて、${Math.round(waitMs / 60_000)}分待っても終わりませんでした。あとで、もう一度呼んでください`,
        );
      await sleep(1000, signal);
    }
    const mine: DeviceCheck = { ...c, startedAt: now() };
    this.check = mine;
    this.o.onChange(c.projectId);
    return () => {
      if (this.check !== mine) return;
      this.check = undefined;
      this.cache = undefined;
      this.o.onChange(c.projectId);
    };
  }

  /**
   * 写して（プロジェクトなら組み立てて）確かめ、署名して入れる。プロファイルに端末がなければ先に用意する。
   * 入れる作業と、部署の確かめ（Q128）の両方で使う。step は進み具合
   */
  async installApp(
    first: IphoneUse,
    source: { kind: "app" | "project"; path: string },
    bundleId: string,
    signal: AbortSignal,
    step: (s: IphoneJobState) => void = () => {},
  ): Promise<{ bytes: number }> {
    let use: IphoneUse | undefined = first;
    if (!use.profile) {
      step("preparing");
      await this.o.tool.prepare(use.team, use.device, signal);
      use = (await this.setup(true, deviceKey(use.device.udid))).use;
      if (!use?.profile)
        throw new IphoneError(
          "開発用のプロファイルに、つないだ端末が入りませんでした。設定 › ツールの「iPhone・iPad の実機」で状態を確認してください",
        );
    }
    const work = await ownTmp("aidc-iphone-");
    try {
      let app: string;
      if (source.kind === "project") {
        // プロジェクトのフォルダごと写し、AIDC のサンドボックスの中で組み立てる（技術検証 M19 t7）
        step("building");
        const src = join(work, "src");
        await this.o.copy(dirname(source.path), src, signal);
        app = await this.o.tool.build(join(src, basename(source.path)), work, signal);
      } else {
        app = join(work, basename(source.path));
        await this.o.copy(source.path, app, signal);
      }
      const checked = await checkIosApp(work, relative(work, app));
      step("signing");
      await this.o.tool.sign(app, bundleId, use as Required<IphoneUse>, signal);
      step("installing");
      await this.o.tool.install(app, use.device, signal);
      return { bytes: checked.bytes };
    } finally {
      await rm(work, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
  }

  private set(job: Job, v: Partial<Job>) {
    if (this.job !== job) return;
    Object.assign(job, v);
    this.o.onChange(job.projectId);
  }

  /** 入れ始める（裏で進め、知らせで画面に伝える）。device は入れる先の端末の印（省くと、つながっている最初の1台） */
  start(
    p: {
      projectId: string;
      title: string;
      source: { kind: "app" | "project"; path: string };
      bundleId: string;
      device?: string;
    },
    done: (model: string, bytes: number) => void,
  ) {
    if (this.check)
      throw new OperationError(
        `部署が実機で確認しています（「${this.check.title}」）。終わってから、もう一度押してください`,
        409,
      );
    if (this.busy()) {
      if (this.job?.projectId === p.projectId) throw new OperationError("iPhone にインストールしています", 409, true);
      throw new OperationError(
        "ほかのプロジェクトのアプリを iPhone にインストールしています。終わってから、もう一度押してください",
        409,
      );
    }
    const old = this.job;
    const job: Job = {
      projectId: p.projectId,
      title: p.title,
      state: "checking",
      error: null,
      log: "",
      model: null,
      startedAt: now(),
      finishedAt: null,
      ac: new AbortController(),
    };
    this.job = job;
    if (old && old.projectId !== p.projectId) this.o.onChange(old.projectId);
    this.o.onChange(p.projectId);
    const signal = AbortSignal.any([job.ac.signal, AbortSignal.timeout(JOB_MS)]);
    void (async () => {
      try {
        const first = await this.setup(true, p.device);
        const use = first.use;
        if (!use) throw new IphoneError(first.view.missing[0] ?? "iPhone にインストールする準備ができていません");
        this.set(job, { model: use.device.model });
        const { bytes } = await this.installApp(use, p.source, p.bundleId, signal, (state) => this.set(job, { state }));
        this.set(job, { state: "launching" });
        await this.o.tool.launch(p.bundleId, use.device, signal);
        this.set(job, { state: "done", finishedAt: now() });
        done(use.device.model, bytes);
      } catch (e) {
        if (this.job !== job) return;
        if (!(e instanceof IphoneError)) console.error("[iphone]", e);
        this.set(job, {
          state: "failed",
          finishedAt: now(),
          error:
            e instanceof IphoneError
              ? e.message
              : signal.aborted
                ? `${JOB_MS / 60_000}分のうちに終わりませんでした`
                : "iPhone にインストールする途中で問題が起きました",
          log: e instanceof IphoneError ? e.log : "",
        });
      } finally {
        this.cache = undefined;
      }
    })();
  }
}

// ── 操作 ─────────────────────────────

const launchesOf = (text: string): Launch[] => {
  try {
    const v = JSON.parse(text || "[]") as unknown;
    return Array.isArray(v) ? (v as Launch[]) : [];
  } catch {
    return [];
  }
};

/** 部長が set_launch（kind ios）で添えた iPhone アプリ（いちばん新しい回） */
export function iosApps(ctx: Ctx, projectId: string) {
  const r = latestRun(ctx.db, projectId);
  if (!r) return { r, apps: [] as Launch[] };
  const given = launchesOf(
    one<{ launches: string }>(ctx.db, "SELECT launches FROM project_runs WHERE id = ?", r.id)?.launches ?? "",
  );
  return { r, apps: given.filter((l) => l.kind === "ios") };
}

/** 設定 › ツールの「iPhone・iPad の実機」 */
export async function iphoneSetupView(ctx: Ctx, fresh = false): Promise<IphoneSetupView> {
  if (!ctx.iphone) throw new OperationError("この AIDC では iPhone にインストールできません", 404);
  return (await ctx.iphone.setup(fresh)).view;
}

/** プロジェクトの「iPhone にインストール」の状態 */
export function iphoneInfo(ctx: Ctx, projectId: string): IphoneInfo {
  const p = projectRow(ctx.db, projectId);
  if (!p || p.deleted_at) throw new OperationError("プロジェクトが見つかりません", 404);
  const { apps } = iosApps(ctx, projectId);
  const job = ctx.iphone?.job;
  const mine = job?.projectId === projectId ? job : undefined;
  return {
    apps: apps.map((l) => ({ title: l.title, folder: l.folder })),
    blocked: !ctx.iphone
      ? "この AIDC では iPhone にインストールできません"
      : ctx.iphone.check
        ? `部署が実機で確認しています（「${ctx.iphone.check.title}」）。終わると使えます`
        : job && !mine && ctx.iphone.busy()
          ? `「${job.title}」を iPhone にインストールしています。終わると使えます`
          : null,
    job: mine
      ? {
          state: mine.state,
          title: mine.title,
          error: mine.error,
          log: mine.log,
          model: mine.model,
          startedAt: mine.startedAt,
          finishedAt: mine.finishedAt,
        }
      : null,
  };
}

/** 入れ始める（PC からだけ。入口で確かめる） */
export async function installIphone(
  ctx: Ctx,
  projectId: string,
  index: unknown,
  device?: unknown,
): Promise<IphoneInfo> {
  if (!ctx.iphone) throw new OperationError("この AIDC では iPhone にインストールできません", 404);
  const p = projectRow(ctx.db, projectId);
  if (!p || p.deleted_at) throw new OperationError("プロジェクトが見つかりません", 404);
  const { r, apps } = iosApps(ctx, projectId);
  const l = apps[typeof index === "number" ? index : 0];
  if (!r || !l) throw new OperationError("iPhone に入れられるアプリが見つかりません", 409, true);
  let checked: Awaited<ReturnType<typeof checkIosLaunch>>;
  try {
    checked = await checkIosLaunch(workspaceDir(ctx, r.id), l.folder);
  } catch (e) {
    if (e instanceof IphoneError) throw new OperationError(`「${l.title}」：${e.message}`, 409);
    throw e;
  }
  const bundleId = iphoneBundleId(projectId);
  const pick = typeof device === "string" && /^[0-9a-f]{12}$/.test(device) ? device : undefined;
  ctx.iphone.start({ projectId, title: l.title, source: checked, bundleId, device: pick }, (model, bytes) => {
    addHistory(ctx, {
      kind: "project_iphone_installed",
      summary: `「${l.title}」を iPhone（${model}）に入れて起動した（${(bytes / 1e6).toFixed(1)}MB）`,
      actorId: ceoId(ctx),
      departmentId: r.department_id,
      projectId,
      runId: r.id,
      data: { title: l.title, bytes, model, bundleId },
    });
  });
  return iphoneInfo(ctx, projectId);
}

import { createHash } from "node:crypto";
import {
  accessSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { basename, delimiter, dirname, join } from "node:path";
import type { IosPart, IosStatus } from "@aidc/shared";
import { shotFile } from "./browser.ts";
import { CACHE_DIR } from "./devenv.ts";
import { CHECK_C, COMPILE_C, GUARD_C, guardKey, guardProfile } from "./ios-guard.ts";
import { IosInputError, MetroLogs, metroGone, metroPort, prepareBundle } from "./ios-metro.ts";
import {
  findElement,
  GuardedSim,
  type IosElement,
  osRun,
  type Runner,
  type RunResult,
  short,
  sleep,
} from "./ios-sim.ts";
import { type IosRuntime, latestIosRuntime, userPath, xcodeDeveloperDir } from "./mac-tools.ts";
import { ownTmpDir } from "./temp.ts";
import { appAddress } from "./try-address.ts";

export { IosInputError } from "./ios-metro.ts";

// iOS での確認（要件 Q119）。社員が作った Expo のアプリを、iOS シミュレーターの Expo Go で開いて確かめる。
// 社員のコマンドは sandbox の中で動きシミュレーターを動かせないため、AIDC が代わりに行う。
// - 開くのは、その社員がローカルサーバーとして立てた Metro（127.0.0.1 のポート）だけ
// - 端末は専用の置き場（simctl --set）に毎回作り、終わったら消す。CEO 自身のシミュレーターには触れない
// - 端末の中のすべてのプロセスにサンドボックスをかけ（ios-guard.ts）、Mac の側から確かめられなければアプリを開かない
// - 同時に動かすのは1台。ほかの社員は順番を待つ

/** 置く Expo Go の版。使える Expo の SDK の版もこれで決まる（照合値は GitHub の配布元が示すもの） */
export const EXPO_GO = {
  sdk: 58,
  version: "58.0.9",
  url: "https://github.com/expo/expo-go-releases/releases/download/Expo-Go-58.0.9/Expo-Go-58.0.9.tar.gz",
  source: "github.com/expo/expo-go-releases",
  bytes: 156_799_100,
  sha256: "e3771d2c77a66582058b527ff8a2378b6b35e85ccd4912e543858daa9aa8bed7",
  bundleId: "host.exp.Exponent",
};

/** 画面の写しを置く、作業フォルダの中のフォルダ */
export const IOS_SHOT_DIR = `${CACHE_DIR}/ios-check`;
/** 1回の確認の時間の上限（秒） */
export const IOS_LIMIT_SECONDS = 180;
/** 順番を待つ時間の上限（秒）。道具の返事を待つ側の上限（5分）に、確認の時間と合わせて収める */
export const IOS_WAIT_SECONDS = 90;
/** 始めるのに要る空き容量（1回の確認で約1.6GBを使い、終われば戻る） */
const MIN_FREE_BYTES = 4 * 1024 ** 3;
const MAX_STEPS = 60;
const MAX_WAIT = 60;
const MAX_TEXT = 2000;
const MAX_ELEMENTS = 80;
/** 使い捨ての端末の置き場の名前。作った AIDC の番号を入れ、残っていれば次の起動のときに片付ける */
const SET_PREFIX = "aidc-ios-";

export type IosStep =
  | { tap: string | [number, number]; hold?: number }
  | { type: string }
  | { key: IosKey }
  | { scroll: "down" | "up" | "left" | "right" }
  | { wait: number }
  | { screenshot: string }
  | { elements: true };

const KEYS = { return: [40], delete: [42], select_all: [4, 227] } as const;
export type IosKey = keyof typeof KEYS;

export interface IosCheckInput {
  device: "iphone" | "ipad";
  appearance: "light" | "dark";
  orientation: "portrait" | "landscape";
  /** Metro のポート。省くと、その社員のサーバーの中から探す */
  port?: number;
  /** アプリがつなぐ相手のサーバー（その社員が立てたもの）のポート。アプリには、開くリンクで住所を渡す */
  server?: number;
  steps: IosStep[];
}

export interface IosCheckResult {
  device: string;
  ios: string;
  opened: boolean;
  steps: string[];
  console: string[];
  errors: string[];
  shots: string[];
  timedOut: boolean;
}

/** iOS での確認の受け口（試験では差し替える） */
export interface IosHost {
  /** fresh は、CEOが道具を入れた直後など、確かめ直すとき */
  status(fresh?: boolean): Promise<IosStatus>;
  /** Expo Go を取り始める（CEOがボタンを押したときだけ） */
  download(): Promise<IosStatus>;
  check(root: string, input: IosCheckInput, o: { ports: number[]; signal?: AbortSignal }): Promise<IosCheckResult>;
  /** 動かしている端末を消し終わるまで待つ */
  stop(): Promise<void>;
}

const STEP_HELP = "{ tap } { type } { key } { scroll } { wait } { screenshot } { elements } のどれか1つを書きます";

/** 道具の入力を確かめる */
export function normalizeIosInput(v: Record<string, unknown>): IosCheckInput {
  const pick = <T extends string>(key: string, list: readonly T[], d: T): T => {
    if (v[key] === undefined) return d;
    if (!list.includes(v[key] as T)) throw new IosInputError(`${key} は ${list.join("・")} のどれかです`);
    return v[key] as T;
  };
  const isPort = (x: unknown) => x === undefined || (Number.isInteger(x) && (x as number) > 0 && (x as number) < 65536);
  if (!isPort(v.port)) throw new IosInputError("port は、あなたが立てた Metro のポートの番号です");
  if (!isPort(v.server)) throw new IosInputError("server は、あなたが立てた、アプリの相手のサーバーのポートの番号です");
  const raw = v.steps === undefined ? [] : v.steps;
  if (!Array.isArray(raw)) throw new IosInputError("steps は手順の並びです");
  if (raw.length > MAX_STEPS) throw new IosInputError(`steps は ${MAX_STEPS} 個までです`);
  return {
    device: pick("device", ["iphone", "ipad"] as const, "iphone"),
    appearance: pick("appearance", ["light", "dark"] as const, "light"),
    orientation: pick("orientation", ["portrait", "landscape"] as const, "portrait"),
    ...(v.port !== undefined && { port: v.port as number }),
    ...(v.server !== undefined && { server: v.server as number }),
    steps: raw.map((s, i) => stepOf(s, i + 1)),
  };
}

function stepOf(s: unknown, n: number): IosStep {
  const bad = (m: string) => new IosInputError(`steps の ${n} 番目：${m}`);
  if (!s || typeof s !== "object") throw bad(STEP_HELP);
  const o = s as Record<string, unknown>;
  if ("tap" in o) {
    const hold = o.hold === undefined ? undefined : o.hold;
    if (hold !== undefined && !(typeof hold === "number" && hold > 0 && hold <= 10))
      throw bad("hold は押し続ける秒数（10まで）です");
    const t = o.tap;
    if (typeof t === "string" && t.trim()) return { tap: t.trim(), ...(hold !== undefined && { hold }) };
    if (Array.isArray(t) && t.length === 2 && t.every((x) => typeof x === "number" && x >= 0 && x < 5000))
      return { tap: [t[0], t[1]], ...(hold !== undefined && { hold }) };
    throw bad("tap は、画面の要素の名前か [x, y] です");
  }
  if ("type" in o) {
    if (typeof o.type !== "string" || !o.type) throw bad("type は入れる文字です");
    if (o.type.length > MAX_TEXT) throw bad(`type は ${MAX_TEXT} 字までです`);
    return { type: o.type };
  }
  if ("key" in o) {
    if (typeof o.key !== "string" || !Object.hasOwn(KEYS, o.key))
      throw bad(`key は ${Object.keys(KEYS).join("・")} のどれかです`);
    return { key: o.key as IosKey };
  }
  if ("scroll" in o) {
    if (!["down", "up", "left", "right"].includes(String(o.scroll)))
      throw bad("scroll は down（下の続きを見る）・up・left・right のどれかです");
    return { scroll: o.scroll as "down" };
  }
  if ("wait" in o) {
    if (typeof o.wait !== "number" || !(o.wait >= 0)) throw bad("wait は秒数です");
    return { wait: Math.min(MAX_WAIT, o.wait) };
  }
  if ("screenshot" in o) {
    const name = typeof o.screenshot === "string" ? basename(o.screenshot.trim()) : "";
    if (!/^[^/\\]+\.png$/i.test(name)) throw bad("screenshot は .png で終わるファイル名です");
    return { screenshot: name };
  }
  if ("elements" in o) return { elements: true };
  throw bad(STEP_HELP);
}

const executable = (p: string) => {
  try {
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};
/** 使う端末：決めた機種があればそれ、なければその種類の初めのもの */
const PREFERRED = {
  iphone: ["iPhone 17", "iPhone 18", "iPhone 16"],
  ipad: ["iPad (A16)", "iPad Air 11-inch (M3)", "iPad (10th generation)"],
};
export function deviceTypeOf(r: IosRuntime, kind: IosCheckInput["device"]) {
  const list = (r.supportedDeviceTypes ?? []).filter((d) => d.productFamily.toLowerCase() === kind);
  return PREFERRED[kind].map((n) => list.find((d) => d.name === n)).find(Boolean) ?? list[0];
}

interface Found {
  status: IosStatus;
  developerDir?: string;
  axe?: string;
  runtime?: IosRuntime;
}

export interface IosOptions {
  dataDir: string;
  /** 取り込みが進んだ・終わったときの知らせ */
  onChange?(): void;
  run?: Runner;
  /** Xcode を探す場所（試験用） */
  xcodes?: () => string[];
  /** 操作の道具（AXe）を探す場所（試験用） */
  path?: (fresh: boolean) => Promise<string>;
  fetch?: typeof fetch;
  release?: typeof EXPO_GO;
  freeBytes?: () => number;
  limitSeconds?: number;
  waitSeconds?: number;
  /** 使い捨ての端末の置き場を作る場所（試験用） */
  tmp?: string;
}

const XCODE_HOW =
  "Apple の開発者向けのダウンロード（developer.apple.com/download）か App Store から Xcode を入れ、一度開いて使用許諾と初めの準備を済ませてください。";

export class IosSimulators implements IosHost {
  private readonly run: Runner;
  private readonly dir: string;
  private readonly release: typeof EXPO_GO;
  private readonly tmp: string;
  /** 順番待ちの最後尾 */
  private tail: Promise<void> = Promise.resolve();
  private readonly stopper = new AbortController();
  private downloading?: number;
  private downloadError?: string;
  private download$?: Promise<void>;
  private found?: { at: number; value: Promise<Found> };

  private path(fresh: boolean) {
    return (this.o.path ?? userPath)(fresh);
  }

  constructor(private readonly o: IosOptions) {
    this.run = o.run ?? osRun;
    this.dir = join(o.dataDir, "ios");
    this.release = o.release ?? EXPO_GO;
    this.tmp = o.tmp ?? ownTmpDir();
  }

  // ---------- 状態 ----------

  private get expoGoApp() {
    return join(this.dir, "expo-go", this.release.version, "Expo Go.app");
  }

  async status(fresh = false): Promise<IosStatus> {
    if (fresh) {
      this.found = undefined;
      await this.path(true);
    }
    return (await this.find()).status;
  }

  private async find(): Promise<Found> {
    // 画面からの問い合わせが続くため、Xcode などの確かめは少しの間使い回す
    if (!this.found || Date.now() - this.found.at > 10_000) this.found = { at: Date.now(), value: this.look() };
    const f = await this.found.value;
    const expoGo: IosPart = existsSync(join(this.expoGoApp, "Info.plist"))
      ? { ok: true, version: this.release.version }
      : { ok: false, problem: "まだ取っていません。" };
    const s = f.status;
    return {
      ...f,
      status: {
        ...s,
        expoGo,
        ready: s.xcode.ok && s.simulator.ok && s.axe.ok && expoGo.ok,
        ...(this.downloading !== undefined && { downloading: this.downloading }),
        ...(this.downloadError && { downloadError: this.downloadError }),
      },
    };
  }

  private async look(): Promise<Found> {
    const none = { ok: false };
    const status: IosStatus = {
      xcode: { ...none, problem: `Xcode が見つかりません。${XCODE_HOW}` },
      simulator: { ...none, problem: "Xcode を入れてから、iOS のシミュレーターを入れます。" },
      axe: { ...none, problem: "" },
      expoGo: none,
      ready: false,
      sdk: this.release.sdk,
      expoGoVersion: this.release.version,
      expoGoBytes: this.release.bytes,
      expoGoSource: this.release.source,
    };
    const out: Found = { status };
    out.developerDir = this.o.xcodes ? this.o.xcodes()[0] : await xcodeDeveloperDir();
    if (out.developerDir) {
      const env = { DEVELOPER_DIR: out.developerDir };
      const v = await this.run("/usr/bin/xcrun", ["xcodebuild", "-version"], { env, timeoutMs: 30_000 });
      if (v.ok) {
        status.xcode = { ok: true, version: v.out.split("\n")[0]?.replace(/^Xcode\s+/, "") ?? "" };
        const r = await this.run("/usr/bin/xcrun", ["simctl", "list", "runtimes", "-j"], { env, timeoutMs: 30_000 });
        out.runtime = r.ok ? latestIosRuntime(r.out) : undefined;
        status.simulator = out.runtime
          ? { ok: true, version: out.runtime.version }
          : {
              ok: false,
              problem:
                "iOS のシミュレーターが見つかりません。Xcode の設定の「Components」で、iOS（iOS Simulator）を入れてください。",
            };
      } else {
        status.xcode = { ok: false, problem: `Xcode はありますが動きません（${short(v.err, 200)}）。${XCODE_HOW}` };
        out.developerDir = undefined;
      }
    }
    const axe = (await this.path(false))
      .split(delimiter)
      .map((d) => join(d, "axe"))
      .find(executable);
    const how = "ターミナルで「brew install cameroncooke/axe/axe」を実行して入れてください。";
    if (axe) {
      const v = await this.run(axe, ["--version"], { timeoutMs: 15_000 });
      status.axe = v.ok
        ? { ok: true, version: v.out.split("\n")[0] ?? "" }
        : { ok: false, problem: `操作の道具（AXe）はありますが動きません。${how}` };
      if (v.ok) out.axe = axe;
    } else status.axe = { ok: false, problem: `操作の道具（AXe）が見つかりません。${how}` };
    return out;
  }

  // ---------- Expo Go ----------

  async download(): Promise<IosStatus> {
    if (!this.download$ && !existsSync(this.expoGoApp)) {
      this.downloadError = undefined;
      this.downloading = 0;
      this.download$ = this.fetchExpoGo()
        .catch((e) => {
          this.downloadError = e instanceof Error ? e.message : String(e);
        })
        .finally(() => {
          this.downloading = undefined;
          this.download$ = undefined;
          this.o.onChange?.();
        });
    }
    return this.status();
  }

  /** 決まった版を取り、大きさと照合値が合うことを確かめてから、開いて置く */
  private async fetchExpoGo() {
    const r = this.release;
    const base = join(this.dir, "expo-go");
    mkdirSync(base, { recursive: true, mode: 0o700 });
    const work = mkdtempSync(join(base, "new-"));
    try {
      const archive = join(work, "expo-go.tar.gz");
      const signal = AbortSignal.any([this.stopper.signal, AbortSignal.timeout(30 * 60_000)]);
      let res: Response;
      try {
        res = await (this.o.fetch ?? fetch)(r.url, { headers: { "user-agent": "AIDC" }, signal });
      } catch {
        throw new Error("Expo Go を取れませんでした。インターネットにつながっているか確認してください");
      }
      if (!res.ok || !res.body) throw new Error(`Expo Go を取れませんでした（${res.status}）`);
      const hash = createHash("sha256");
      const file = await open(archive, "w", 0o600);
      let size = 0;
      let told = 0;
      try {
        for await (const chunk of res.body) {
          size += chunk.length;
          if (size > r.bytes) break;
          hash.update(chunk);
          await file.writeFile(chunk);
          this.downloading = size / r.bytes;
          if (this.downloading - told >= 0.05) {
            told = this.downloading;
            this.o.onChange?.();
          }
        }
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOSPC") throw new Error("ディスクの空きが足りません");
        throw new Error("Expo Go の取り込みが途中で切れました。もう一度お試しください");
      } finally {
        await file.close();
      }
      if (size !== r.bytes || hash.digest("hex") !== r.sha256)
        throw new Error("取ったファイルが、公開されているものと一致しません。取り込みを中止しました");
      // 中身はそのままアプリのフォルダの中身になっている
      const app = join(work, "Expo Go.app");
      mkdirSync(app);
      const x = await this.run("/usr/bin/tar", ["-xzf", archive, "-C", app], { timeoutMs: 120_000 });
      if (!x.ok || !existsSync(join(app, "Info.plist"))) throw new Error("取った Expo Go を開けませんでした");
      const to = dirname(this.expoGoApp);
      rmSync(to, { recursive: true, force: true });
      mkdirSync(to, { recursive: true, mode: 0o700 });
      renameSync(app, this.expoGoApp);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }

  // ---------- 片付けと終了 ----------

  /** 前に動いていた AIDC が残した端末を消す（動いている AIDC のものには触れない） */
  async cleanLeftovers(alive: (pid: number) => boolean = pidAlive) {
    let names: string[] = [];
    try {
      names = readdirSync(this.tmp).filter((f) => f.startsWith(SET_PREFIX));
    } catch {
      return;
    }
    for (const name of names) {
      const pid = Number(/^aidc-ios-(\d+)-/.exec(name)?.[1]);
      if (!pid || alive(pid)) continue;
      const set = join(realpathSync(this.tmp), name);
      const { developerDir } = await this.find();
      if (developerDir) await this.removeSet(set, developerDir);
      else rmSync(set, { recursive: true, force: true });
    }
  }

  private async removeSet(set: string, developerDir: string) {
    const env = { DEVELOPER_DIR: developerDir };
    for (const a of [
      ["shutdown", "all"],
      ["delete", "all"],
    ])
      await this.run("/usr/bin/xcrun", ["simctl", "--set", set, ...a], { env, timeoutMs: 60_000 });
    rmSync(set, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }

  async stop() {
    this.stopper.abort();
    await this.tail;
    await this.download$;
  }

  // ---------- 確認 ----------

  async check(root: string, input: IosCheckInput, o: { ports: number[]; signal?: AbortSignal }) {
    const found = await this.find();
    const missing = missingText(found.status);
    if (missing) throw new IosInputError(missing);
    const signal = AbortSignal.any([this.stopper.signal, ...(o.signal ? [o.signal] : [])]);
    return this.exclusive(signal, () => this.checkNow(root, input, { ...o, signal, found }));
  }

  /** 1台ずつ動かす。待つ時間に上限を付け、超えたら始めずに返す */
  private async exclusive<T>(signal: AbortSignal, job: () => Promise<T>): Promise<T> {
    const before = this.tail;
    let release = () => {};
    const mine = new Promise<void>((r) => {
      release = r;
    });
    this.tail = before.then(() => mine);
    const seconds = this.o.waitSeconds ?? IOS_WAIT_SECONDS;
    const limit = new AbortController();
    const turn = await Promise.race([
      before.then(() => "ok" as const),
      sleep(seconds * 1000, AbortSignal.any([signal, limit.signal])).then(() => "late" as const),
    ]);
    limit.abort();
    try {
      if (signal.aborted) throw new IosInputError("作業が止められたため、iOS での確認をやめました");
      if (turn === "late")
        throw new IosInputError(
          `ほかの社員がシミュレーターを使っていて、${seconds}秒待っても空きませんでした。ほかの作業を進めてから、もう一度呼んでください`,
        );
      return await job();
    } finally {
      release();
    }
  }

  private async checkNow(
    root: string,
    input: IosCheckInput,
    o: { ports: number[]; signal: AbortSignal; found: Found },
  ): Promise<IosCheckResult> {
    const limit = this.o.limitSeconds ?? IOS_LIMIT_SECONDS;
    const timer = new AbortController();
    const t = setTimeout(() => timer.abort(), limit * 1000);
    const signal = AbortSignal.any([o.signal, timer.signal]);
    const res: IosCheckResult = {
      device: "",
      ios: o.found.runtime?.version ?? "",
      opened: false,
      steps: [],
      console: [],
      errors: [],
      shots: [],
      timedOut: false,
    };
    let sim: GuardedSim | undefined;
    const app: { logs?: MetroLogs } = {};
    try {
      const port = await metroPort(input.port, o.ports, signal);
      if (input.server !== undefined && (input.server === port || !o.ports.includes(input.server)))
        throw new IosInputError(
          `server のポート ${input.server} は、あなたの作業で動いているアプリの相手のサーバーではありません（いま動いているもの：${o.ports.join("、")}。Metro は ${port}）`,
        );
      const problem = await prepareBundle(port, this.release.sdk, signal);
      if (problem) {
        res.errors.push(problem);
        res.steps.push("アプリのコードをまとめられなかったため、端末は起動していません");
        return res;
      }
      const free = this.o.freeBytes?.() ?? freeBytes(this.tmp);
      if (free < MIN_FREE_BYTES)
        throw new IosInputError(
          `この Mac の空き容量が足りません（空き ${gb(free)}GB、始めるには ${gb(MIN_FREE_BYTES)}GB）。部長に報告してください`,
        );
      sim = await this.boot(input, port, o.found, signal);
      res.device = sim.name;
      await this.open(sim, port, input, res, app, signal);
      for (const [i, st] of input.steps.entries()) {
        if (signal.aborted) break;
        await this.step(sim, root, st, `${i + 1}.`, res, signal);
      }
      await sim.verify(signal);
      if (!(await sim.appRunning())) res.errors.push("確認の間に、アプリが終了しました（落ちたとみられます）");
    } catch (e) {
      if (!signal.aborted) {
        if (e instanceof IosInputError) throw e;
        res.steps.push(`止まりました：${short((e as Error).message, 500)}`);
      }
    } finally {
      clearTimeout(t);
      const logs = app.logs?.close();
      if (logs) {
        res.console.push(...logs.console);
        res.errors.push(...logs.errors);
      }
      await sim?.close();
    }
    if (timer.signal.aborted) {
      res.timedOut = true;
      res.steps.push(`時間の上限（${limit}秒）を超えたので止めました`);
    } else if (o.signal.aborted) throw new IosInputError("作業が止められたため、iOS での確認をやめました");
    return res;
  }

  /** サンドボックスの部品を作る（Xcode の版ごとに1回） */
  private async guardParts(xcode: string, env: Record<string, string>): Promise<string> {
    const dir = join(this.dir, `guard-${guardKey(xcode)}`);
    if (existsSync(join(dir, "done"))) return dir;
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const build = async (name: string, source: string, args: string[]) => {
      const c = join(dir, `${name}.c`);
      writeFileSync(c, source);
      const r = await this.run("/usr/bin/xcrun", [...args, c], { env, timeoutMs: 120_000 });
      if (!r.ok) throw new Error(`シミュレーターを閉じ込める部品を作れませんでした：${short(r.err, 300)}`);
    };
    await build("guard", GUARD_C, [
      ...["-sdk", "iphonesimulator", "clang", "-arch", "arm64", "-mios-simulator-version-min=16.4", "-dynamiclib"],
      ...["-o", join(dir, "guard.dylib")],
    ]);
    await build("compile", COMPILE_C, ["-sdk", "macosx", "clang", "-o", join(dir, "compile")]);
    await build("check", CHECK_C, ["-sdk", "macosx", "clang", "-o", join(dir, "check")]);
    writeFileSync(join(dir, "done"), "");
    return dir;
  }

  /** 専用の置き場に、中のすべてのプロセスへサンドボックスをかけた端末を起動し、サンドボックスの外のプロセスが無いことを確かめる */
  private async boot(input: IosCheckInput, port: number, f: Found, signal: AbortSignal): Promise<GuardedSim> {
    const developerDir = f.developerDir as string;
    const env = { DEVELOPER_DIR: developerDir };
    const type = f.runtime && deviceTypeOf(f.runtime, input.device);
    if (!f.runtime || !type)
      throw new IosInputError(`シミュレーターに ${input.device === "ipad" ? "iPad" : "iPhone"} の端末がありません`);
    const parts = await this.guardParts(f.status.xcode.version ?? "", env);
    // サンドボックスの中からは読めないはずのファイル。読めなければ、サンドボックスがかかっていると分かる（中身に意味はない）
    const canary = join(realpathSync(this.dir), "canary");
    writeFileSync(canary, "aidc", { mode: 0o600 });
    const set = realpathSync(mkdtempSync(join(this.tmp, `${SET_PREFIX}${process.pid}-`)));
    const sim = new GuardedSim(this.run, {
      ...{ set, env, canary, name: type.name, axe: f.axe as string, check: join(parts, "check") },
      remove: () => this.removeSet(set, developerDir),
    });
    try {
      const inner = join(set, "guard");
      mkdirSync(inner);
      copyFileSync(join(parts, "guard.dylib"), join(inner, "guard.dylib"));
      const profile = join(inner, "guard.sb");
      const dataDir = realpathSync(this.o.dataDir);
      writeFileSync(
        profile,
        guardProfile({ set, dataDir, ports: input.server === undefined ? [port] : [port, input.server] }),
      );
      const bin = join(inner, "guard.bin");
      const c = await this.run(join(parts, "compile"), [profile, bin], { timeoutMs: 20_000, signal });
      if (!c.ok) throw new Error(`シミュレーターのサンドボックスを用意できませんでした：${short(c.err, 300)}`);
      // 端末の中の WebKit などのプロセスは別の道すじで始まるため、__XPC_ を付けた値も渡す
      const guard = {
        AIDC_GUARD: bin,
        AIDC_GUARD_CANARY: canary,
        DYLD_INSERT_LIBRARIES: join(inner, "guard.dylib"),
      };
      await sim.start({
        type: type.identifier,
        runtime: f.runtime.identifier,
        signal,
        child: Object.fromEntries(
          Object.entries(guard).flatMap(([k, v]) => [
            [`SIMCTL_CHILD_${k}`, v],
            [`SIMCTL_CHILD___XPC_${k}`, v],
          ]),
        ),
      });
      await sim.verify(signal);
      return sim;
    } catch (e) {
      await sim.close();
      throw e;
    }
  }

  /** Expo Go を入れて、その社員の Metro のアプリを開く */
  private async open(
    sim: GuardedSim,
    port: number,
    input: IosCheckInput,
    res: IosCheckResult,
    app: { logs?: MetroLogs },
    signal: AbortSignal,
  ) {
    // サンドボックスの中の端末はデータ領域を読めないため、端末の置き場に写してから入れる（-c：容量を使わない写し）
    const staged = join(sim.set, "Expo Go.app");
    const copy = await this.run("/bin/cp", ["-cR", this.expoGoApp, staged], { signal });
    if (!copy.ok) await this.must(this.run("/bin/cp", ["-R", this.expoGoApp, staged], { signal }), "Expo Go の用意");
    await this.must(sim.ctl(["install", sim.udid, staged], { timeoutMs: 120_000, signal }), "Expo Go の導入");
    await sim.ctl(["ui", sim.udid, "appearance", input.appearance], { signal });
    await sim.verify(signal);
    const flags = ["onboarding", "fab", "auto_launch"].map((x) => `__expo_disable_${x}=1`).join("&");
    // 相手のサーバーの住所は、実機のプレビューと同じ形で渡す（Q122 (13) の (g)）
    const to = input.server === undefined ? "" : appAddress(`http://127.0.0.1:${input.server}`);
    await this.must(
      sim.ctl(["openurl", sim.udid, `exp://127.0.0.1:${port}?${flags}${to}`], { signal }),
      "アプリを開く操作",
    );
    const until = Date.now() + 60_000;
    while (Date.now() < until && !signal.aborted) {
      app.logs ??= await MetroLogs.connect(port);
      const ui = await sim.elements(signal).catch(() => undefined);
      // 「"Expo Go"で開きますか?」の確かめは、AIDC が開くと決めたものなので押す
      const ok =
        ui && ["開く", "Open"].map((x) => ui.list.find((e) => e.type === "Button" && e.label === x)).find(Boolean);
      const asking = ui?.list.some((e) => /Expo Go/.test(e.label) && /開きますか|Open/.test(e.label));
      if (ok && asking) await sim.tap(ok.x + ok.width / 2, ok.y + ok.height / 2, undefined, signal);
      else if (app.logs && ui?.list.length) {
        res.opened = true;
        break;
      }
      // 止まったまま操作を続けても何も確かめられないので、ここでやめて立て直してもらう
      if (await metroGone(port, signal))
        throw new IosInputError(
          "確認の途中で、あなたの Metro が止まりました。Bash の run_in_background に timeout: 7200000 を付けて立て直し（付けないと10分で止められます）、もう一度呼んでください",
        );
      await sleep(700, signal);
    }
    if (signal.aborted) return;
    if (!res.opened) res.steps.push("アプリの画面が出るのを60秒待ちましたが、確認できませんでした");
    else res.steps.push(`開いた：http://127.0.0.1:${port} のアプリ（${sim.name}）`);
    if (input.orientation === "landscape")
      res.steps.push(
        (await sim.turn(signal))
          ? "横向きにした"
          : "横向きになりませんでした（app.json の orientation が portrait だと、iPhone では横向きになりません。default にします）",
      );
    await sleep(1000, signal);
  }

  private async must(p: Promise<RunResult>, what: string) {
    const r = await p;
    if (!r.ok) throw new Error(`${what}に失敗しました：${short(r.err, 300)}`);
  }

  private async step(sim: GuardedSim, root: string, st: IosStep, n: string, res: IosCheckResult, signal: AbortSignal) {
    const say = (ok: string, r: RunResult = { ok: true, out: "", err: "" }) =>
      res.steps.push(`${n} ${r.ok ? ok : `できませんでした：${short(r.err, 300)}`}`);
    if ("wait" in st) {
      await sleep(st.wait * 1000, signal);
      say(`${st.wait}秒待った`);
    } else if ("tap" in st) {
      if (typeof st.tap !== "string") {
        const [x, y] = st.tap;
        say(`(${x}, ${y}) を押した`, await sim.tap(x, y, st.hold, signal));
      } else {
        const name = st.tap;
        let hit: IosElement | undefined;
        let screen = { width: 0, height: 0 };
        for (let t = Date.now() + 5_000; !hit && Date.now() < t && !signal.aborted; ) {
          const ui = await sim.elements(signal);
          screen = ui.screen;
          hit = findElement(ui.list, name);
          if (!hit) await sleep(500, signal);
        }
        if (!hit) {
          say(`「${name}」が見つかりません（5秒待ちました。elements で画面の要素を確認してください）`);
          return;
        }
        const [x, y] = [hit.x + hit.width / 2, hit.y + hit.height / 2];
        if (x < 0 || y < 0 || x > screen.width || y > screen.height) {
          say(`「${name}」は画面の外にあります（${Math.round(x)}, ${Math.round(y)}）。scroll してから押してください`);
          return;
        }
        say(`「${name}」を押した`, await sim.tap(x, y, st.hold, signal));
      }
      await sleep(600, signal);
    } else if ("type" in st) {
      say(`「${short(st.type, 60)}」を入れた`, await sim.paste(st.type, signal));
      await sleep(600, signal);
    } else if ("key" in st) {
      const [key, modifier] = KEYS[st.key];
      const args = modifier
        ? ["key-combo", "--modifiers", String(modifier), "--key", String(key)]
        : ["key", String(key)];
      say(`キー ${st.key}`, await sim.axe(args, { signal }));
      await sleep(400, signal);
    } else if ("scroll" in st) {
      const { width, height } = (await sim.elements(signal)).screen;
      const at = {
        down: [0.5, 0.7, 0.5, 0.3],
        up: [0.5, 0.3, 0.5, 0.7],
        right: [0.8, 0.5, 0.2, 0.5],
        left: [0.2, 0.5, 0.8, 0.5],
      };
      const [x1, y1, x2, y2] = at[st.scroll] as [number, number, number, number];
      const r = await sim.swipe([x1 * width, y1 * height], [x2 * width, y2 * height], signal);
      say(`${{ down: "下", up: "上", left: "左", right: "右" }[st.scroll]}の続きを見るようスクロールした`, r);
      await sleep(800, signal);
    } else if ("screenshot" in st) {
      const r = await sim.screenshot(signal);
      if (!r.ok) return void say("", r);
      const { path, rel } = shotFile(root, IOS_SHOT_DIR, st.screenshot);
      writeFileSync(path, readFileSync(r.file));
      res.shots.push(rel);
      say(`スクリーンショットを ${rel} に置いた`);
    } else {
      const { screen, list } = await sim.elements(signal);
      const rows = list.slice(0, MAX_ELEMENTS).map((e) => {
        const names = [
          e.label && `「${short(e.label, 120)}」`,
          e.value && `値「${short(e.value, 120)}」`,
          e.id && e.id !== e.label && `testID ${short(e.id, 60)}`,
          !e.enabled && "押せない",
        ].filter(Boolean);
        return `    ${e.type} ${names.join(" ")} (${e.x}, ${e.y}) ${e.width}×${e.height}`;
      });
      if (list.length > MAX_ELEMENTS) rows.push(`    （ほか ${list.length - MAX_ELEMENTS}個は省略）`);
      say([`画面の要素（画面は ${screen.width}×${screen.height}。左上からの位置と大きさ）`, ...rows].join("\n"));
    }
  }
}

// ---------- 細かな道具 ----------

const gb = (n: number) => (n / 1024 ** 3).toFixed(1);
const freeBytes = (dir: string) => {
  const s = statfsSync(dir);
  return s.bavail * s.bsize;
};
export const pidAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** 足りないものを、社員から部長に伝えられる形にする。そろっていれば undefined */
export function missingText(s: IosStatus): string | undefined {
  if (s.ready) return undefined;
  const list = [
    !s.xcode.ok && `Xcode（${s.xcode.problem}）`,
    s.xcode.ok && !s.simulator.ok && `iOS のシミュレーター（${s.simulator.problem}）`,
    !s.axe.ok && `操作の道具 AXe（${s.axe.problem}）`,
    !s.expoGo.ok && "Expo Go（CEOが PC の 設定 › ツール の「iOS シミュレーター」で取ります）",
  ].filter(Boolean);
  return `iOS での確認に要るものが足りません：${list.join("、")}。report_blocker で部長に知らせてください`;
}

/** 結果を、AIに返す文章にする */
export function iosResultText(r: IosCheckResult): string {
  const list = (title: string, xs: string[]) => [`【${title}】${xs.length}件`, ...xs.map((x) => `- ${x}`)].join("\n");
  return [
    r.device && `【端末】${r.device}（iOS ${r.ios}。画面を出さずに起動し、確認が終わったので消しました）`,
    "【手順】",
    ...r.steps.map((x) => `- ${x}`),
    list("アプリのエラー", r.errors),
    list("アプリの記録（エラー以外）", r.console),
    r.shots.length
      ? `【スクリーンショット】${r.shots.join("、")}（作業フォルダの中。Read で見られます。成果物にするときは submit_report の files に入れます）`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}

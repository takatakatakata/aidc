import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// iOS での確認（Q119）の、サンドボックスをかけた使い捨ての端末の操作。端末の操作には simctl と AXe を使う

export interface RunResult {
  ok: boolean;
  out: string;
  err: string;
}
export type Runner = (
  cmd: string,
  args: string[],
  o?: { timeoutMs?: number; env?: Record<string, string>; input?: string; signal?: AbortSignal },
) => Promise<RunResult>;

export const osRun: Runner = (cmd, args, o = {}) =>
  new Promise((done) => {
    const child = execFile(
      cmd,
      args,
      {
        env: { ...process.env, ...o.env },
        cwd: "/",
        timeout: o.timeoutMs ?? 60_000,
        killSignal: "SIGKILL",
        maxBuffer: 64 * 1024 ** 2,
        signal: o.signal,
      },
      (e, stdout, stderr) =>
        done({ ok: !e, out: String(stdout).trim(), err: String(stderr).trim() || (e ? e.message : "") }),
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(o.input ?? "");
  });

export const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((done) => {
    if (signal?.aborted) return done();
    const end = () => {
      clearTimeout(t);
      signal?.removeEventListener("abort", end);
      done();
    };
    const t = setTimeout(end, ms);
    signal?.addEventListener("abort", end);
  });
export const short = (s: string, n = 2000) => (s.length > n ? `${s.slice(0, n)}…（省略）` : s);

/** 画面の要素（AXe の describe-ui の1つ） */
export interface IosElement {
  type: string;
  label: string;
  value: string;
  id: string;
  enabled: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** describe-ui の結果から、名前のある要素と画面の大きさを取り出す（入れ子で同じものは1つにする） */
export function elementsOf(json: string): { screen: { width: number; height: number }; list: IosElement[] } {
  const roots = JSON.parse(json) as unknown;
  const list: IosElement[] = [];
  const seen = new Set<string>();
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
  let screen = { width: 0, height: 0 };
  const visit = (n: Record<string, unknown>) => {
    const f = (n.frame ?? {}) as Record<string, number>;
    const e: IosElement = {
      type: text(n.type) || "Element",
      label: text(n.AXLabel),
      value: text(n.AXValue),
      id: text(n.AXUniqueId),
      enabled: n.enabled !== false,
      x: Math.round(f.x ?? 0),
      y: Math.round(f.y ?? 0),
      width: Math.round(f.width ?? 0),
      height: Math.round(f.height ?? 0),
    };
    if (e.type === "Application") {
      if (e.width * e.height > screen.width * screen.height) screen = { width: e.width, height: e.height };
    } else if (e.label || e.value || e.id || e.type === "TextField") {
      const key = [e.label || e.value, e.x, e.y, e.width, e.height].join("|");
      if (!seen.has(key)) {
        seen.add(key);
        list.push(e);
      }
    }
    for (const c of Array.isArray(n.children) ? n.children : []) visit(c as Record<string, unknown>);
  };
  for (const n of Array.isArray(roots) ? roots : [roots]) if (n && typeof n === "object") visit(n as never);
  return { screen, list };
}

/** 名前（表示の文字、accessibilityLabel、testID）で要素を探す。見つからなければ値で探す */
export function findElement(list: IosElement[], name: string): IosElement | undefined {
  for (const by of [
    (e: IosElement) => e.label === name || e.id === name,
    (e: IosElement) => e.value === name,
    (e: IosElement) => e.label.replace(/\s+/g, "") === name.replace(/\s+/g, ""),
  ]) {
    const hit = list.filter(by);
    if (hit.length) return hit.find((e) => e.enabled && e.width > 0) ?? hit[0];
  }
  return undefined;
}

// ---------- サンドボックスをかけた端末 ----------

export class GuardedSim {
  udid = "";
  readonly set: string;
  readonly name: string;
  private closed?: Promise<void>;
  private screen = { width: 0, height: 0 };
  /** 操作の道具が、端末を縦向きとみなしているか（横向きにしたときに調べる） */
  private upright?: boolean;

  constructor(
    private readonly run: Runner,
    private readonly p: {
      set: string;
      env: Record<string, string>;
      canary: string;
      name: string;
      axe: string;
      check: string;
      remove(): Promise<void>;
    },
  ) {
    this.set = p.set;
    this.name = p.name;
  }

  ctl(args: string[], o: Parameters<Runner>[2] = {}) {
    return this.run("/usr/bin/xcrun", ["simctl", "--set", this.set, ...args], {
      ...o,
      env: { ...this.p.env, ...o.env },
    });
  }

  axe(args: string[], o: Parameters<Runner>[2] = {}) {
    return this.run(this.p.axe, [...args, "--udid", this.udid, "--device-set", this.set], {
      timeoutMs: 30_000,
      ...o,
      env: { ...this.p.env, ...o.env },
    });
  }

  async start(o: { type: string; runtime: string; child: Record<string, string>; signal: AbortSignal }) {
    const { signal } = o;
    const made = await this.ctl(["create", "AIDC", o.type, o.runtime], { signal });
    if (!made.ok || !/^[0-9A-F-]{36}$/i.test(made.out))
      throw new Error(`シミュレーターの端末を作れませんでした：${short(made.err || made.out, 300)}`);
    this.udid = made.out;
    // 言葉は日本語、キーボードは英語にする（日本語のキーボードだと、英数字の入力が変換の途中になる）
    const prefs = join(this.set, this.udid, "data", "Library", "Preferences");
    mkdirSync(prefs, { recursive: true });
    writeFileSync(
      join(prefs, ".GlobalPreferences.plist"),
      `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>AppleLanguages</key><array><string>ja-JP</string></array><key>AppleLocale</key><string>ja_JP</string><key>AppleKeyboards</key><array><string>en_US@sw=QWERTY;hw=Automatic</string></array></dict></plist>`,
    );
    const boot = await this.ctl(["boot", this.udid], { env: o.child, timeoutMs: 120_000, signal });
    if (!boot.ok) throw new Error(`シミュレーターを起動できませんでした：${short(boot.err, 300)}`);
    const up = await this.ctl(["bootstatus", this.udid], { timeoutMs: 120_000, signal });
    if (!up.ok) throw new Error(`シミュレーターの起動が終わりませんでした：${short(up.err, 300)}`);
  }

  /** 端末の中のプロセス（launchd_sim から生まれたもの） */
  private async processes(): Promise<{ pid: string; args: string }[]> {
    const ps = await this.run("/bin/ps", ["-axo", "pid=,ppid=,args="]);
    const rows = ps.out
      .split("\n")
      .map((l) => /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(l))
      .filter((m) => m !== null)
      .map((m) => ({ pid: m[1] as string, ppid: m[2] as string, args: m[3] as string }));
    const parents = new Set(
      rows.filter((r) => /launchd_sim\s/.test(r.args) && r.args.includes(this.udid)).map((r) => r.pid),
    );
    const mine = new Map<string, string>();
    for (let grown = true; grown; ) {
      grown = false;
      for (const r of rows)
        if (!mine.has(r.pid) && (parents.has(r.ppid) || mine.has(r.ppid))) {
          mine.set(r.pid, r.args);
          grown = true;
        }
    }
    return [...mine].map(([pid, args]) => ({ pid, args }));
  }

  /**
   * 中のすべてのプロセスにサンドボックスがかかっていることを、Mac の側から確かめる。確かめられなければ例外にする。
   * 起動役（xpcproxy_sim。Apple のもので、アプリのコードは動かさない）は、サービスに入れ替わるまでサンドボックスの外に見え、
   * 入れ替わるとサンドボックスがかかる。少し待っても起動役だけが残っていれば、通してよいとみなす。
   * 起動役のほかにサンドボックスの外のものが続けて見えたら、すぐに止める
   */
  async verify(signal: AbortSignal) {
    let before = new Set<string>();
    const started = Date.now();
    while (!signal.aborted) {
      const list = await this.processes();
      const r = await this.run(this.p.check, [this.p.canary, ...list.map((p) => p.pid)], { timeoutMs: 20_000, signal });
      const guarded = new Set(
        r.out
          .split("\n")
          .map((l) => l.split(" "))
          .filter(([, any, read]) => any === "1" && read === "1")
          .map(([pid]) => pid),
      );
      const out = list.filter((p) => !guarded.has(p.pid));
      // ふつう200前後のプロセスが動く。見つからないときは、調べ方が合っていないとみて開かない
      const seen = r.ok && list.length >= 5;
      if (seen && out.length === 0) return;
      const left = out.filter((p) => !/^(\S*\/)?xpcproxy_sim\b/.test(p.args)).map((p) => p.pid);
      if (left.some((pid) => before.has(pid)))
        throw new Error("シミュレーターの中にサンドボックスのかかっていないプロセスがあるため、止めました");
      before = new Set(left);
      const waited = Date.now() - started;
      if (seen && left.length === 0 && waited > 5_000) return;
      if (waited > 20_000)
        throw new Error("シミュレーターのサンドボックスを確かめられなかったため、アプリを開かずに止めました");
      await sleep(400, signal);
    }
  }

  async appRunning() {
    return (await this.processes()).some((p) => p.args.includes("/Expo Go.app/"));
  }

  /** 画面の要素と大きさ（大きさは、いまの向きでの値） */
  async elements(signal: AbortSignal) {
    const r = await this.axe(["describe-ui"], { signal });
    if (!r.ok) throw new Error(`画面の要素を読めませんでした：${short(r.err, 300)}`);
    const ui = elementsOf(r.out);
    this.screen = ui.screen;
    return ui;
  }

  get landscape() {
    return this.screen.width > this.screen.height;
  }

  /** 横向きにする。操作の道具が「向きが変わらない」と返しても変わっていることがあるため、画面の大きさで確かめる */
  async turn(signal: AbortSignal): Promise<boolean> {
    await this.axe(["rotate", "right", "--timeout", "3"], { signal });
    for (let i = 0; i < 6 && !signal.aborted; i++) {
      await this.elements(signal);
      if (this.landscape) return true;
      await sleep(500, signal);
    }
    return false;
  }

  /**
   * 操作の道具に渡す位置。画面を出さずに動かす端末では、道具は横向きでも縦向きのままとみなすため、
   * 横向きの画面の位置を、縦向きの位置に直す
   */
  private async point(x: number, y: number, signal: AbortSignal): Promise<[string, string]> {
    if (!this.screen.width) await this.elements(signal);
    if (this.landscape) {
      this.upright ??= /\bportrait\b/.test((await this.axe(["displays"], { signal })).out);
      if (this.upright) return [String(Math.round(this.screen.height - y)), String(Math.round(x))];
    }
    return [String(Math.round(x)), String(Math.round(y))];
  }

  async tap(x: number, y: number, hold: number | undefined, signal: AbortSignal) {
    const [px, py] = await this.point(x, y, signal);
    return this.axe(["tap", "-x", px, "-y", py, ...(hold ? ["--hold", String(hold)] : [])], { signal });
  }

  async swipe(from: [number, number], to: [number, number], signal: AbortSignal) {
    const [x1, y1] = await this.point(...from, signal);
    const [x2, y2] = await this.point(...to, signal);
    return this.axe(["swipe", "--start-x", x1, "--start-y", y1, "--end-x", x2, "--end-y", y2, "--duration", "0.5"], {
      signal,
    });
  }

  /** 画面の写しを撮る。横向きの画面は縦向きのまま写るため、見えるとおりの向きに直す */
  async screenshot(signal: AbortSignal): Promise<RunResult & { file: string }> {
    const file = join(this.set, "shot.png");
    const r = await this.ctl(["io", this.udid, "screenshot", file], { signal });
    if (r.ok) {
      await this.elements(signal).catch(() => undefined);
      const head = readFileSync(file).subarray(16, 24);
      if (this.landscape && head.readUInt32BE(0) < head.readUInt32BE(4))
        await this.run("/usr/bin/sips", ["-r", "270", file], { signal });
    }
    return { ...r, file };
  }

  /** 文字はすべて貼り付けで入れる（操作の道具は、端末のキーボードに無い文字を打てない） */
  async paste(text: string, signal: AbortSignal) {
    const c = await this.ctl(["pbcopy", this.udid], { input: text, env: { LANG: "ja_JP.UTF-8" }, signal });
    return c.ok ? this.axe(["key-combo", "--modifiers", "227", "--key", "25"], { signal }) : c;
  }

  close() {
    this.closed ??= this.p.remove();
    return this.closed;
  }
}

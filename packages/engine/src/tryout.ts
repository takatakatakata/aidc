import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Launch, LaunchDevice, TryInfo, TrySession } from "@aidc/shared";
import { serveFolder } from "./browser.ts";
import { decide, postCeoMessage } from "./commands.ts";
import { killInside, realNode, runFenced } from "./fence.ts";
import { pidAlive } from "./ios.ts";
import { checkIosLaunch, IphoneError } from "./iphone.ts";
import { addHistory, type Ctx, ceoId, workspaceDir } from "./ops.ts";
import { ACTIVE_PHASES, latestRun, projectRow } from "./queries.ts";
import { ownTmpDir } from "./temp.ts";
import { openShelf, type RemoteShelf, type TryGate, type TryRelay } from "./try-remote.ts";
import { type AppServer, relayTo, startServer, TryError } from "./try-server.ts";
import { all, newId, OperationError, one, run, STALE_MESSAGE } from "./util.ts";

// プレビュー（Q122）。CEO が、社員の作ったアプリをプロジェクトの画面から動かして触る。
// 成果の写しを作り、AIDC がかけるサンドボックス（fence.ts）の中で組み立て、できたファイルだけをこの Mac の中だけの住所で配る。
// 開くのは apps/desktop の分けた窓。組み立てのあとは、社員の作ったコードは窓の中だけで動く

/**
 * 写しの置き場の名前（Mac の一時フォルダの中。後ろに AIDC のプロセスの番号が付く。残っていれば次の起動で消す）。
 * 利用者のフォルダの下には置かない。Vite や Expo は設定ファイルを上のフォルダへたどって探し、有るのにサンドボックスで読めない
 * ファイル（ホームフォルダの package.json など）に当たると、組み立てをやめてしまう（段階Aの終わりの確認で見つけた）
 */
export const TRYOUT_PREFIX = "aidc-try-";
/** 触らないときに止めるまで */
export const TRY_IDLE_MS = 30 * 60_000;
/** iPhone・iPad のアプリがつながっている間、触っていなくても動かし続ける上限（アプリの中で触ったかは、AIDC に分からない） */
export const TRY_APP_MS = 2 * 60 * 60_000;
/** 組み立ての時間の上限（道具の返事を待つ時間の中に収める） */
export const TRY_BUILD_MS = 4 * 60_000;
/** 部長が添えた動かし方をまとめて確かめる時間の上限（engine の TOOL_TIMEOUT_MS より短くする） */
const CHECK_MS = 5 * 60_000;
/** 始めるのに要る空き容量 */
const FREE_BYTES = 1_000_000_000;
/** CEO が送った画面の写しの置き場（作業場所からの相対） */
export const CEO_SHOT_DIR = join(".aidc", "CEOの写し");
/** 見分けるときに中を見ないフォルダ */
const SKIP = new Set(["node_modules", "dist", "build", "out", "browser-check", "ios-check", "参考資料", "Pods"]);
/** 写しに含めない、一番上のもの（AIDC と git の持ち物） */
const LEAVE = new Set([".git", ".aidc", ".aidc-cache"]);
const DEVICES: LaunchDevice[] = ["iphone", "ipad", "pc"];

export { TryError };

/** 組み立てとサーバーで、外へつなごうとしたり、ホームフォルダに書こうとしたりさせない */
const quiet = (work: string) => ({
  EXPO_OFFLINE: "1",
  EXPO_NO_TELEMETRY: "1",
  __UNSAFE_EXPO_HOME_DIRECTORY: join(work, "home", "expo"),
  npm_config_cache: join(work, "tmp", "npm"),
});
/** 成果から見分けるときに、サーバーが要るとみなす部品 */
const SERVER_LIBS = ["next", "express", "fastify", "hono", "koa", "@nestjs/core", "ws", "socket.io"];
/** iPhone 用に組み立てたものを置くフォルダの名前（写しの中） */
const IOS_OUT = "aidc-ios";

const inside = (root: string, p: string) => {
  const r = relative(root, p);
  return r === "" || (!r.startsWith("..") && !isAbsolute(r));
};

/** 動かし方の入力を確かめ、そろえる */
export function normalizeLaunch(v: unknown): Launch {
  const o = (v ?? {}) as Record<string, unknown>;
  const s = (k: string) => (typeof o[k] === "string" ? (o[k] as string).trim() : "");
  const rel = (k: string) => {
    const p = s(k) || ".";
    if (isAbsolute(p) || p.split(/[/\\]/).includes(".."))
      throw new TryError(`${k} は、作業フォルダからの相対の場所で書いてください：${p}`);
    return p.replace(/^\.\//, "").replace(/\/+$/, "") || ".";
  };
  const title = s("title");
  if (!title) throw new TryError("title（アプリの名前）を書いてください");
  if (o.kind === "ios") {
    const folder = rel("folder");
    if (!folder.endsWith(".xcodeproj") && !folder.endsWith(".app"))
      throw new TryError(
        "種類 ios では、folder に Xcode のプロジェクト（.xcodeproj）の場所を書いてください（例：ios/Game.xcodeproj）",
      );
    if (s("server")) throw new TryError("種類 ios では server を書きません");
    if (s("command"))
      throw new TryError("種類 ios では command を書きません（ビルドは「iPhone にインストール」で AIDC が行います）");
    return {
      title: title.slice(0, 80),
      folder,
      command: "",
      output: ".",
      device: "iphone",
      from: "manager",
      kind: "ios",
    };
  }
  const command = s("command");
  if (command.length > 500 || /[\n\r]/.test(command)) throw new TryError("command は1行で書いてください");
  const device = DEVICES.includes(o.device as LaunchDevice) ? (o.device as LaunchDevice) : "pc";
  const server = s("server");
  if (server.length > 500 || /[\n\r]/.test(server)) throw new TryError("server は1行で書いてください");
  // 画面もサーバーが配るため、できたものの場所は要らない
  if (server)
    return {
      title: title.slice(0, 80),
      folder: rel("folder"),
      command,
      output: ".",
      device,
      from: "manager",
      server,
    };
  const output = rel("output");
  if (command && output === ".")
    throw new TryError("output（ビルドしたものが入るフォルダ。例：dist）を、folder からの相対で書いてください");
  return { title: title.slice(0, 80), folder: rel("folder"), command, output, device, from: "manager" };
}

const readJson = (p: string): Record<string, unknown> => {
  try {
    const v = JSON.parse(readFileSync(p, "utf8")) as unknown;
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};
const names = (v: unknown) => (v && typeof v === "object" ? Object.keys(v) : []);

/** 成果から動かし方を見分ける。見分けられなければ理由（note） */
export function findLaunches(root: string): { launches: Launch[]; note: string | null } {
  const built: Launch[] = [];
  const pages: (Launch & { depth: number })[] = [];
  let note: string | null = null;
  const visit = (dir: string, depth: number) => {
    let entries: string[];
    try {
      entries = readdirSync(dir, { withFileTypes: true })
        .filter((e) => !e.isSymbolicLink())
        .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
    } catch {
      return;
    }
    const folder = relative(root, dir) || ".";
    if (entries.includes("package.json")) {
      const pkg = readJson(join(dir, "package.json"));
      const deps = new Set([...names(pkg.dependencies), ...names(pkg.devDependencies)]);
      const scripts = new Set(names(pkg.scripts));
      const title = typeof pkg.name === "string" && pkg.name ? pkg.name : basename(dir);
      const base = { folder, from: "found" as const };
      if (deps.has("expo")) {
        const expo = readJson(join(dir, "app.json")).expo as { name?: unknown } | undefined;
        const name = typeof expo?.name === "string" && expo.name ? expo.name : title;
        if (deps.has("react-native-web") && deps.has("react-dom"))
          built.push({
            ...base,
            title: name,
            command: "npx expo export --platform web --output-dir dist",
            output: "dist",
            device: "iphone",
          });
        else
          note = `「${name}」は Expo のアプリですが、Web 版の部品（react-native-web と react-dom）が入っていないため、ここでは動かせません`;
        return;
      }
      const server = SERVER_LIBS.find((d) => deps.has(d));
      // 動かすときに使う部品に入っていて、始めるコマンドもあるときだけ（開発の道具として入っているものと取り違えない）
      if (scripts.has("start") && SERVER_LIBS.some((d) => names(pkg.dependencies).includes(d))) {
        built.push({
          ...base,
          title,
          command: scripts.has("build") ? "npm run build" : "",
          output: ".",
          device: "pc",
          server: "npm start",
        });
        return;
      }
      if (scripts.has("build") && (deps.has("vite") || deps.has("react-scripts"))) {
        built.push({
          ...base,
          title,
          command: "npm run build",
          output: deps.has("vite") ? "dist" : "build",
          device: "pc",
        });
        return;
      }
      if (server)
        note ??= `「${title}」はサーバーが要るアプリ（${server}）のようですが、サーバーを始めるコマンド（package.json の start）が見つからないため、動かせません`;
    }
    if (entries.includes("index.html")) {
      const html = readFileSync(join(dir, "index.html"), "utf8").slice(0, 20_000);
      const title = /<title>([^<]{1,80})<\/title>/i.exec(html)?.[1]?.trim() || basename(dir);
      pages.push({ title, folder, command: "", output: ".", device: "pc", from: "found", depth });
      return;
    }
    if (depth >= 3) return;
    for (const e of entries.sort()) {
      const name = e.slice(0, -1);
      if (e.endsWith("/") && !name.startsWith(".") && !SKIP.has(name)) visit(join(dir, name), depth + 1);
    }
  };
  visit(root, 0);
  const launches: Launch[] = [
    ...built,
    ...pages.sort((a, b) => a.depth - b.depth).map(({ depth: _d, ...l }) => l),
  ].slice(0, 8);
  return { launches, note: launches.length ? null : note };
}

/** 写す（macOS の複製。iPhone に入れるときの写しにも使う） */
export const copyTree = (from: string, to: string, signal?: AbortSignal) =>
  new Promise<void>((done, fail) => {
    // -c：macOS の複製（同じ中身は場所を取らない）。-R はシンボリックリンクをたどらず、そのまま写す
    execFile("/bin/cp", ["-cR", from, to], { timeout: 3 * 60_000, signal }, (e) => (e ? fail(e) : done()));
  });

/** 住所の番号を決める。保存したもの（スコアなど）が次も残るよう、プロジェクトごとに同じ番号を使う */
async function serveFor(
  db: DatabaseSync,
  projectId: string,
  serve: (port?: number) => Promise<{ port: number; close(): void }>,
) {
  const at = one<{ try_port: number | null }>(db, "SELECT try_port FROM projects WHERE id = ?", projectId)?.try_port;
  if (at) {
    try {
      return await serve(at);
    } catch {
      // ほかのプログラムが使っている。新しい番号にする
    }
  }
  for (;;) {
    const s = await serve();
    const used = one(db, "SELECT 1 AS x FROM projects WHERE try_port = ? AND id <> ?", s.port, projectId);
    if (used) {
      s.close();
      continue;
    }
    run(db, "UPDATE projects SET try_port = ? WHERE id = ?", s.port, projectId);
    return s;
  }
}

/** 組み立てたものを、この Mac の中だけの住所で配る */
const serveSite = (site: string) => async (at?: number) => {
  const { server, port } = await serveFolder(site, { port: at, app: true });
  return {
    port,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
};

/** 窓の保存場所の名前（プロジェクトごと。大文字と小文字を区別しないディスクでも重ならないようにする） */
export const tryPartition = (projectId: string) =>
  `try-${createHash("sha256").update(projectId).digest("hex").slice(0, 20)}`;

export interface RemoteOptions {
  relay: TryRelay;
  gate: TryGate;
  /** 開こうとしている端末 */
  device: string;
  /** AIDC の画面の住所（スマホから見たもの） */
  aidc: string;
  cookieOf(req: IncomingMessage): string | undefined;
}

export interface TryoutOptions {
  /** 写しを置く場所（なければ Mac の一時フォルダ） */
  tmp?: string;
  onChange(projectId: string): void;
  /** 出力の秘密の値を伏せる */
  mask?(text: string): string;
  /** 試験用 */
  node?: () => Promise<string | undefined>;
  idleMs?: number;
  appMs?: number;
  buildMs?: number;
  readyMs?: number;
}

type Live = TrySession & {
  close?: () => void;
  app?: AppServer;
  site?: string;
  remote?: Promise<RemoteShelf>;
  work: string;
  ac: AbortController;
  done: Promise<void>;
};

export class Tryouts {
  private live?: Live;
  private readonly root: string;
  private idle?: NodeJS.Timeout;
  private touched = 0;
  private checking: Promise<unknown> = Promise.resolve();
  private readonly stopper = new AbortController();

  constructor(private readonly o: TryoutOptions) {
    this.root = realpathSync(o.tmp ?? ownTmpDir());
  }

  session(): TrySession | undefined {
    if (!this.live) return undefined;
    const { close: _c, app: _p, site: _t, remote: _r, work: _w, ac: _a, done: _d, ...s } = this.live;
    return s;
  }

  /** 前に動いていた AIDC が残した写しと、その中で動いているものを片付ける（動いている AIDC のものには触れない） */
  async cleanLeftovers(alive: (pid: number) => boolean = pidAlive) {
    for (const name of readdirSync(this.root)) {
      const pid = Number(new RegExp(`^${TRYOUT_PREFIX}(\\d+)-`).exec(name)?.[1]);
      if (!pid || alive(pid)) continue;
      const dir = join(this.root, name);
      await killInside(dir);
      await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  }

  /** 作業場所を作る（Mac の一時フォルダの中。AIDC が落ちて残れば、次の起動で消す） */
  newWork() {
    return mkdtempSync(join(this.root, `${TRYOUT_PREFIX}${process.pid}-`));
  }

  /** 写しを作り、サンドボックスの中で組み立て、できたものだけを work/site に残す。サーバーが要るアプリは work/app をそのまま使う */
  private async prepare(
    source: string,
    l: Launch,
    work: string,
    signal: AbortSignal,
    onBuild?: () => void,
    /** 組み立てたものに要るファイル（Web 版は index.html、iPhone 用は metadata.json） */
    need = "index.html",
  ): Promise<string> {
    const root = realpathSync(source);
    const at = resolve(root, l.folder);
    if (!existsSync(at) || !statSync(at).isDirectory()) throw new TryError(`フォルダがありません：${l.folder}`);
    const from = realpathSync(at);
    if (!inside(root, from)) throw new TryError("作業フォルダの外のフォルダは動かせません");
    const { bavail, bsize } = statfsSync(work);
    if (bavail * bsize < FREE_BYTES) throw new TryError("この Mac の空き容量が足りません（1GB 以上が要ります）");
    const site = join(work, "site");
    if (!l.command && !l.server) {
      const page = realpathSync(existsSync(join(from, l.output)) ? join(from, l.output) : from);
      if (!inside(root, page) || !existsSync(join(page, "index.html")))
        throw new TryError(`index.html がありません：${join(l.folder, l.output)}`);
      await this.copyTop(page, site, signal);
      return site;
    }
    const pkg = readJson(join(from, "package.json"));
    if (l.command && !existsSync(join(from, "package.json")))
      throw new TryError(`package.json がありません：${l.folder}`);
    // 部品を使わないサーバー（Node.js だけで動くもの）は、入っていなくてよい
    if ((!l.server || names(pkg.dependencies).length) && !existsSync(join(from, "node_modules")))
      throw new TryError(
        `ライブラリ（node_modules）が入っていません：${l.folder}。ライブラリを入れたフォルダを folder にしてください`,
      );
    const node = await (this.o.node ?? realNode)();
    if (!node) throw new TryError("この Mac に node が見つかりません");
    const app = join(work, "app");
    await this.copyTop(from, app, signal);
    if (!l.command) return app;
    // 前の組み立ての結果が残っていると、失敗に気づけない
    if (!l.server) rmSync(join(app, l.output), { recursive: true, force: true });
    onBuild?.();
    const limit = this.o.buildMs ?? TRY_BUILD_MS;
    const r = await runFenced({
      work,
      cwd: app,
      command: l.command,
      node,
      timeoutMs: limit,
      signal,
      env: quiet(work),
    });
    signal.throwIfAborted();
    const log = this.o.mask?.(r.output) ?? r.output;
    if (r.timedOut) throw new TryError(`ビルドが${Math.round(limit / 60_000)}分で終わりませんでした`, log);
    if (r.code !== 0) throw new TryError("ビルドに失敗しました", log);
    if (l.server) return app;
    const out = join(app, l.output);
    // 組み立ての結果が、ほかの場所を指すリンクになっていないことを確かめてから移す
    if (!existsSync(out) || !lstatSync(out).isDirectory() || !inside(app, realpathSync(out)))
      throw new TryError(`ビルドしたもの（${l.output}）が見つかりません`, log);
    if (!existsSync(join(out, need))) throw new TryError(`${l.output} に ${need} がありません`, log);
    renameSync(out, site);
    return site;
  }

  /** サーバーを始める（写しの中で動かす。Q122 (13)） */
  private async serve(command: string, work: string, app: string, signal: AbortSignal): Promise<AppServer> {
    const node = await (this.o.node ?? realNode)();
    if (!node) throw new TryError("この Mac に node が見つかりません");
    return startServer({
      work,
      cwd: app,
      command,
      node,
      signal,
      mask: this.o.mask,
      readyMs: this.o.readyMs,
      env: quiet(work),
    });
  }

  private async copyTop(from: string, to: string, signal: AbortSignal) {
    mkdirSync(to, { recursive: true });
    for (const name of readdirSync(from)) {
      signal.throwIfAborted();
      if (!LEAVE.has(name)) await copyTree(join(from, name), join(to, name), signal);
    }
  }

  /**
   * Expo のアプリを、同じサンドボックスの中で iPhone 用に組み立てる（Expo Go に届ける。Q122 (8)）。
   * 写しは消し、組み立てたもの（dist）だけを残した作業場所を返す。作業場所は呼んだ側が消す
   */
  async buildIos(source: string, folder: string, signal: AbortSignal): Promise<{ work: string; dist: string }> {
    const work = this.newWork();
    try {
      const l: Launch = {
        title: "",
        folder,
        command: `npx expo export --platform ios --output-dir ${IOS_OUT}`,
        output: IOS_OUT,
        device: "iphone",
        from: "found",
      };
      const s = AbortSignal.any([signal, this.stopper.signal]);
      const dist = await this.prepare(source, l, work, s, undefined, "metadata.json");
      for (const d of ["app", "home", "tmp"]) await rm(join(work, d), { recursive: true, force: true, maxRetries: 3 });
      return { work, dist };
    } catch (e) {
      await rm(work, { recursive: true, force: true, maxRetries: 3 });
      throw e;
    }
  }

  /** 部長が添えた動かし方で、本当に組み立てられるか（サーバーなら、始まって画面が返るか）を確かめる（開かない）。1つずつ行う */
  check(source: string, l: Launch, signal?: AbortSignal): Promise<void> {
    const next = this.checking.then(async () => {
      const s = AbortSignal.any([this.stopper.signal, ...(signal ? [signal] : [])]);
      s.throwIfAborted();
      const work = this.newWork();
      try {
        const app = await this.prepare(source, l, work, s);
        if (l.server) await (await this.serve(l.server, work, app, s)).stop();
      } finally {
        await rm(work, { recursive: true, force: true, maxRetries: 3 });
      }
    });
    this.checking = next.catch(() => {});
    return next;
  }

  /** 動かし始める（準備は裏で進み、知らせで画面に伝える）。同時に動かすのは1つ */
  start(
    db: DatabaseSync,
    p: { projectId: string; projectTitle: string; source: string; launch: Launch; by?: string },
  ): TrySession {
    if (this.stopper.signal.aborted) throw new OperationError("AIDC を終了しています", 409);
    if (this.live && this.live.state !== "failed")
      throw new OperationError(
        `「${this.live.projectTitle}」を動かしています。終了してから、もう一度押してください`,
        409,
      );
    const old = this.live;
    const ac = new AbortController();
    const live: Live = {
      id: newId("try"),
      projectId: p.projectId,
      projectTitle: p.projectTitle,
      launch: p.launch,
      state: "copying",
      url: null,
      crashed: false,
      error: null,
      log: "",
      startedAt: new Date().toISOString(),
      partition: tryPartition(p.projectId),
      by: p.by ?? null,
      work: this.newWork(),
      ac,
      done: Promise.resolve(),
    };
    this.live = live;
    if (old && old.projectId !== p.projectId) this.o.onChange(old.projectId);
    const set = (v: Partial<Live>) => {
      if (this.live !== live) return;
      Object.assign(live, v);
      this.o.onChange(live.projectId);
    };
    live.done = (async () => {
      try {
        const site = await this.prepare(p.source, p.launch, live.work, ac.signal, () => set({ state: "building" }));
        const { server: command } = p.launch;
        if (command) {
          ac.signal.throwIfAborted();
          set({ state: "starting" });
          const app = await this.serve(command, live.work, site, ac.signal);
          live.app = app;
          const { port, close } = await serveFor(db, p.projectId, (at) => relayTo(app, at));
          live.close = close;
          if (ac.signal.aborted) return;
          this.touch();
          set({ state: "ready", url: `http://127.0.0.1:${port}/` });
          void app.over.then((r) => r && this.crashed(live, r));
          return;
        }
        // 写しは消し、組み立てたものだけを残す
        for (const d of ["app", "home", "tmp"])
          await rm(join(live.work, d), { recursive: true, force: true, maxRetries: 3 });
        ac.signal.throwIfAborted();
        const { port, close } = await serveFor(db, p.projectId, serveSite(site));
        live.close = close;
        live.site = site;
        if (ac.signal.aborted) return;
        this.touch();
        set({ state: "ready", url: `http://127.0.0.1:${port}/` });
      } catch (e) {
        if (ac.signal.aborted) return;
        await live.app?.stop();
        await rm(live.work, { recursive: true, force: true, maxRetries: 3 });
        if (!(e instanceof TryError)) console.error("[tryout]", e);
        set({
          state: "failed",
          error: e instanceof TryError ? e.message : "動かす準備の途中で問題が起きました",
          log: e instanceof TryError ? e.log : String(e).slice(0, 500),
        });
      }
    })();
    this.o.onChange(p.projectId);
    return this.session() as TrySession;
  }

  /** 開いたあとにサーバーが止まった。住所と写しを片付け、理由と出力を残す（画面で示し、部長に送れるようにする） */
  private crashed(live: Live, r: { reason: string; log: string }) {
    if (this.live !== live) return;
    if (this.idle) clearTimeout(this.idle);
    live.close?.();
    void this.closeRemote();
    live.done = rm(live.work, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    Object.assign(live, { state: "failed", crashed: true, url: null, error: r.reason, log: r.log });
    this.o.onChange(live.projectId);
  }

  /**
   * スマホ・タブレットに配る口を開き、開く住所と、サーバーにつなぐための端末の鍵を返す（動かしている間に何度呼んでもよい）。
   * 中継が切れていれば開き直す
   */
  async openRemote(projectId: string, o: RemoteOptions): Promise<{ url: string; key?: string; app?: string }> {
    const live = this.live;
    const site = live?.app ?? live?.site;
    if (!live || !site || live.projectId !== projectId || live.state !== "ready")
      throw new OperationError("動かしていません。「プレビュー」を押してください", 409, true);
    if (!live.remote) {
      const opening = openShelf({
        ...o,
        site,
        onUse: () => this.live === live && this.touch(),
        onClose: () => {
          if (live.remote === opening) live.remote = undefined;
        },
      });
      live.remote = opening;
      opening.catch(() => {
        if (live.remote === opening) live.remote = undefined;
      });
    }
    const shelf = await live.remote;
    if (this.live !== live || live.state !== "ready")
      throw new OperationError("動かしていたものは終わりました", 409, true);
    this.touch();
    return { url: shelf.url, key: shelf.key(o.device), app: shelf.app(o.device) };
  }

  /** スマホ・タブレットに配る口だけを閉じる（つながっているものも切れる。PC の窓では動かし続ける） */
  async closeRemote() {
    const opened = this.live?.remote;
    if (!this.live || !opened) return;
    this.live.remote = undefined;
    await (await opened.catch(() => undefined))?.close();
  }

  /** 触ったことを知らせる（触らないまま30分たつと止める） */
  touch() {
    this.touched = Date.now();
    this.rest();
  }

  private rest() {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => void this.rested(), this.o.idleMs ?? TRY_IDLE_MS);
    this.idle.unref();
  }

  private async rested() {
    const live = this.live;
    const timer = this.idle;
    const shelf = await live?.remote?.catch(() => undefined);
    // 待つ間に触られたか、終わった
    if (this.live !== live || this.idle !== timer) return;
    if (shelf?.apps() && Date.now() - this.touched < (this.o.appMs ?? TRY_APP_MS)) this.rest();
    else await this.end();
  }

  /** 終える。組み立て・配る住所・写しを残さない */
  async end(projectId?: string) {
    const live = this.live;
    if (!live || (projectId && live.projectId !== projectId)) return;
    this.live = undefined;
    if (this.idle) clearTimeout(this.idle);
    live.ac.abort();
    this.o.onChange(live.projectId);
    await live.done;
    live.close?.();
    await live.app?.stop();
    const remote = await live.remote?.catch(() => undefined);
    await remote?.close();
    await rm(live.work, { recursive: true, force: true, maxRetries: 3 });
  }

  async stop() {
    this.stopper.abort();
    await this.end();
    await this.checking;
  }
}

// ---------- プロジェクトの操作 ----------

const activePhase = (phase: string) => (ACTIVE_PHASES as string[]).includes(phase);

const launchesOf = (text: string): Launch[] => {
  try {
    const v = JSON.parse(text || "[]") as unknown;
    return Array.isArray(v) ? (v as Launch[]) : [];
  } catch {
    return [];
  }
};

function projectRun(ctx: Ctx, projectId: string) {
  const p = projectRow(ctx.db, projectId);
  if (!p || p.deleted_at) throw new OperationError("プロジェクトが見つかりません", 404);
  return { p, r: latestRun(ctx.db, projectId) };
}

const host = (ctx: Ctx) => {
  if (!ctx.tryouts) throw new OperationError("この AIDC では動かせません", 404);
  return ctx.tryouts;
};

const openApproval = (ctx: Ctx, runId: string) =>
  one<{ id: string; version: number }>(
    ctx.db,
    "SELECT id, version FROM ceo_requests WHERE run_id = ? AND kind = 'completion_approval' AND status = 'open'",
    runId,
  ) ?? null;

/** プロジェクトの動かし方と、いまの状態 */
export function tryInfo(ctx: Ctx, projectId: string): TryInfo {
  const { r } = projectRun(ctx, projectId);
  const s = ctx.tryouts?.session();
  const given = r
    ? launchesOf(
        one<{ launches: string }>(ctx.db, "SELECT launches FROM project_runs WHERE id = ?", r.id)?.launches ?? "",
      )
    : [];
  const info: TryInfo = {
    launches: [],
    apps: {
      expo: Boolean(
        one<{ expo_published: string }>(ctx.db, "SELECT expo_published FROM projects WHERE id = ?", projectId)
          ?.expo_published,
      ),
      installed: given.some((l) => l.kind === "ios"),
    },
    note: null,
    session: s?.projectId === projectId ? s : null,
    other: s && s.projectId !== projectId && s.state !== "failed" ? s.projectTitle : null,
    canSend: Boolean(r && activePhase(r.phase)),
    approval: r ? openApproval(ctx, r.id) : null,
  };
  if (!r) return info;
  let root: string;
  try {
    root = workspaceDir(ctx, r.id);
  } catch {
    return { ...info, note: "作業フォルダが見つからないため、動かせません" };
  }
  // iPhone のアプリ（種類 ios）は「iPhone にインストール」で扱い、ここには出さない
  if (given.length) return { ...info, launches: given.filter((l) => l.kind !== "ios") };
  // 作りかけの成果は見分けない（完了の承認待ちと、終わったものだけ）
  if (activePhase(r.phase) && r.phase !== "completion_review") return info;
  return { ...info, ...findLaunches(root) };
}

/** スマホ・タブレットからの操作なら、その端末の名前 */
const remoteDevice = (ctx: Ctx) => (ctx.device && ctx.device !== "PC" ? ctx.device : undefined);

/** 動かし始める。どの動かし方かは、示した一覧の番号で選ぶ */
export function startTry(ctx: Ctx, projectId: string, index: unknown): TryInfo {
  const { p, r } = projectRun(ctx, projectId);
  const launch = tryInfo(ctx, projectId).launches[typeof index === "number" ? index : 0];
  if (!r || !launch) throw new OperationError("動かし方が見つかりません", 409, true);
  const by = remoteDevice(ctx);
  host(ctx).start(ctx.db, {
    projectId,
    projectTitle: p.title,
    source: workspaceDir(ctx, r.id),
    launch,
    by,
  });
  addHistory(ctx, {
    kind: "project_tried",
    summary: `「${launch.title}」を動かしてみた`,
    actorId: ceoId(ctx),
    departmentId: r.department_id,
    projectId,
    runId: r.id,
    data: { launch },
  });
  return tryInfo(ctx, projectId);
}

/** スマホ・タブレットで開く住所を用意する */
export const openTry = (ctx: Ctx, projectId: string, o: RemoteOptions) => host(ctx).openRemote(projectId, o);

/** 触っている間、止めないようにする */
export function touchTry(ctx: Ctx, projectId: string) {
  const t = host(ctx);
  if (t.session()?.projectId === projectId) t.touch();
}

export async function endTry(ctx: Ctx, projectId: string): Promise<TryInfo> {
  await host(ctx).end(projectId);
  return tryInfo(ctx, projectId);
}

/** 部屋に送る、サーバーの出力の長さ */
const NOTE_LOG = 3_000;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

/**
 * 触って気づいたことを、画面の写しを添えて部長に送る（進行中のプロジェクトだけ）。
 * log が true なら、止まったサーバーの出力の終わりの部分を添える（文は画面から受け取らず、AIDC が持つものを使う）。
 * approval（画面に示した完了の承認）があれば、それを差し戻す指摘として送る
 */
export function sendTryNote(
  ctx: Ctx,
  projectId: string,
  input: { text?: unknown; shot?: unknown; log?: unknown; approval?: { id?: unknown; version?: unknown } },
) {
  const { r } = projectRun(ctx, projectId);
  if (!r || !activePhase(r.phase))
    throw new OperationError(
      "このプロジェクトは終わっているため、部長は受け取れません。直しは新しいプロジェクトで依頼してください",
      409,
    );
  const body = typeof input.text === "string" ? input.text.trim() : "";
  if (!body) throw new OperationError("気づいたことを書いてください");
  let shot = "";
  if (typeof input.shot === "string" && input.shot) {
    const png = Buffer.from(input.shot, "base64");
    if (png.length > 20_000_000 || !png.subarray(0, 4).equals(PNG))
      throw new OperationError("スクリーンショットを読めませんでした");
    const root = workspaceDir(ctx, r.id);
    const dir = join(root, CEO_SHOT_DIR);
    mkdirSync(dir, { recursive: true });
    // 社員が置いたリンクをたどって、作業場所の外に書かない
    if (!inside(realpathSync(root), realpathSync(dir)))
      throw new OperationError("スクリーンショットを置けませんでした");
    const name = `${new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15)}.png`;
    writeFileSync(join(dir, name), png, { flag: "wx" });
    shot = `${CEO_SHOT_DIR}${sep}${name}`;
  }
  const s = ctx.tryouts?.session();
  const down = input.log === true && s?.projectId === projectId && s.crashed ? s : undefined;
  const note = [
    `「プレビュー」で気づいたこと：${body}`,
    ...(shot ? [`スクリーンショット：${shot}`] : []),
    ...(down ? [`AIDC の記録：${down.error}`] : []),
    ...(down?.log
      ? ["サーバーの出力の終わりの部分：", "```", down.log.slice(-NOTE_LOG).replaceAll("```", "~~~"), "```"]
      : []),
  ].join("\n");
  if (input.approval) {
    const { id, version } = input.approval;
    if (id !== openApproval(ctx, r.id)?.id) throw new OperationError(STALE_MESSAGE, 409, true);
    decide(ctx, String(id), { decision: "return", comment: note, version: Number(version) });
    return;
  }
  postCeoMessage(ctx, r.department_id, note);
}

/** 部長が添えた動かし方を確かめて記録する（道具 set_launch） */
/**
 * 添えるときに確かめた範囲を、部長への返事の文にする（要件 Q122 (2)、v0.117）。
 * 部長は返事をそのまま完了の報告に書くため、確かめていないことを確かめたと言わない
 */
export function launchCheckText(l: Launch): string {
  if (l.kind === "ios")
    return l.folder.endsWith(".xcodeproj")
      ? `「${l.title}」：Xcode のプロジェクトの形（場所・大きさ・外を指すリンクがないこと）を確認しました。まだビルドしていません。ビルドは、CEO が「iPhone にインストール」を押したときに AIDC が行い、ビルドできるかはそのときに分かります。`
      : `「${l.title}」：アプリの中身（実機向け・大きさ・拡張がないこと）を確認しました。署名と取り付けは、CEO が「iPhone にインストール」を押したときに AIDC が行います。`;
  if (l.server)
    return `「${l.title}」：AIDC のサンドボックスの中で${l.command ? "ビルドでき、" : ""}サーバーが動いて最初の画面が返ることを確認し、止めました。2人がつながって動くかは確認していません。CEO は「プレビュー」で開け、「もう1人の画面を開く」で2人分を試せます。`;
  return l.command
    ? `「${l.title}」：AIDC のサンドボックスの中でビルドでき、開くページができることを確認しました。CEO は「プレビュー」で開けます。`
    : `「${l.title}」：開くページのファイルがそろっていることを確認しました（ビルドはしていません）。CEO は「プレビュー」で開けます。`;
}

export async function setLaunches(ctx: Ctx, runId: string, items: unknown, signal?: AbortSignal): Promise<Launch[]> {
  if (!Array.isArray(items) || items.length < 1 || items.length > 3)
    throw new TryError("items に、動かし方を1〜3件書いてください");
  const launches = items.map(normalizeLaunch);
  const root = workspaceDir(ctx, runId);
  const deadline = AbortSignal.timeout(CHECK_MS);
  for (const l of launches) {
    try {
      // iPhone のアプリは組み立てずに、中身（実機向けか・大きさ・拡張がないか）だけを確かめる（Q122 (9)）
      if (l.kind === "ios") await checkIosLaunch(root, l.folder);
      else {
        if (!ctx.tryouts) throw new TryError("この AIDC では動かし方を確認できません");
        await ctx.tryouts.check(root, l, signal ? AbortSignal.any([signal, deadline]) : deadline);
      }
    } catch (e) {
      if (deadline.aborted)
        throw new TryError(`「${l.title}」：${CHECK_MS / 60_000}分のうちに確認が終わりませんでした`);
      if (e instanceof TryError || e instanceof IphoneError) throw new TryError(`「${l.title}」：${e.message}`, e.log);
      throw e;
    }
  }
  run(ctx.db, "UPDATE project_runs SET launches = ? WHERE id = ?", JSON.stringify(launches), runId);
  const projectId = one<{ project_id: string }>(
    ctx.db,
    "SELECT project_id FROM project_runs WHERE id = ?",
    runId,
  )?.project_id;
  ctx.bus.emit({ topic: "projects", projectId });
  return launches;
}

/** 残っているプロジェクトの、窓の保存場所の名前（なくなったプロジェクトの保存場所を消すため） */
export const tryPartitions = (db: DatabaseSync) =>
  all<{ id: string }>(db, "SELECT id FROM projects WHERE deleted_at IS NULL").map((p) => tryPartition(p.id));

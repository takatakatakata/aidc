import { type ChildProcess, spawn } from "node:child_process";
import {
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, request as httpRequest, type IncomingMessage, type Server } from "node:http";
import { connect as netConnect, type Socket } from "node:net";
import { homedir } from "node:os";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { ChromeSetupView } from "@aidc/shared";
import { CACHE_DIR } from "./devenv.ts";
import { ownTmp } from "./temp.ts";

// ブラウザでの確認（要件「ブラウザでの確認」）。社員の sandbox の中では Chrome を起動できないため、
// AIDC が sandbox の外で Chrome を起動し、作業フォルダの HTML を開いて操作し、結果と画面の写しを返す。
// 作業フォルダのファイルは、AIDC がこの Mac の中だけの住所（http://127.0.0.1:ポート）で配って開く
// （file:// では Chrome が <script type="module"> の読み込みを止めるため。配る仕組みはファイルを返すだけで、コードは動かさない）。
// 社員がローカルサーバー（Q117）を立てていれば、その住所（127.0.0.1・localhost のそのポート）も開ける。
// 守ること：開けるのは作業フォルダの中のファイルと社員のサーバーだけ。ほかの通信はすべて止める。毎回使い捨てのプロフィールで開き、
// 利用者の Chrome の履歴・ログインには触れない。画面を出さず（headless）、音を消し、時間の上限で必ず閉じる。
// Chrome とは DevTools の仕組み（--remote-debugging-pipe）で直接やり取りし、ほかのライブラリを使わない。

/**
 * 画面の写しを置く、作業フォルダの中のフォルダ。道具の一時ファイルの置き場（.aidc-cache）の中に置き、
 * Git にも Godot などの書き出しにも入れない（要件 Q109、v0.117）
 */
export const SHOT_DIR = `${CACHE_DIR}/browser-check`;
/** 1回の確認の時間の上限（秒） */
export const BROWSER_LIMIT_SECONDS = 180;
const MAX_STEPS = 100;
const MAX_WAIT = 60;
const MAX_TEXT = 2000;
const MAX_LOGS = 60;
/** ドラッグとタッチの点の数と、かける時間（ミリ秒）の上限 */
const MAX_POINTS = 20;
const MAX_MOVE_MS = 10_000;
/** ドラッグとタッチで、点と点の間を動かす1回の間隔（ミリ秒。画面の書き換え1回ぶん） */
const FRAME_MS = 16;

/** 2人分の画面を開くときの、どちらの画面か（Q109、v0.139） */
export type Who = "A" | "B";
const PEOPLE: Who[] = ["A", "B"];

/** who は、2人分の画面を開くときに操作する画面（1人のときは付けない） */
export type BrowserStep = { who?: Who } & BrowserAction;

type BrowserAction =
  | { wait: number }
  | { key: string; action?: "press" | "down" | "up"; modifiers?: string[] }
  | { click: [number, number] }
  | { drag: [number, number][]; ms: number }
  | { touch: [number, number][]; ms: number }
  | { screenshot: string }
  | { text: string }
  | { eval: string }
  | { reload: true };

export interface BrowserCheckInput {
  /** 作業フォルダの中の HTML（作業フォルダからの相対の場所）。url を開くときは空 */
  file: string;
  /** 社員のローカルサーバーの住所（http://127.0.0.1:ポート/…）。file の代わりに開く */
  url?: string;
  /** 場所に続ける ?… や #…（確認用のモードなど） */
  suffix?: string;
  width?: number;
  height?: number;
  /** 2：保存領域とログインを分けた2人分の画面（A と B）を開く。なければ1人 */
  people?: 2;
  steps?: BrowserStep[];
}

export interface BrowserCheckResult {
  version: string;
  url: string;
  steps: string[];
  console: string[];
  errors: string[];
  blocked: string[];
  shots: string[];
  timedOut: boolean;
}

export class BrowserInputError extends Error {}

/** Chrome の場所。AIDC_CHROME があればそれを使う（試験用） */
export function chromePath(): string | undefined {
  const env = process.env.AIDC_CHROME;
  if (env) return existsSync(env) ? env : undefined;
  const app = "Google Chrome.app/Contents/MacOS/Google Chrome";
  return [join("/Applications", app), join(homedir(), "Applications", app)].find((p) => existsSync(p));
}

/** 設定 › ツールの「Chrome」：Chrome があるかと版（Info.plist から読む。起動はしない） */
export function chromeSetupView(chrome = chromePath()): ChromeSetupView {
  if (!chrome) return { found: false, app: null, version: null };
  const app = chrome.includes(".app/") ? chrome.slice(0, chrome.indexOf(".app/") + 4) : chrome;
  let version: string | null = null;
  try {
    const plist = readFileSync(join(app, "Contents", "Info.plist"), "utf8");
    version = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1] ?? null;
  } catch {
    // 読めなくても、あることは示す
  }
  return { found: true, app, version };
}

const inside = (root: string, p: string) => {
  const r = relative(root, p);
  return r === "" || (!r.startsWith("..") && !isAbsolute(r));
};

/**
 * 画面の写しを書く場所。AIDC は sandbox の外で書くため、社員が置いたリンクをたどって
 * 作業フォルダの外に書かないことを確かめる
 */
export function shotFile(root: string, dir: string, name: string): { path: string; rel: string } {
  const real = realpathSync(root);
  const outside = new Error(`${dir}/ が作業フォルダの外を指しているため、スクリーンショットを置けません`);
  // 1段ずつ作って確かめる（途中のフォルダがリンクで外を指していたら、その先に何も作らない）
  let at = real;
  for (const part of dir.split("/")) {
    const next = join(at, part);
    if (!lstatSync(next, { throwIfNoEntry: false })) mkdirSync(next);
    try {
      at = realpathSync(next);
    } catch {
      throw outside;
    }
    if (!inside(real, at)) throw outside;
  }
  const path = join(at, name);
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw outside;
  // 一時ファイルの置き場は、作業フォルダが git のリポジトリでも commit されないようにする（commandEnv と同じ）
  const ignore = join(real, CACHE_DIR, ".gitignore");
  if (dir.startsWith(`${CACHE_DIR}/`) && !existsSync(ignore)) writeFileSync(ignore, "*\n");
  return { path, rel: `${dir}/${name}` };
}

/** 社員のサーバーとして開ける住所の名前（この Mac の中だけ） */
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * url のポートでサーバーが待ち受けるまで、5秒まで待ち、いま開けるポートを返す。
 * 社員は「サーバーを裏で動かす」と「ブラウザで開く」を同時に頼むことがあり、待たないと立ち上がる前に「見つかりません」と返してしまう（M25 段階E）
 */
export async function waitForPort(url: unknown, ports: () => number[], signal?: AbortSignal): Promise<number[]> {
  const port = typeof url === "string" && URL.canParse(url.trim()) ? Number(new URL(url.trim()).port) : 0;
  const until = Date.now() + 5_000;
  let now = ports();
  while (port && !now.includes(port) && Date.now() < until && !signal?.aborted) {
    await new Promise((ok) => setTimeout(ok, 250));
    now = ports();
  }
  return now;
}

/** 社員のサーバーの住所を確かめる。ports は、その社員の作業で動いているサーバーが待ち受けているポート */
function serverUrl(raw: string, ports: number[]): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new BrowserInputError("url は http://127.0.0.1:ポート/… の形で指定してください");
  }
  if (u.protocol !== "http:" || !LOCAL_HOSTS.has(u.hostname) || !u.port)
    throw new BrowserInputError(
      "開けるサーバーは、この Mac の中だけの住所（http://127.0.0.1:ポート/… か http://localhost:ポート/…）だけです",
    );
  if (!ports.includes(Number(u.port)))
    throw new BrowserInputError(
      ports.length
        ? `ポート ${u.port} で待ち受けているあなたのサーバーが見つかりません。いま開けるのは ${ports.join("、")} です`
        : `ポート ${u.port} で待ち受けているあなたのサーバーが見つかりません。コマンドで、127.0.0.1 で待ち受けるサーバーを裏で動かしてから（終わるまで待たずに）開いてください`,
    );
  return u.href;
}

/**
 * 入力を確かめて、決まった形に直す。誤りは BrowserInputError（AIに直してもらう）。
 * ports は、その社員の作業で動いているサーバーが待ち受けているポート（url を開くときに使う）
 */
export function normalizeInput(
  root: string,
  v: Record<string, unknown>,
  ports: number[] = [],
): BrowserCheckInput & { path: string } {
  const file = typeof v.file === "string" ? v.file.trim() : "";
  const rawUrl = typeof v.url === "string" ? v.url.trim() : "";
  if (file && rawUrl) throw new BrowserInputError("file と url のどちらか一方を指定してください");
  if (!file && !rawUrl)
    throw new BrowserInputError(
      "file（開く HTML の、作業フォルダの中の場所）か url（あなたのサーバーの住所）を指定してください",
    );
  const real = realpathSync(root);
  let path = "";
  let url: string | undefined;
  if (rawUrl) url = serverUrl(rawUrl, ports);
  else {
    const target = resolve(real, file);
    if (!existsSync(target)) throw new BrowserInputError(`作業フォルダに ${file} がありません`);
    path = realpathSync(target);
    if (!inside(real, path)) throw new BrowserInputError("作業フォルダの外のファイルは開けません");
    if (!statSync(path).isFile() || !/\.html?$/i.test(path))
      throw new BrowserInputError("開けるのは作業フォルダの中の HTML ファイル（.html）だけです");
  }
  const suffix = typeof v.suffix === "string" ? v.suffix.trim() : "";
  if (suffix && !/^[?#]/.test(suffix)) throw new BrowserInputError("suffix は ? か # で始めてください");
  const size = (x: unknown, d: number) =>
    typeof x === "number" && Number.isFinite(x) ? Math.max(200, Math.min(2000, Math.round(x))) : d;
  const raw = Array.isArray(v.steps) ? v.steps : [];
  if (raw.length > MAX_STEPS) throw new BrowserInputError(`steps は ${MAX_STEPS} 個までです`);
  if (v.people !== undefined && v.people !== 1 && v.people !== 2)
    throw new BrowserInputError("people は 1 か 2 です（2 で、2人分の画面 A と B を開きます）");
  const two = v.people === 2;
  const steps = raw.map((s, i) => {
    const step = stepOf(s, i + 1);
    const who = whoOf(s, i + 1, two, "wait" in step);
    return who ? { ...step, who } : step;
  });
  return {
    file,
    ...(url && { url }),
    path,
    suffix,
    width: size(v.width, 1280),
    height: size(v.height, 800),
    ...(two && { people: 2 as const }),
    steps,
  };
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml",
};

/**
 * 作業フォルダのファイルを、この Mac の中だけの住所で配る（確認の間だけ）。読むだけで、作業フォルダのコードは動かさない。
 * 作業フォルダの外（シンボリックリンクの先を含む）は返さない。フォルダを指すと index.html を返す
 */
export function serveFolder(
  root: string,
  /** port：決めた番号で配る。app：アプリとして配る（中で住所が変わるページにも index.html を返す。Q122） */
  o: {
    port?: number;
    app?: boolean;
    /** スマホ・タブレットに配る（try-remote.ts）。受け付ける住所、返してよい求めか、ページに差し込むもの、付ける守り */
    remote?: {
      host(): string;
      allow(req: IncomingMessage): boolean;
      page(html: string): string;
      headers(page: boolean): Record<string, string>;
    };
  } = {},
): Promise<{ server: Server; port: number }> {
  const real = realpathSync(root);
  const server = createServer((req, res) => {
    const fail = (code: number) => {
      res.writeHead(code, { "content-type": "text/plain; charset=utf-8" });
      res.end(code === 404 ? "見つかりません" : "使えません");
    };
    if (req.method !== "GET" && req.method !== "HEAD") return fail(405);
    // ほかの名前の住所（外のページが 127.0.0.1 を指させたもの）からは読ませない
    if (o.app && req.headers.host !== (o.remote ? o.remote.host() : `127.0.0.1:${req.socket.localPort}`))
      return fail(403);
    if (o.remote && !o.remote.allow(req)) return fail(403);
    let p: string;
    try {
      p = decodeURIComponent(new URL(req.url ?? "/", "http://127.0.0.1").pathname);
    } catch {
      return fail(400);
    }
    let target = resolve(real, `.${sep}${p}`);
    if (o.app && !existsSync(target) && !extname(p) && req.headers.accept?.includes("text/html"))
      target = join(real, "index.html");
    // ページが指定していなくても Chrome が読みにいくアイコンは、なければ空で返す（エラーに混ぜないため）
    if (p === "/favicon.ico" && !existsSync(target)) {
      res.writeHead(204);
      return res.end();
    }
    try {
      if (!existsSync(target)) return fail(404);
      target = realpathSync(target);
      if (!inside(real, target)) return fail(404);
      if (statSync(target).isDirectory()) target = join(target, "index.html");
      if (!existsSync(target) || !statSync(target).isFile()) return fail(404);
      target = realpathSync(target);
      if (!inside(real, target)) return fail(404);
    } catch {
      return fail(404);
    }
    const type = MIME[extname(target).toLowerCase()] ?? "application/octet-stream";
    const isPage = type.startsWith("text/html");
    if (o.remote && isPage) {
      const body = Buffer.from(o.remote.page(readFileSync(target, "utf8")));
      res.writeHead(200, {
        "content-type": type,
        "cache-control": "no-store",
        "content-length": body.length,
        ...o.remote.headers(true),
      });
      return res.end(req.method === "HEAD" ? undefined : body);
    }
    const size = statSync(target).size;
    const head = {
      "content-type": type,
      "cache-control": "no-store",
      "accept-ranges": "bytes",
      // 窓の側でも断るが、ページが求めた時点で断り、macOS の許可の求めまで進ませない（Q122）
      ...(o.app && {
        "permissions-policy":
          "camera=(), microphone=(), geolocation=(), display-capture=(), usb=(), hid=(), serial=(), bluetooth=()",
      }),
      ...o.remote?.headers(false),
    };
    // 音や動画の途中から読む求め（1つの範囲だけ）
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
    if (range && (range[1] || range[2])) {
      const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      if (start > end) {
        res.writeHead(416, { "content-range": `bytes */${size}` });
        return res.end();
      }
      res.writeHead(206, {
        ...head,
        "content-range": `bytes ${start}-${end}/${size}`,
        "content-length": end - start + 1,
      });
      if (req.method === "HEAD") return res.end();
      createReadStream(target, { start, end })
        .on("error", () => res.destroy())
        .pipe(res);
      return;
    }
    res.writeHead(200, { ...head, "content-length": size });
    if (req.method === "HEAD") return res.end();
    createReadStream(target)
      .on("error", () => res.destroy())
      .pipe(res);
  });
  return new Promise((ok, ng) => {
    server.once("error", ng);
    server.listen(o.port ?? 0, "127.0.0.1", () => {
      const a = server.address();
      ok({ server, port: typeof a === "object" && a ? a.port : 0 });
    });
  });
}

/** 中継でつないでよい相手か（host:port の形）：この Mac の中の住所で、許したポートだけ */
export function hostAllowed(target: string, ports: number[]): boolean {
  try {
    const u = new URL(`http://${target}`);
    return LOCAL_HOSTS.has(u.hostname) && ports.includes(Number(u.port || 80));
  } catch {
    return false;
  }
}

/**
 * Chrome の通信をすべて通す中継（Q109、技術検証 M18 t5）。Fetch では止められない WebSocket も含め、
 * 作業フォルダを配る住所と社員のサーバーのポートにだけつなぎ、ほかは断って onBlocked に知らせる。
 * Chrome には --proxy-server と --proxy-bypass-list=<-loopback> で、この Mac の中の通信もここを通させる
 */
export function guardProxy(
  ports: number[],
  onBlocked: (target: string) => void,
): Promise<{ port: number; close: () => void }> {
  const sockets = new Set<Socket>();
  const track = (sock: Socket) => {
    sockets.add(sock);
    sock.once("close", () => sockets.delete(sock));
    sock.on("error", () => sock.destroy());
  };
  /**
   * 相手につながらないときと、途中で切れたときに、画面の側も閉じる。
   * 閉じないと、止まっているサーバーへの WebSocket がいつまでも「接続中」のままになり、画面がつなぎ直せない（M25 段階E）
   */
  const pair = (up: Socket, client: Socket) => {
    let joined = false;
    track(up);
    up.once("connect", () => {
      joined = true;
    });
    up.once("close", () => {
      if (joined) client.destroySoon();
      else client.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
    });
    client.once("close", () => up.destroy());
  };
  // 中継を通る http:// の要求（ページの通信は先に Fetch で絞ってあるが、ここでも確かめる）
  const server = createServer((req, res) => {
    const url = req.url ?? "";
    if (!requestAllowed(url, ports) || url.startsWith("data:") || url.startsWith("blob:")) {
      onBlocked(url);
      res.writeHead(403).end();
      return;
    }
    const u = new URL(url);
    const headers = { ...req.headers };
    delete headers["proxy-connection"];
    const up = httpRequest(
      {
        host: u.hostname.replace(/^\[|\]$/g, ""),
        port: u.port || 80,
        method: req.method,
        path: `${u.pathname}${u.search}`,
        headers,
      },
      (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      },
    );
    up.on("error", () => res.destroy());
    req.pipe(up);
  });
  // WebSocket と https は CONNECT で来る
  server.on("connect", (req: IncomingMessage, client: Socket, head: Buffer) => {
    track(client);
    const target = req.url ?? "";
    if (!hostAllowed(target, ports)) {
      onBlocked(target);
      client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const u = new URL(`http://${target}`);
    const up = netConnect(Number(u.port || 80), u.hostname.replace(/^\[|\]$/g, ""), () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) up.write(head);
      up.pipe(client);
      client.pipe(up);
    });
    pair(up, client);
  });
  // 中継に直接来た WebSocket（ws:// を CONNECT にしない場合）
  server.on("upgrade", (req: IncomingMessage, client: Socket, head: Buffer) => {
    track(client);
    const url = req.url ?? "";
    if (!requestAllowed(url, ports)) {
      onBlocked(url);
      client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const u = new URL(url);
    const up = netConnect(Number(u.port || 80), u.hostname.replace(/^\[|\]$/g, ""), () => {
      const lines = [`${req.method} ${u.pathname}${u.search} HTTP/1.1`];
      for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
        const [k, v] = [req.rawHeaders[i] ?? "", req.rawHeaders[i + 1] ?? ""];
        if (k.toLowerCase() !== "proxy-connection") lines.push(`${k}: ${v}`);
      }
      up.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head.length) up.write(head);
      up.pipe(client);
      client.pipe(up);
    });
    pair(up, client);
  });
  return new Promise((ok, ng) => {
    server.once("error", ng);
    server.listen(0, "127.0.0.1", () => {
      const a = server.address();
      ok({
        port: typeof a === "object" && a ? a.port : 0,
        close: () => {
          for (const sock of sockets) sock.destroy();
          server.closeAllConnections();
          server.close();
        },
      });
    });
  });
}

/** 開いてよい通信か：作業フォルダを配る住所と、社員のサーバーのポート（この Mac の中だけ）、data:・blob: */
export function requestAllowed(url: string, ports: number[]): boolean {
  if (url.startsWith("data:") || url.startsWith("blob:")) return true;
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "ws:") return false;
    return LOCAL_HOSTS.has(u.hostname) && ports.includes(Number(u.port || 80));
  } catch {
    return false;
  }
}

/** 手順をどちらの画面で行うか。取り違えたまま確かめたことにしないよう、2人のときは必ず書かせる（待つだけの手順は除く） */
function whoOf(s: unknown, n: number, two: boolean, wait: boolean): Who | undefined {
  const who = (s as { who?: unknown }).who;
  if (who === undefined) {
    if (!two || wait) return undefined;
    throw new BrowserInputError(
      `steps の ${n} 番目：people が 2 のときは、who にどちらの画面か（"A" か "B"）を書きます`,
    );
  }
  if (!two) throw new BrowserInputError(`steps の ${n} 番目：who は、people を 2 にしたときだけ使えます`);
  if (who !== "A" && who !== "B") throw new BrowserInputError(`steps の ${n} 番目：who は "A" か "B" です`);
  return wait ? undefined : who;
}

function stepOf(s: unknown, n: number): BrowserAction {
  const bad = (m: string) => new BrowserInputError(`steps の ${n} 番目：${m}`);
  if (!s || typeof s !== "object")
    throw bad("{ wait } { key } { click } { drag } { touch } { screenshot } { text } { eval } { reload } のどれかです");
  const o = s as Record<string, unknown>;
  if ("wait" in o) {
    if (typeof o.wait !== "number" || !(o.wait >= 0)) throw bad("wait は秒数です");
    return { wait: Math.min(MAX_WAIT, o.wait) };
  }
  if ("key" in o) {
    if (typeof o.key !== "string" || !keyInfo(o.key)) throw bad(`使えないキーです：${String(o.key)}`);
    const action = o.action === "down" || o.action === "up" ? o.action : "press";
    const modifiers = Array.isArray(o.modifiers) ? o.modifiers.filter((m): m is string => typeof m === "string") : [];
    return { key: o.key, action, modifiers };
  }
  if ("click" in o) {
    const c = o.click;
    if (!Array.isArray(c) || c.length !== 2 || !c.every((x) => typeof x === "number"))
      throw bad("click は [x, y] です");
    return { click: [c[0] as number, c[1] as number] };
  }
  for (const kind of ["drag", "touch"] as const) {
    if (!(kind in o)) continue;
    const pts = o[kind];
    const isPoint = (p: unknown): p is [number, number] =>
      Array.isArray(p) && p.length === 2 && p.every((x) => typeof x === "number" && Number.isFinite(x));
    const min = kind === "drag" ? 2 : 1;
    if (!Array.isArray(pts) || pts.length < min || pts.length > MAX_POINTS || !pts.every(isPoint))
      throw bad(
        kind === "drag"
          ? `drag は [[x, y], [x, y], …]（${min}〜${MAX_POINTS}点）です`
          : `touch は [[x, y], …]（${min}〜${MAX_POINTS}点。1点なら押して離す）です`,
      );
    const ms = o.ms === undefined ? (pts.length > 1 ? 500 : 0) : o.ms;
    if (typeof ms !== "number" || !(ms >= 0)) throw bad("ms はかける時間（ミリ秒）です");
    return { [kind]: pts.map(([x, y]) => [x, y]), ms: Math.min(MAX_MOVE_MS, Math.round(ms)) } as BrowserAction;
  }
  if ("screenshot" in o) {
    const name = typeof o.screenshot === "string" ? basename(o.screenshot.trim()) : "";
    if (!/^[^/\\]+\.png$/i.test(name)) throw bad("screenshot は .png で終わるファイル名です");
    return { screenshot: name };
  }
  if ("text" in o) {
    if (typeof o.text !== "string" || !o.text.trim()) throw bad("text は CSS セレクターです");
    return { text: o.text };
  }
  if ("eval" in o) {
    if (typeof o.eval !== "string" || !o.eval.trim()) throw bad("eval は JavaScript の式です");
    return { eval: o.eval };
  }
  if ("reload" in o) return { reload: true };
  throw bad("{ wait } { key } { click } { drag } { touch } { screenshot } { text } { eval } { reload } のどれかです");
}

/**
 * ドラッグとタッチで通る点。点と点の間を、かける時間に合わせて画面の書き換え1回ぶんずつ区切る。
 * 返すのは始めの点のあとに通る点（始めの点は含めない）と、1回ごとに待つ時間
 */
export function movePath(points: [number, number][], ms: number): { path: [number, number][]; pause: number } {
  if (points.length < 2) return { path: [], pause: ms };
  const segs = points.length - 1;
  const frames = Math.max(segs, Math.round(ms / FRAME_MS));
  const per = Math.max(1, Math.round(frames / segs));
  const path: [number, number][] = [];
  for (let i = 0; i < segs; i++) {
    const [ax, ay] = points[i] as [number, number];
    const [bx, by] = points[i + 1] as [number, number];
    for (let k = 1; k <= per; k++) path.push([ax + ((bx - ax) * k) / per, ay + ((by - ay) * k) / per]);
  }
  return { path, pause: ms / path.length };
}

// ---------- キー ----------

interface KeyInfo {
  key: string;
  code: string;
  keyCode: number;
  text?: string;
}

const NAMED: Record<string, KeyInfo> = {
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  Space: { key: " ", code: "Space", keyCode: 32, text: " " },
  " ": { key: " ", code: "Space", keyCode: 32, text: " " },
  Enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  Escape: { key: "Escape", code: "Escape", keyCode: 27 },
  Tab: { key: "Tab", code: "Tab", keyCode: 9 },
  Backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  Shift: { key: "Shift", code: "ShiftLeft", keyCode: 16 },
  Control: { key: "Control", code: "ControlLeft", keyCode: 17 },
  Alt: { key: "Alt", code: "AltLeft", keyCode: 18 },
  Meta: { key: "Meta", code: "MetaLeft", keyCode: 91 },
};

export function keyInfo(k: string): KeyInfo | undefined {
  const named = NAMED[k];
  if (named) return named;
  if (/^[a-zA-Z]$/.test(k)) {
    const u = k.toUpperCase();
    return { key: k, code: `Key${u}`, keyCode: u.charCodeAt(0), text: k };
  }
  if (/^[0-9]$/.test(k)) return { key: k, code: `Digit${k}`, keyCode: k.charCodeAt(0), text: k };
  return undefined;
}

const MOD_BITS: Record<string, number> = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };
const modBits = (ms: string[] = []) => ms.reduce((b, m) => b | (MOD_BITS[m] ?? 0), 0);

// ---------- Chrome とのやり取り ----------

type Msg = {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { message?: string };
  sessionId?: string;
};

class Cdp {
  private n = 0;
  private buf = "";
  private readonly waiting = new Map<number, { ok: (v: unknown) => void; ng: (e: Error) => void }>();
  private readonly listeners: ((m: Msg) => void)[] = [];
  closed = false;
  private readonly proc: ChildProcess;

  constructor(proc: ChildProcess) {
    this.proc = proc;
    const out = proc.stdio[4] as NodeJS.ReadableStream;
    out.setEncoding("utf8");
    out.on("data", (d: string) => {
      this.buf += d;
      let i = this.buf.indexOf("\0");
      while (i >= 0) {
        const line = this.buf.slice(0, i);
        this.buf = this.buf.slice(i + 1);
        i = this.buf.indexOf("\0");
        let m: Msg;
        try {
          m = JSON.parse(line) as Msg;
        } catch {
          continue;
        }
        if (m.id !== undefined) {
          const w = this.waiting.get(m.id);
          this.waiting.delete(m.id);
          if (w) m.error ? w.ng(new Error(m.error.message ?? "Chrome の応答が誤りでした")) : w.ok(m.result);
        } else for (const l of this.listeners) l(m);
      }
    });
    proc.on("exit", () => {
      this.closed = true;
      for (const w of this.waiting.values()) w.ng(new Error("Chrome が終了しました"));
      this.waiting.clear();
    });
  }

  on(l: (m: Msg) => void) {
    this.listeners.push(l);
  }

  send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ): Promise<T> {
    if (this.closed) return Promise.reject(new Error("Chrome が終了しました"));
    const id = ++this.n;
    const input = this.proc.stdio[3] as NodeJS.WritableStream;
    input.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    return new Promise<T>((ok, ng) => this.waiting.set(id, { ok: ok as (v: unknown) => void, ng }));
  }
}

/** 開いた画面（1人なら1つ、2人なら A と B） */
interface Page {
  s<T = Record<string, unknown>>(method: string, params?: Record<string, unknown>): Promise<T>;
  /** 押したままのキー */
  held: Set<string>;
  /** 読み込み直し、終わるまで待つ */
  reload(): Promise<void>;
}

/** 結果の行の頭に付ける、どちらの画面か（1人のときは付けない） */
const tag = (who: Who | undefined) => (who ? `${who}：` : "");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const short = (s: string, n = MAX_TEXT) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function remoteText(a: Record<string, unknown>): string {
  if (a.type === "string") return String(a.value);
  if ("value" in a) return JSON.stringify(a.value);
  return String(a.description ?? a.type ?? "");
}

/**
 * Chrome で作業フォルダの HTML を開き、手順どおりに操作して、結果を返す。
 * people が 2 なら、保存領域を分けた2人分の画面（A と B）に同じ住所を開く。通信の制限は2人とも同じ中継で受ける。
 * root は作業フォルダ。画面の写しは root/.aidc-cache/browser-check/ に置く
 */
export async function checkInBrowser(
  root: string,
  input: BrowserCheckInput & { path: string },
  opts: { chrome?: string; limitSeconds?: number; ports?: number[] } = {},
): Promise<BrowserCheckResult> {
  const chrome = opts.chrome ?? chromePath();
  if (!chrome)
    throw new BrowserInputError(
      "この Mac に Google Chrome が見つかりません。CEOに Chrome を入れてもらうよう、部長に報告してください",
    );
  const realRoot = realpathSync(root);
  // 作業フォルダの HTML を開くときは、確認の間だけ作業フォルダを配る
  const served = input.url ? undefined : await serveFolder(realRoot);
  const ports = [...(served ? [served.port] : []), ...(opts.ports ?? [])];
  // すべての通信を中継に通す（WebSocket もほかのポートに届かせない。技術検証 M18 t5）
  const proxyBlocked: string[] = [];
  const proxy = await guardProxy(ports, (t) => proxyBlocked.push(t));
  const profile = ownTmp("aidc-chrome-");
  const proc = spawn(
    chrome,
    [
      "--headless=new",
      "--remote-debugging-pipe",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-sync",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-default-apps",
      "--disable-features=Translate,MediaRouter,OptimizationHints",
      "--mute-audio",
      // 名前の解決をすべて止める（この Mac の中の住所だけは、作業フォルダを配る住所と社員のサーバーのために残す。ポートは Fetch で絞る）
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1, EXCLUDE [::1]",
      // この Mac の中の通信も含めて、すべて中継を通す（<-loopback> で、この Mac の中を中継の外にする既定を外す）
      `--proxy-server=http://127.0.0.1:${proxy.port}`,
      "--proxy-bypass-list=<-loopback>",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], detached: true },
  );
  const res: BrowserCheckResult = {
    version: "",
    url: "",
    steps: [],
    console: [],
    errors: [],
    blocked: [],
    shots: [],
    timedOut: false,
  };
  const cdp = new Cdp(proc);
  const limit = (opts.limitSeconds ?? BROWSER_LIMIT_SECONDS) * 1000;
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, ng) => {
    timer = setTimeout(() => {
      res.timedOut = true;
      ng(new Error(`時間の上限（${Math.round(limit / 1000)}秒）を超えたので止めました`));
    }, limit);
  });
  const pushLog = (list: string[], s: string) => {
    if (list.length < MAX_LOGS) list.push(short(s, 500));
    else if (list.length === MAX_LOGS) list.push("（これより後は省略）");
  };
  try {
    await Promise.race([deadline, run()]);
  } catch (e) {
    res.steps.push(`止まりました：${(e as Error).message}`);
  } finally {
    clearTimeout(timer);
    try {
      if (proc.pid) process.kill(-proc.pid, "SIGTERM");
    } catch {}
    await Promise.race([new Promise((r) => proc.once("exit", r)), sleep(3000)]);
    // 本体が終わっても描画・GPU などの子のプロセスが残り、プロフィールに書き込むことがある。
    // グループごと止めてから、書き込みと重なっても消し切れるよう何度か試す
    try {
      if (proc.pid) process.kill(-proc.pid, "SIGKILL");
    } catch {}
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {}
    served?.server.closeAllConnections();
    served?.server.close();
    proxy.close();
    // 中継で断ったもの（WebSocket など、Fetch を通らない通信）のうち、この Mac の中の別のポートへのものを足す。
    // 外の住所へのものは Chrome 自身の裏の通信が多く、ページの通信は Fetch の記録に出るため、混ぜない
    for (const t of new Set(proxyBlocked)) {
      const local = (() => {
        try {
          return LOCAL_HOSTS.has(new URL(/^[a-z]+:\/\//.test(t) ? t : `http://${t}`).hostname);
        } catch {
          return false;
        }
      })();
      if (local && !res.blocked.includes(t)) pushLog(res.blocked, `中継で断った（WebSocket など）：${t}`);
    }
  }
  return res;

  async function run() {
    const ver = await cdp.send<{ product?: string }>("Browser.getVersion");
    res.version = String(ver.product ?? "").replace(/^(Headless)?Chrome\//, "Chrome ");
    const rel = relative(realRoot, input.path).split(sep).map(encodeURIComponent).join("/");
    res.url = `${input.url ?? `http://127.0.0.1:${served?.port}/${rel}`}${input.suffix ?? ""}`;
    const pages = new Map<Who | undefined, Page>();
    for (const who of input.people === 2 ? PEOPLE : [undefined]) pages.set(who, await openPage(who));

    for (const [i, st] of (input.steps ?? []).entries()) {
      if ("wait" in st) {
        await sleep(st.wait * 1000);
        res.steps.push(`${i + 1}. ${st.wait}秒待った`);
        continue;
      }
      const page = pages.get(st.who);
      if (!page) throw new Error(`${i + 1} 番目の手順の画面がありません`);
      await act(page, st, `${i + 1}. ${tag(st.who)}`);
    }
    await sleep(200);
  }

  /** 画面を1つ用意して開く。who があれば、保存領域とログインをほかの画面と分ける */
  async function openPage(who: Who | undefined): Promise<Page> {
    const context = who && (await cdp.send<{ browserContextId: string }>("Target.createBrowserContext"));
    const { targetId } = await cdp.send<{ targetId: string }>("Target.createTarget", {
      url: "about:blank",
      ...(context && { browserContextId: context.browserContextId }),
    });
    const { sessionId: sid } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    const s = <T = Record<string, unknown>>(m: string, p: Record<string, unknown> = {}) => cdp.send<T>(m, p, sid);
    const at = tag(who);
    let loaded = 0;
    cdp.on((m) => {
      if (m.sessionId !== sid || !m.params) return;
      const p = m.params;
      if (m.method === "Page.loadEventFired") loaded++;
      else if (m.method === "Runtime.consoleAPICalled") {
        const args = (p.args as Record<string, unknown>[]).map(remoteText).join(" ");
        pushLog(
          p.type === "error" || p.type === "assert" ? res.errors : res.console,
          `${at}console.${p.type}: ${args}`,
        );
      } else if (m.method === "Runtime.exceptionThrown") {
        const d = p.exceptionDetails as {
          text?: string;
          exception?: { description?: string };
          url?: string;
          lineNumber?: number;
        };
        const where = d.url ? ` (${basename(d.url)}:${(d.lineNumber ?? 0) + 1})` : "";
        pushLog(res.errors, `${at}例外：${d.exception?.description ?? d.text ?? ""}${where}`);
      } else if (m.method === "Log.entryAdded") {
        const e = p.entry as { level?: string; text?: string; url?: string; source?: string };
        // ページが指定していなくても Chrome が読みにいくアイコンが無いだけのものは、エラーに混ぜない
        if (e.source === "network" && /\/favicon\.ico(\?|$)/.test(e.url ?? "")) return;
        if (e.level === "error")
          pushLog(res.errors, `${at}${e.source ?? "log"}: ${e.text ?? ""}${e.url ? ` ${e.url}` : ""}`);
        else if (e.level === "warning") pushLog(res.console, `${at}${e.source ?? "log"} の警告: ${e.text ?? ""}`);
      } else if (m.method === "Fetch.requestPaused") {
        const req = p.request as { url: string };
        const id = p.requestId as string;
        let ok = requestAllowed(req.url, ports);
        if (req.url.startsWith("file:")) {
          try {
            const f = fileURLToPath(req.url.replace(/[?#].*$/, ""));
            ok = inside(realRoot, existsSync(f) ? realpathSync(f) : resolve(f));
          } catch {
            ok = false;
          }
        }
        if (ok) void s("Fetch.continueRequest", { requestId: id }).catch(() => {});
        else {
          pushLog(res.blocked, `${at}${req.url}`);
          void s("Fetch.failRequest", { requestId: id, errorReason: "BlockedByClient" }).catch(() => {});
        }
      }
    });
    await s("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
    await s("Page.enable");
    await s("Runtime.enable");
    await s("Log.enable");
    await s("Emulation.setDeviceMetricsOverride", {
      width: input.width,
      height: input.height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    // タッチを送る手順があるときは、開く前に指で触れる画面として見せる（ページが読み込みのときに確かめるため）
    if ((input.steps ?? []).some((st) => "touch" in st && st.who === who))
      await s("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
    // 手前にある画面として動かす。後ろに回った画面では入力欄や描画が止まるアプリがあり、
    // 1人分の画面でも、矢印キーを押し続けると描画が止まるため（技術検証 M27 t6）
    await s("Emulation.setFocusEmulationEnabled", { enabled: true });
    const waitLoad = async (before: number) => {
      for (let t = 0; t < 150 && loaded <= before; t++) await sleep(100);
      if (loaded <= before) res.steps.push(`${at}読み込みの完了を15秒待ちましたが、届きませんでした`);
    };
    const before = loaded;
    const nav = await s<{ errorText?: string }>("Page.navigate", { url: res.url });
    if (nav.errorText) throw new Error(`${at}開けませんでした：${nav.errorText}`);
    await waitLoad(before);
    res.steps.push(
      `${at}開いた：${input.url ?? relative(realRoot, input.path)}${input.suffix ?? ""}（${input.width}×${input.height}）`,
    );

    return {
      s,
      held: new Set(),
      reload: async () => {
        const b = loaded;
        await s("Page.reload");
        await waitLoad(b);
      },
    };
  }

  /** 1つの手順を行い、結果を残す。n は結果の行の頭（番号と、2人のときはどちらの画面か。空白かコロンで終わる） */
  async function act({ s, held, reload }: Page, st: BrowserStep, n: string) {
    if ("key" in st) {
      const k = keyInfo(st.key) as KeyInfo;
      const mods = modBits([...(st.modifiers ?? []), ...[...held].filter((h) => h in MOD_BITS)]);
      const base = {
        key: k.key,
        code: k.code,
        windowsVirtualKeyCode: k.keyCode,
        nativeVirtualKeyCode: k.keyCode,
        modifiers: mods,
      };
      if (st.action !== "up") {
        await s("Input.dispatchKeyEvent", { ...base, type: k.text ? "keyDown" : "rawKeyDown", text: k.text });
        if (st.action === "down") held.add(k.key);
      }
      if (st.action !== "down") {
        await s("Input.dispatchKeyEvent", { ...base, type: "keyUp" });
        held.delete(k.key);
      }
      res.steps.push(
        `${n}キー ${st.key}${st.action === "press" ? "" : ` を${st.action === "down" ? "押したまま" : "離した"}`}`,
      );
    } else if ("click" in st) {
      const [x, y] = st.click;
      await s("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
      await s("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
      await s("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
      res.steps.push(`${n}(${x}, ${y}) を押した`);
    } else if ("drag" in st) {
      const [[x0, y0]] = st.drag as [[number, number]];
      const { path, pause } = movePath(st.drag, st.ms);
      await s("Input.dispatchMouseEvent", { type: "mouseMoved", x: x0, y: y0 });
      await s("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: x0,
        y: y0,
        button: "left",
        buttons: 1,
        clickCount: 1,
      });
      for (const [x, y] of path) {
        await sleep(pause);
        await s("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "left", buttons: 1 });
      }
      const [x1, y1] = st.drag[st.drag.length - 1] as [number, number];
      await s("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: x1,
        y: y1,
        button: "left",
        buttons: 0,
        clickCount: 1,
      });
      res.steps.push(`${n}(${x0}, ${y0}) から (${x1}, ${y1}) までドラッグした（${st.ms}ミリ秒）`);
    } else if ("touch" in st) {
      const [[x0, y0]] = st.touch as [[number, number]];
      const { path, pause } = movePath(st.touch, st.ms);
      await s("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x0, y: y0, id: 1 }] });
      if (!path.length) await sleep(pause);
      for (const [x, y] of path) {
        await sleep(pause);
        await s("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y, id: 1 }] });
      }
      await s("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      const [x1, y1] = st.touch[st.touch.length - 1] as [number, number];
      res.steps.push(
        st.touch.length > 1
          ? `${n}指で (${x0}, ${y0}) から (${x1}, ${y1}) までなぞった（${st.ms}ミリ秒）`
          : `${n}指で (${x0}, ${y0}) を押した${st.ms ? `（${st.ms}ミリ秒）` : ""}`,
      );
    } else if ("screenshot" in st) {
      const { data } = await s<{ data: string }>("Page.captureScreenshot", { format: "png" });
      const { path, rel } = shotFile(
        realRoot,
        SHOT_DIR,
        // 2人が同じ名前で撮っても、片方が消えないようにする
        st.who ? `${st.who}-${st.screenshot}` : st.screenshot,
      );
      writeFileSync(path, Buffer.from(data, "base64"));
      res.shots.push(rel);
      res.steps.push(`${n}スクリーンショットを ${rel} に置いた`);
    } else if ("text" in st) {
      const r = await s<{ result: Record<string, unknown> }>("Runtime.evaluate", {
        expression: `(() => { const e = document.querySelector(${JSON.stringify(st.text)}); return e ? e.innerText : null; })()`,
        returnByValue: true,
      });
      const v = r.result.value;
      res.steps.push(`${n}${st.text} の文字：${v === null ? "（見つかりません）" : short(String(v))}`);
    } else if ("eval" in st) {
      const r = await s<{
        result: Record<string, unknown>;
        exceptionDetails?: { exception?: { description?: string }; text?: string };
      }>("Runtime.evaluate", { expression: st.eval, returnByValue: true, awaitPromise: true, timeout: 30000 });
      const out = r.exceptionDetails
        ? `例外：${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? ""}`
        : remoteText(r.result);
      res.steps.push(`${n}式の結果：${short(out)}`);
    } else if ("reload" in st) {
      await reload();
      res.steps.push(`${n}読み込み直した`);
    }
  }
}

/** 結果を、AIに返す文章にする */
export function resultText(r: BrowserCheckResult): string {
  const list = (title: string, xs: string[], none: string) =>
    [`【${title}】${xs.length ? `${xs.length}件` : none}`, ...xs.map((x) => `- ${x}`)].join("\n");
  return [
    `【Chrome の版】${r.version || "（分かりませんでした）"}（画面を出さずに起動。音は消しています）`,
    `【開いた場所】${r.url}`,
    "【手順】",
    ...r.steps.map((x) => `- ${x}`),
    list("ページのエラー", r.errors, "0件"),
    list("コンソールの出力（エラー以外）", r.console, "0件"),
    list("止めた通信・作業フォルダの外の読み込み", r.blocked, "0件"),
    r.shots.length
      ? `【スクリーンショット】${r.shots.join("、")}（作業フォルダの中。Read で見られます。成果物にするときは submit_report の files に入れます）`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}

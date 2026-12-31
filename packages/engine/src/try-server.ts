import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { createServer as createTcp, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
import { type Listener, ServerWatch } from "./devenv.ts";
import { runFenced } from "./fence.ts";

// サーバーが要るアプリのプレビュー（Q122 (13)、v0.139）。
// ・サーバーは、組み立てと同じ AIDC のサンドボックスの中で動かす。待ち受けてよいのは AIDC が決めた1つのポートだけで、
//   外への通信と、この Mac の中のほかのサーバーへの通信はできない（決まりは fence.ts）
// ・サンドボックスでは 0.0.0.0（この Mac の外からつながる住所）での待ち受けを止められないため、開く前と動いている間に見張る
// ・画面には、AIDC の中継の住所だけを見せる。中継は、ほかのサイトのページからの求めを断る

/** 動かせない理由（AIと画面に、そのまま示せる文） */
export class TryError extends Error {
  constructor(
    message: string,
    /** 組み立て・サーバーの出力の終わりの部分 */
    readonly log = "",
  ) {
    super(message);
  }
}

/** サーバーを始めてから、最初の画面が返るまでの上限 */
export const SERVER_READY_MS = 30_000;
/** 返事はあるのに画面（HTML）ではないとき、待つ時間 */
const NOT_PAGE_MS = 5_000;
/** 見張りの間隔 */
const WATCH_MS = 1_000;

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 空いているポートを1つ選ぶ */
const freePort = () =>
  new Promise<number>((done, fail) => {
    const s = createTcp();
    s.once("error", fail);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => done(port));
    });
  });

interface Target {
  /** 待ち受けている住所（localhost で待ち受けると ::1 になることがある） */
  host: string;
  port: number;
}

/** 最初の画面が返るか。つながらなければ undefined。中の別の場所へ移すもの（/ → /login など）はたどる */
async function firstPage(t: Target): Promise<{ page: boolean; status: number } | undefined> {
  const own = `127.0.0.1:${t.port}`;
  let path = "/";
  for (let i = 0; i < 5; i++) {
    const r = await new Promise<{ status: number; type: string; location?: string } | undefined>((done) => {
      const req = httpRequest(
        { ...t, path, agent: false, timeout: 5_000, headers: { host: own, accept: "text/html" } },
        (res) => {
          done({
            status: res.statusCode ?? 0,
            type: String(res.headers["content-type"] ?? ""),
            location: res.headers.location,
          });
          res.destroy();
        },
      );
      req.on("timeout", () => req.destroy());
      req.on("error", () => done(undefined));
      req.end();
    });
    if (!r) return undefined;
    if (r.status >= 300 && r.status < 400 && r.location) {
      // ほかの住所へ移すものはたどらない（AIDC が代わりに外へつながないため）
      const next = URL.parse(r.location, `http://${own}${path}`);
      if (next?.protocol !== "http:" || next.host !== own) return { page: false, status: r.status };
      path = next.pathname + next.search;
      continue;
    }
    return { page: r.status < 400 && /^text\/html\b/i.test(r.type), status: r.status };
  }
  return { page: false, status: 310 };
}

export interface AppServer extends Target {
  /** 終わったとき。AIDC が止めたなら undefined、自分で止まったなら理由と出力 */
  over: Promise<{ reason: string; log: string } | undefined>;
  /** 止めて、残ったプロセスが無くなるまで待つ */
  stop(): Promise<void>;
}

/** サーバーをサンドボックスの中で始め、最初の画面が返るまで待つ。できなければ止めて、理由を投げる */
export async function startServer(o: {
  work: string;
  cwd: string;
  command: string;
  node: string;
  signal?: AbortSignal;
  /** 出力の秘密の値を伏せる */
  mask?(text: string): string;
  readyMs?: number;
  env?: Record<string, string>;
}): Promise<AppServer> {
  o.signal?.throwIfAborted();
  const port = await freePort();
  const ac = new AbortController();
  const signal = o.signal ? AbortSignal.any([ac.signal, o.signal]) : ac.signal;
  let blocked: string | undefined;
  let stopping = false;
  let watch: ServerWatch | undefined;
  let output = "";
  const log = () => o.mask?.(output.trim()) ?? output.trim();
  let done = false;
  const over = runFenced({
    work: o.work,
    cwd: o.cwd,
    command: o.command,
    node: o.node,
    port,
    signal,
    env: { ...o.env, PORT: String(port), HOST: "127.0.0.1", HOSTNAME: "127.0.0.1" },
    onOutput: (tail) => {
      output = tail;
    },
    onStart: (pid) => {
      watch = new ServerWatch({
        rootPid: pid,
        ownRoot: true,
        cwd: o.work,
        onBlocked: (l: Listener) => {
          blocked = `サーバーが、この Mac の外からもつながる住所（${l.host}:${l.port}）で待ち受けたため、止めました。127.0.0.1 だけで待ち受けるように直してください`;
          ac.abort();
        },
      }).start(WATCH_MS);
    },
  }).then(
    (r) => {
      watch?.stop();
      done = true;
      if (!blocked && (stopping || o.signal?.aborted)) return undefined;
      return {
        reason: blocked ?? `サーバーが止まりました${r.code === null ? "" : `（終了コード ${r.code}）`}`,
        log: log(),
      };
    },
    (e) => {
      watch?.stop();
      done = true;
      return { reason: "サーバーを始められませんでした", log: String(e).slice(0, 500) };
    },
  );
  const stop = async () => {
    stopping = true;
    // 親から外れたものも見分けられるよう、元のプロセスが残っているうちに見張りから止める
    watch?.stop();
    ac.abort();
    await over;
  };

  const until = Date.now() + (o.readyMs ?? SERVER_READY_MS);
  let answered: { status: number; at: number } | undefined;
  try {
    while (!done) {
      for (const host of ["127.0.0.1", "::1"]) {
        const r = await firstPage({ host, port });
        if (!r) continue;
        if (!r.page) {
          answered = { status: r.status, at: answered?.at ?? Date.now() };
          continue;
        }
        // 開く前に、外からつながる住所で待ち受けていないことと、答えたのがこのサーバーであることを確かめる
        watch?.tick();
        if (blocked || done) break;
        if (!watch?.ports().includes(port)) throw new TryError("ほかのプログラムが、同じポートを使っています", log());
        return { host, port, over, stop };
      }
      if (blocked || done) break;
      if (answered && Date.now() - answered.at > NOT_PAGE_MS)
        throw new TryError(
          `サーバーは動きましたが、最初の画面（/）に HTML が返りませんでした（HTTP ${answered.status}）。画面とサーバーを1つのポートで配るようにしてください`,
          log(),
        );
      if (Date.now() > until)
        throw new TryError(
          `サーバーを始めましたが、${Math.round((o.readyMs ?? SERVER_READY_MS) / 1000)}秒たっても画面が返りませんでした。環境変数 PORT の番号で待ち受けるようにしてください（ほかのポートは使えません）`,
          log(),
        );
      await pause(150);
    }
    const r = await over;
    // CEO が中止したときは、呼んだ側が見分ける
    o.signal?.throwIfAborted();
    throw new TryError(r?.reason ?? "サーバーを始められませんでした", r?.log ?? log());
  } catch (e) {
    await stop();
    throw e;
  }
}

/** 中継で次に渡さない、つながりごとの見出し */
const HOP = ["connection", "keep-alive", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade"];
const forward = (h: IncomingHttpHeaders, keep: string[] = []) =>
  Object.fromEntries(Object.entries(h).filter(([k]) => keep.includes(k) || !HOP.includes(k)));

/**
 * 受けてよい求めか。own は中継の住所。
 * ほかの名前の住所（外のページが 127.0.0.1 を指させたもの）と、ほかのサイトのページ（この Mac の別のポートのものも）からは受けない。
 * どこからの求めかはブラウザが付ける Sec-Fetch-Site で見る。無いときは Origin で見る
 */
export function fromOwnPage(h: IncomingHttpHeaders, own: string, socket: boolean): boolean {
  if (h.host !== own) return false;
  // WebSocket はほかのサイトのページからもつなげてしまうため、Origin が無いものも断る
  if (socket) return h.origin === `http://${own}`;
  const site = h["sec-fetch-site"];
  if (site) return site === "same-origin" || site === "none";
  return !h.origin || h.origin === `http://${own}`;
}

const POLICY = "camera=(), microphone=(), geolocation=(), display-capture=(), usb=(), hid=(), serial=(), bluetooth=()";

/** スマホ・タブレットに渡すときの決まり（try-remote.ts） */
export interface RemoteRules {
  /** 通してよい求めなら、それを出した端末と、鍵を除いた道のりを返す。socket は WebSocket のとき。app は iPhone・iPad のアプリからのもの */
  allow(req: IncomingMessage, socket: boolean): { device: string; path: string; app?: boolean } | undefined;
  /** サーバーに渡す見出し（AIDC の合言葉や、だれが開いているかを渡さない） */
  request(h: IncomingHttpHeaders, app: boolean): OutgoingHttpHeaders;
  /** 端末に返す見出し */
  response(h: IncomingHttpHeaders, page: boolean): OutgoingHttpHeaders;
  /** ページに差し込む */
  page(html: string): string;
}

/** ページに仕組みを差し込むために、まとめて受け取る大きさの上限 */
const PAGE_MAX = 20_000_000;
const UNZIP: Record<string, typeof gunzipSync> = { gzip: gunzipSync, br: brotliDecompressSync, deflate: inflateSync };

export interface ServerRelay {
  port: number;
  close(): void;
  /** 使えなくなった端末の、つながっているものを切る */
  cut(alive: (device: string) => boolean): void;
  /** iPhone・iPad のアプリからつながったままの WebSocket の数 */
  apps(): number;
}

/** 画面と WebSocket を1つの住所にまとめて、サーバーに渡す。remote があれば、登録した端末にだけ渡す */
export function relayTo(target: Target, port = 0, remote?: RemoteRules): Promise<ServerRelay> {
  const owners = new Map<Duplex | ServerResponse, string>();
  const ownedBy = (s: Duplex | ServerResponse, device: string) => {
    owners.set(s, device);
    s.once("close", () => owners.delete(s));
  };
  const toServer = (h: IncomingHttpHeaders, app: boolean, keep?: string[]) => {
    const f = forward(h, keep);
    return remote ? remote.request(f, app) : f;
  };
  const fromApp = new Set<Duplex>();
  const sockets = new Set<Duplex>();
  const track = (s: Duplex) => {
    sockets.add(s);
    s.once("close", () => sockets.delete(s));
    s.on("error", () => s.destroy());
  };
  const own = (s: Duplex) => `127.0.0.1:${(s as Socket).localPort}`;
  const server: Server = createServer((req, res) => {
    const fail = (code: number, text: string) => {
      if (res.headersSent) return res.destroy();
      res.writeHead(code, { "content-type": "text/plain; charset=utf-8" });
      res.end(text);
    };
    if (!req.url?.startsWith("/")) return fail(403, "使えません");
    let path = req.url;
    let app = false;
    if (remote) {
      const ok = remote.allow(req, false);
      if (!ok) return fail(403, "使えません");
      path = ok.path;
      app = Boolean(ok.app);
      ownedBy(res, ok.device);
      const method = req.headers["access-control-request-method"];
      // だれでもない接続元からの書き込みの前に、ブラウザが聞いてくるもの。アプリのサーバーは答え方を知らないので、ここで答える
      if (req.method === "OPTIONS" && method) {
        res.writeHead(204, {
          ...remote.response({}, false),
          "access-control-allow-methods": method,
          "access-control-allow-headers": req.headers["access-control-request-headers"] ?? "",
        });
        return res.end();
      }
    } else if (!fromOwnPage(req.headers, own(req.socket), false)) return fail(403, "使えません");
    const up = httpRequest(
      { ...target, method: req.method, path, headers: toServer(req.headers, app), agent: false },
      (r) => {
        const code = r.statusCode ?? 502;
        r.on("error", () => res.destroy());
        if (!remote) {
          res.writeHead(code, { ...forward(r.headers), "permissions-policy": POLICY });
          r.pipe(res);
          return;
        }
        const page = !app && /^text\/html\b/i.test(String(r.headers["content-type"] ?? ""));
        const headers = remote.response(forward(r.headers), page);
        if (!page || req.method === "HEAD") {
          res.writeHead(code, headers);
          r.pipe(res);
          return;
        }
        const parts: Buffer[] = [];
        let size = 0;
        r.on("data", (d: Buffer) => {
          size += d.length;
          if (size > PAGE_MAX) up.destroy(new Error("ページが大きすぎます"));
          else parts.push(d);
        });
        r.on("end", () => {
          let raw = Buffer.concat(parts);
          try {
            const unzip = UNZIP[String(r.headers["content-encoding"] ?? "").toLowerCase()];
            if (unzip) raw = unzip(raw, { maxOutputLength: PAGE_MAX });
          } catch {
            return fail(502, "ページを読めませんでした");
          }
          const body = Buffer.from(remote.page(raw.toString("utf8")));
          delete headers["content-encoding"];
          res.writeHead(code, { ...headers, "content-length": body.length });
          res.end(body);
        });
      },
    );
    up.on("error", () => fail(502, "サーバーから返事がありません"));
    res.on("close", () => up.destroy());
    req.pipe(up);
  });
  server.on("upgrade", (req: IncomingMessage, client: Duplex, head: Buffer) => {
    track(client);
    const refuse = (code: number, text: string) =>
      client.end(`HTTP/1.1 ${code} ${text}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`);
    const ws = String(req.headers.upgrade).toLowerCase() === "websocket";
    if (!ws || !req.url?.startsWith("/")) return refuse(403, "Forbidden");
    let path = req.url;
    let app = false;
    if (remote) {
      const ok = remote.allow(req, true);
      if (!ok) return refuse(403, "Forbidden");
      ownedBy(client, ok.device);
      path = ok.path;
      app = Boolean(ok.app);
    } else if (!fromOwnPage(req.headers, own(client), true)) return refuse(403, "Forbidden");
    const up = httpRequest({
      ...target,
      method: req.method,
      path,
      headers: toServer(req.headers, app, ["connection", "upgrade"]),
      agent: false,
    });
    client.once("close", () => up.destroy());
    up.on("error", () => client.destroy());
    up.on("response", (r) => {
      r.resume();
      refuse(r.statusCode ?? 502, "Refused");
    });
    up.on("upgrade", (r: IncomingMessage, sock: Duplex, first: Buffer) => {
      track(sock);
      if (app) {
        fromApp.add(client);
        client.once("close", () => fromApp.delete(client));
      }
      const lines = [`HTTP/1.1 101 Switching Protocols`];
      for (let i = 0; i + 1 < r.rawHeaders.length; i += 2) {
        const name = String(r.rawHeaders[i]);
        if (!remote || /^(upgrade|connection|sec-websocket-.+)$/i.test(name))
          lines.push(`${name}: ${r.rawHeaders[i + 1]}`);
      }
      client.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (first.length) client.write(first);
      if (head.length) sock.write(head);
      sock.once("close", () => client.destroy());
      client.once("close", () => sock.destroy());
      sock.pipe(client);
      client.pipe(sock);
    });
    up.end();
  });
  return new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(port, "127.0.0.1", () => {
      done({
        port: (server.address() as AddressInfo).port,
        cut: (alive) => {
          for (const [s, device] of [...owners]) if (!alive(device)) s.destroy();
        },
        apps: () => fromApp.size,
        close: () => {
          // つながったままの WebSocket は closeAllConnections では切れない
          for (const s of sockets) s.destroy();
          server.closeAllConnections();
          server.close();
        },
      });
    });
  });
}

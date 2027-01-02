import { randomBytes } from "node:crypto";
import type { IncomingHttpHeaders, IncomingMessage, OutgoingHttpHeaders } from "node:http";
import { serveFolder } from "./serve-folder.ts";
import { type AppServer, type RemoteRules, relayTo } from "./try-server.ts";

// プレビューを、スマホ・タブレットから開く（Q122 の (7)。技術検証 spikes/m17/t5〜t8）。
// スマホでは Electron の窓のように通信を止められないので、ブラウザの決まりで分ける。
// ・AIDC の画面の枠の中に「だれでもない接続元」（sandbox に allow-same-origin を付けない）として開く。
//   AIDC と同じ名前で配るため、これがないとクッキーを書かれ、AIDC の画面まで開けなくされる
// ・つなげる先は名前で書く。この形では 'self' が、同じ名前の別のポート（AIDC の口）にも当たる
// ・WebRTC はブラウザの決まりで止められない。ページの先頭で消し、取り戻せる入れ子の枠を作られた直後に外す
// ・先読みの接続（preconnect）だけは止められない。開く前に、個人情報を入力しないことを画面で示す
//
// サーバーが要るアプリ（Q122 (13) の (f)。技術検証 spikes/m25/d1）は、その前に中継を置く。
// ・WebSocket と書き込みには Origin が「null」としか付かず、同じ端末のほかのページと見分けられない（Chrome は Referer も付けない）。
//   端末ごとの鍵を AIDC の画面から枠に渡し、鍵のあるものだけを通す。鍵で端末が分かるので、登録を解いたら、その端末のものだけを切れる
// ・iPhone・iPad のアプリ（Expo Go・インストールしたアプリ。(g)）には AIDC のクッキーがないため、鍵を含む別の住所（/aidc-app/<鍵>）を渡す。
//   ブラウザのページには使わせない（spikes/m25/f1）
// ・AIDC と同じ名前で配るため、AIDC の合言葉のクッキーが付いてくる。社員のサーバーには渡さず、サーバーが書くクッキーも端末に返さない

/** スマホに中継する口（Tailscale。packages/service の tailscale.ts） */
export interface TryRelay {
  /** この Mac の中の番号を、登録した端末から届く住所に中継する */
  open(localPort: number): Promise<OpenRelay>;
}
export interface OpenRelay {
  /** スマホから開く住所（例 https://pc.tailnet.ts.net:8443/） */
  url: string;
  /** その番地の端末が持つ、ほかの番地（IPv4 と IPv6）。つなぎ方が途中で変わっても同じ端末と分かるようにする */
  addresses(ip: string): string[];
  /** 中継が切れたとき */
  onClose(fn: () => void): void;
  close(): Promise<void>;
}

/** 端末の見分け（合言葉のクッキーから端末を引く。登録を解いたか、止めたときは undefined） */
export interface TryGate {
  device(cookie: string | undefined): string | undefined;
  active(deviceId: string): boolean;
  /** 登録や設定が変わったときに知らせる。やめる関数を返す */
  watch?(fn: () => void): () => void;
}

/** アプリのページに付ける守り。origin はアプリの住所、aidc は AIDC の画面の住所。server ならそのサーバーへの WebSocket を許す */
export const pagePolicy = (origin: string, aidc: string, server = false) =>
  [
    "sandbox allow-scripts allow-forms",
    `default-src ${origin} data: blob: 'unsafe-inline' 'unsafe-eval'`,
    // https の住所を許しても、wss は許したことにならない
    ...(server ? [`connect-src ${origin} ${origin.replace(/^http/, "ws")} data: blob:`] : []),
    "frame-src 'none'",
    "object-src 'none'",
    "worker-src blob:",
    `form-action ${origin}`,
    `base-uri ${origin}`,
    `frame-ancestors ${aidc}`,
  ].join("; ");
/** ページ以外（画像として開いた SVG など）は、それだけで開かれてもスクリプトを動かさない */
const FILE_POLICY = "sandbox; default-src 'none'; style-src 'unsafe-inline'";
const DENY = [
  "camera",
  "microphone",
  "geolocation",
  "display-capture",
  "usb",
  "hid",
  "serial",
  "bluetooth",
  "publickey-credentials-get",
  "publickey-credentials-create",
]
  .map((k) => `${k}=()`)
  .join(", ");

/**
 * アプリのどのスクリプトよりも先に動かすもの。
 * 1. WebRTC を消し、取り戻せる入れ子の枠と、先読みの接続の指定を、足された直後に外す
 * 2. この形では使えない localStorage などの代わりを置く。中身は AIDC の画面が枠の名前（window.name）で渡し、変わるたびに受け取る。
 *    枠の名前は、アプリが自分で読み直しても残る
 * 3. 使えないものに触れたときに、アプリが止まらないようにする
 * 4. アプリ自身のサーバーへの WebSocket と書き込みに、端末の鍵を付ける
 * 5. 人が触ったことを AIDC の画面に知らせる（アプリが自動で送る通信は、触ったことに数えない）
 */
const PRELUDE = `<script>(() => {
const drop = (o, k) => { try { delete o[k]; } catch {} };
for (const k of Object.getOwnPropertyNames(window)) if (/^(webkit|moz)?RTC/.test(k)) drop(window, k);
const bad = "iframe,frame,object,embed,link[rel~=preconnect i],link[rel~=dns-prefetch i]";
const seen = new WeakSet();
const Watcher = MutationObserver;
const sweep = (n) => {
  if (n.nodeType !== 1 && n.nodeType !== 11) return;
  if (n.matches && n.matches(bad)) return n.remove();
  for (const x of n.querySelectorAll(bad)) x.remove();
  if (n.shadowRoot) watch(n.shadowRoot);
  for (const x of n.querySelectorAll("*")) if (x.shadowRoot) watch(x.shadowRoot);
};
const watch = (root) => {
  if (seen.has(root)) return;
  seen.add(root);
  new Watcher((list) => {
    for (const m of list) {
      if (m.type === "attributes") sweep(m.target);
      else for (const n of m.addedNodes) sweep(n);
    }
  }).observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["rel", "src", "srcdoc"] });
  if (root !== document) sweep(root);
};
watch(document);
const attach = Element.prototype.attachShadow;
Element.prototype.attachShadow = function (o) { const s = attach.call(this, o); watch(s); return s; };

const up = parent;
const post = up.postMessage.bind(up);
const store = (first, save) => {
  const m = new Map(Object.entries(first).map(([k, v]) => [k, String(v)]));
  const api = {
    getItem: (k) => m.get(String(k)) ?? null,
    setItem: (k, v) => { m.set(String(k), String(v)); save(m); },
    removeItem: (k) => { if (m.delete(String(k))) save(m); },
    clear: () => { m.clear(); save(m); },
    key: (i) => [...m.keys()][i] ?? null,
  };
  return new Proxy(api, {
    get: (t, k) => (k === "length" ? m.size : typeof k === "string" && !(k in t) ? m.get(k) : t[k]),
    set: (t, k, v) => { t.setItem(k, v); return true; },
    has: (t, k) => k in t || m.has(k),
    deleteProperty: (t, k) => { t.removeItem(k); return true; },
    ownKeys: () => [...m.keys()],
    getOwnPropertyDescriptor: (t, k) => m.has(k) ? { value: m.get(k), enumerable: true, configurable: true, writable: true } : undefined,
  });
};
let given = {};
try { given = JSON.parse(window.name || "{}") || {}; } catch {}
const now = { all: given.all || {}, session: given.session || {}, key: given.key };
const put = (o, k, value) => { try { Object.defineProperty(o, k, { value, configurable: true }); } catch {} };
const box = (name, kind, part) => {
  let waiting = false;
  put(window, name, store(now[part], (m) => {
    if (waiting) return;
    waiting = true;
    queueMicrotask(() => { waiting = false; const all = now[part] = Object.fromEntries(m); window.name = JSON.stringify(now); post({ aidcTry: kind, all }, "*"); });
  }));
};
box("localStorage", "store", "all");
box("sessionStorage", "session", "session");
if (now.key) {
  const keyed = (url, ws) => {
    const u = new URL(url, document.baseURI);
    if (u.host !== location.host) return u.href;
    if (ws) u.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const q = u.search.replace(/[?&]aidc-try=[\\w-]+$/, "");
    u.search = q + (q ? "&" : "?") + "aidc-try=" + now.key;
    return u.href;
  };
  const writes = (m) => !/^(get|head)$/i.test(m || "get");
  const Native = WebSocket;
  put(window, "WebSocket", class WebSocket extends Native {
    constructor(url, protocols) {
      if (protocols === undefined) super(keyed(url, true)); else super(keyed(url, true), protocols);
    }
  });
  const get = fetch.bind(window);
  put(window, "fetch", async (to, o) => {
    const r = to instanceof Request ? to : undefined;
    const method = (o && o.method) || (r ? r.method : "GET");
    if (!writes(method)) return get(to, o);
    if (!r) return get(keyed(to), o);
    const body = o && o.body !== undefined ? o.body : await r.arrayBuffer();
    return get(keyed(r.url), { headers: r.headers, signal: r.signal, redirect: r.redirect, ...o, method, body });
  });
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, to, ...rest) { return open.call(this, m, writes(m) ? keyed(to) : to, ...rest); };
  const beacon = navigator.sendBeacon && navigator.sendBeacon.bind(navigator);
  if (beacon) put(navigator, "sendBeacon", (to, d) => beacon(keyed(to), d));
  const mark = (form, by) => {
    if (!writes((by && by.getAttribute("formmethod")) || form.getAttribute("method"))) return;
    const [at, k] = by && by.hasAttribute("formaction") ? [by, "formaction"] : [form, "action"];
    at.setAttribute(k, keyed(at.getAttribute(k) || location.href));
  };
  addEventListener("submit", (e) => { if (!e.defaultPrevented) mark(e.target, e.submitter); });
  const submit = HTMLFormElement.prototype.submit;
  HTMLFormElement.prototype.submit = function () { mark(this); return submit.call(this); };
}
let told = 0;
// iOS の Safari は、指の操作を待つものがないページでは pointerdown を出さないことがあるので、click なども待つ
for (const k of ["pointerdown", "touchstart", "touchmove", "click", "keydown"]) addEventListener(k, (e) => {
  if (!e.isTrusted || Date.now() - told < 30000) return;
  told = Date.now();
  post({ aidcTry: "touch" }, "*");
}, { capture: true, passive: true });
try { Object.defineProperty(document, "cookie", { get: () => "", set: () => {}, configurable: true }); } catch {}
drop(Navigator.prototype, "serviceWorker");
drop(window, "caches");
for (const k of ["pushState", "replaceState"]) {
  const native = history[k].bind(history);
  history[k] = (s, t, u) => { try { native(s, t, u); } catch { native(s, t); } };
}
})();</script>`;

const LINK = /<link\b[^>]*\brel\s*=\s*["']?[^"'>]*\b(?:preconnect|dns-prefetch)\b[^>]*>/gi;

/** アプリのページの先頭に、AIDC の仕組みを差し込む */
export function guardPage(html: string) {
  const body = html.replace(/^﻿/, "");
  // 差し込むと DOCTYPE が先頭でなくなり、古い描き方になってしまうので、書いてあれば先頭にも書く
  const doctype = /<!doctype\s+html[^>]*>/i.test(body.slice(0, 2000)) ? "<!doctype html>" : "";
  return `${doctype}${PRELUDE}${body.replace(LINK, "")}`;
}

const last = (h: string | string[] | undefined) =>
  String(h ?? "")
    .split(",")
    .at(-1)
    ?.trim() ?? "";

/**
 * 返してよい求めか。初め（枠で開くとき）は端末の合言葉で確かめる。「だれでもない接続元」からの部品の読み込みには
 * 合言葉が付かないものがあるため、以後は、確かめた端末の番地（Tailscale が伝える）で見る。
 * 同じ端末で開いているほかのサイトのページからの求めは、Origin と Referer で断る（どちらも、その形では付かないことがある）。
 * 返してよければ、その端末を返す
 */
export function remoteAccess(gate: TryGate, relay: Pick<OpenRelay, "addresses">, origin: string) {
  const granted = new Map<string, string>();
  return (h: IncomingHttpHeaders, remote: string | undefined, cookie: string | undefined): string | undefined => {
    // 枠の外で、それだけのページとして開かせない（別のページへの移動を止められなくなるため）
    if (h["sec-fetch-dest"] === "document") return undefined;
    const ip = last(h["x-forwarded-for"]) || (remote ?? "");
    const device = gate.device(cookie);
    if (device) {
      for (const a of [ip, ...relay.addresses(ip)]) granted.set(a, device);
      return device;
    }
    const known = granted.get(ip);
    if (!known || !gate.active(known)) return undefined;
    if (h.origin && h.origin !== "null" && h.origin !== origin) return undefined;
    return !h.referer || h.referer === origin || h.referer.startsWith(`${origin}/`) ? known : undefined;
  };
}

/** 鍵を付ける場所（道のりの終わり）。サーバーに渡す前に取り除く */
const KEY = /[?&]aidc-try=([\w-]+)$/;
/** アプリに渡す住所の初めの部分。鍵ごと、サーバーに渡す前に取り除く */
const APP = /^\/aidc-app\/([\w-]+)(?=[/?]|$)/;
/** サーバーに渡さない見出し：AIDC の合言葉、だれのどの端末か（Tailscale が付ける）、途中を省く求め */
const PRIVATE = /^(cookie|forwarded|x-forwarded-.*|x-real-ip|tailscale-.*|if-none-match|if-modified-since)$/;
/**
 * 端末に返す見出し。ほかは返さない：クッキー（AIDC の合言葉を消せてしまう）、サーバー自身の守りの指定（AIDC の仕組みまで止める）、
 * 先読みの接続の指定など
 */
const RETURNED =
  /^(content-(type|length|range|language|disposition|encoding)|accept-ranges|cache-control|etag|last-modified|expires|location|retry-after|date|vary)$/;

export interface RemoteShelf {
  url: string;
  /** その端末が WebSocket と書き込みに付ける鍵（サーバーが要るアプリだけ） */
  key(device: string): string | undefined;
  /** その端末のアプリに渡す、サーバーの住所（サーバーが要るアプリだけ。道のりを足して使う） */
  app(device: string): string | undefined;
  /** アプリからつながったままのものの数 */
  apps(): number;
  close(): Promise<void>;
}

/** 組み立てたものを、登録した端末にだけ配る口を開く */
export async function openShelf(o: {
  /** 組み立てたものの場所か、動いているサーバー */
  site: string | AppServer;
  relay: TryRelay;
  gate: TryGate;
  /** AIDC の画面の住所（スマホから見たもの） */
  aidc: string;
  cookieOf(req: IncomingMessage): string | undefined;
  /** 組み立てたものを読みにきた（サーバーが要るアプリでは、自動で送り続けるものと見分けられないので数えない） */
  onUse(): void;
  onClose(): void;
}): Promise<RemoteShelf> {
  const server = typeof o.site !== "string";
  let access: ReturnType<typeof remoteAccess> | undefined;
  let origin = "";
  const host = () => origin && new URL(origin).host;
  const deviceOf = (req: IncomingMessage) => access?.(req.headers, req.socket.remoteAddress, o.cookieOf(req));
  const headers = (page: boolean) => ({
    "content-security-policy": page ? pagePolicy(origin, o.aidc, server) : FILE_POLICY,
    "permissions-policy": DENY,
    // だれでもない接続元からの読み込み（type="module" など）に要る。返すかどうかは allow で決める
    "access-control-allow-origin": "null",
    "referrer-policy": "origin",
    "x-content-type-options": "nosniff",
    "x-dns-prefetch-control": "off",
  });
  const keys = new Map<string, string>();
  const appKeys = new Map<string, string>();
  const keyFor = (all: Map<string, string>, device: string) => {
    for (const [k, d] of all) if (d === device) return k;
    const key = randomBytes(24).toString("base64url");
    all.set(key, device);
    return key;
  };
  const rules: RemoteRules = {
    allow: (req, socket) => {
      const h = req.headers;
      const url = req.url ?? "/";
      if (!host() || h.host !== host()) return undefined;
      const app = APP.exec(url);
      if (app) {
        // アプリからの求めには、ブラウザが必ず付ける見出しがない。付いていれば、鍵が合っていてもページからなので断る
        if (h["sec-fetch-site"] || h["sec-fetch-dest"] || (h.origin && h.origin !== origin)) return undefined;
        const device = appKeys.get(app[1] ?? "");
        const path = url.slice(app[0].length);
        return device && o.gate.active(device)
          ? { device, path: path.startsWith("/") ? path : `/${path}`, app: true }
          : undefined;
      }
      if (!socket && (req.method === "GET" || req.method === "HEAD")) {
        const device = deviceOf(req);
        return device ? { device, path: url } : undefined;
      }
      // ほかのページから送られると、アプリの中身を変えられてしまうため、鍵のあるものだけを通す
      if ((h.origin !== "null" && h.origin !== origin) || h["sec-fetch-dest"] === "document") return undefined;
      const device = keys.get(KEY.exec(url)?.[1] ?? "");
      return device && o.gate.active(device) ? { device, path: url.replace(KEY, "") } : undefined;
    },
    request: (h, app) => {
      const out: OutgoingHttpHeaders = Object.fromEntries(Object.entries(h).filter(([k]) => !PRIVATE.test(k)));
      // サーバーが送り元を確かめていても通るよう、自分のページからの求めとして渡す
      if (h.origin || app) out.origin = origin;
      if (h["sec-fetch-site"]) out["sec-fetch-site"] = "same-origin";
      out["accept-encoding"] = "identity";
      return out;
    },
    response: (h, page) => ({
      ...Object.fromEntries(Object.entries(h).filter(([k]) => RETURNED.test(k))),
      ...headers(page),
      ...(page && { "cache-control": "no-store" }),
    }),
    page: guardPage,
  };
  const { port, shut, cut, apps } = await (async () => {
    if (typeof o.site !== "string") {
      const r = await relayTo(o.site, 0, rules);
      return { port: r.port, shut: r.close, cut: r.cut, apps: r.apps };
    }
    const s = await serveFolder(o.site, {
      app: true,
      remote: {
        host,
        allow: (req) => {
          const ok = Boolean(deviceOf(req));
          if (ok) o.onUse();
          return ok;
        },
        page: guardPage,
        headers,
      },
    });
    const close = () => {
      s.server.closeAllConnections();
      s.server.close();
    };
    return { port: s.port, shut: close, cut: undefined, apps: () => 0 };
  })();
  try {
    const relay = await o.relay.open(port);
    origin = new URL(relay.url).origin;
    access = remoteAccess(o.gate, relay, origin);
    // 登録を解くか、スマホからの操作を止めたら、つながっているものもその場で切る
    const unwatch = cut && o.gate.watch?.(() => cut((d) => o.gate.active(d)));
    relay.onClose(() => {
      unwatch?.();
      shut();
      o.onClose();
    });
    return {
      url: relay.url,
      key: (device) => (server ? keyFor(keys, device) : undefined),
      app: (device) => (server ? `${origin}/aidc-app/${keyFor(appKeys, device)}` : undefined),
      apps,
      close: async () => {
        unwatch?.();
        shut();
        await relay.close();
      },
    };
  } catch (e) {
    shut();
    throw e;
  }
}

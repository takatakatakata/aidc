import type { IncomingHttpHeaders, IncomingMessage, Server } from "node:http";
import { serveFolder } from "./browser.ts";

// 動かしてみるを、スマホ・タブレットから開く（Q122 の (7)。技術検証 spikes/m17/t5〜t8）。
// スマホでは Electron の窓のように通信を止められないので、ブラウザの決まりで分ける。
// ・AIDC の画面の枠の中に「だれでもない接続元」（sandbox に allow-same-origin を付けない）として開く。
//   AIDC と同じ名前で配るため、これがないとクッキーを書かれ、AIDC の画面まで開けなくされる
// ・つなげる先は名前で書く。この形では 'self' が、同じ名前の別のポート（AIDC の口）にも当たる
// ・WebRTC はブラウザの決まりで止められない。ページの先頭で消し、取り戻せる入れ子の枠を作られた直後に外す
// ・先読みの接続（preconnect）だけは止められない。開く前に、個人情報を入力しないことを画面で示す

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
}

/** アプリのページに付ける守り。origin はアプリの住所、aidc は AIDC の画面の住所 */
export const pagePolicy = (origin: string, aidc: string) =>
  [
    "sandbox allow-scripts allow-forms",
    `default-src ${origin} data: blob: 'unsafe-inline' 'unsafe-eval'`,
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
 * 2. この形では使えない localStorage などの代わりを置く。中身は AIDC の画面が枠の名前（window.name）で渡し、変わるたびに受け取る
 * 3. 使えないものに触れたときに、アプリが止まらないようにする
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
let first = {};
try { first = JSON.parse(window.name || "{}") || {}; } catch {}
const put = (o, k, value) => { try { Object.defineProperty(o, k, { value, configurable: true }); } catch {} };
let waiting = false;
put(window, "localStorage", store(first, (m) => {
  if (waiting) return;
  waiting = true;
  queueMicrotask(() => { waiting = false; const all = Object.fromEntries(m); window.name = JSON.stringify(all); post({ aidcTry: "store", all }, "*"); });
}));
put(window, "sessionStorage", store({}, () => {}));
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
 * 同じ端末で開いているほかのサイトのページからの求めは、Origin と Referer で断る（どちらも、その形では付かないことがある）
 */
export function remoteAccess(gate: TryGate, relay: Pick<OpenRelay, "addresses">, origin: string) {
  const granted = new Map<string, string>();
  return (h: IncomingHttpHeaders, remote: string | undefined, cookie: string | undefined) => {
    // 枠の外で、それだけのページとして開かせない（別のページへの移動を止められなくなるため）
    if (h["sec-fetch-dest"] === "document") return false;
    const ip = last(h["x-forwarded-for"]) || (remote ?? "");
    const device = gate.device(cookie);
    if (device) {
      for (const a of [ip, ...relay.addresses(ip)]) granted.set(a, device);
      return true;
    }
    const known = granted.get(ip);
    if (!known || !gate.active(known)) return false;
    if (h.origin && h.origin !== "null" && h.origin !== origin) return false;
    return !h.referer || h.referer === origin || h.referer.startsWith(`${origin}/`);
  };
}

export interface RemoteShelf {
  url: string;
  close(): Promise<void>;
}

/** 組み立てたものを、登録した端末にだけ配る口を開く */
export async function openShelf(o: {
  site: string;
  relay: TryRelay;
  gate: TryGate;
  /** AIDC の画面の住所（スマホから見たもの） */
  aidc: string;
  cookieOf(req: IncomingMessage): string | undefined;
  onUse(): void;
  onClose(): void;
}): Promise<RemoteShelf> {
  let allow: ((req: IncomingMessage) => boolean) | undefined;
  let origin = "";
  const { server, port } = await serveFolder(o.site, {
    app: true,
    remote: {
      host: () => origin && new URL(origin).host,
      allow: (req) => Boolean(allow?.(req)),
      page: guardPage,
      headers: (page) => ({
        "content-security-policy": page ? pagePolicy(origin, o.aidc) : FILE_POLICY,
        "permissions-policy": DENY,
        // だれでもない接続元からの読み込み（type="module" など）に要る。返すかどうかは allow で決める
        "access-control-allow-origin": "null",
        "referrer-policy": "origin",
        "x-content-type-options": "nosniff",
        "x-dns-prefetch-control": "off",
      }),
    },
  });
  const shut = (s: Server) => {
    s.closeAllConnections();
    s.close();
  };
  try {
    const relay = await o.relay.open(port);
    origin = new URL(relay.url).origin;
    const check = remoteAccess(o.gate, relay, origin);
    allow = (req) => {
      const ok = check(req.headers, req.socket.remoteAddress, o.cookieOf(req));
      if (ok) o.onUse();
      return ok;
    };
    relay.onClose(() => {
      shut(server);
      o.onClose();
    });
    return {
      url: relay.url,
      close: async () => {
        shut(server);
        await relay.close();
      },
    };
  } catch (e) {
    shut(server);
    throw e;
  }
}

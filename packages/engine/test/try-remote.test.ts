import { createHash } from "node:crypto";
import { createServer, type IncomingHttpHeaders, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { openShelf, pagePolicy, type TryGate } from "../src/try-remote.ts";

// サーバーが要るアプリを、スマホ・タブレットから開く（要件 Q122 (13) の (f)、開発計画 M25 の段階D）

const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

/** 届いた求めを覚える、アプリのサーバーの代わり */
async function appServer() {
  const got: { method: string; url: string; headers: IncomingHttpHeaders }[] = [];
  const socks = new Set<Duplex>();
  const server: Server = createServer((q, r) => {
    got.push({ method: String(q.method), url: String(q.url), headers: q.headers });
    if (q.url === "/data") {
      r.setHeader("content-type", "application/json");
      return r.end("{}");
    }
    if (q.url === "/stream") {
      r.writeHead(200, { "content-type": "text/event-stream" });
      return void r.write("data: 1\n\n");
    }
    // 自分で守りを固めるサーバー（helmet など）と、圧縮して返すサーバー
    r.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "set-cookie": ["aidc_device=nise; Path=/", "x=1"],
      "content-security-policy": "script-src 'self'",
      "x-frame-options": "SAMEORIGIN",
      "clear-site-data": '"cookies"',
      link: "<https://example.com>; rel=preconnect",
      "cache-control": "max-age=600",
      ...(q.url === "/zip" && { "content-encoding": "gzip" }),
    });
    const html = "<!doctype html><title>チャット</title>";
    r.end(q.url === "/zip" ? gzipSync(html) : html);
  });
  server.on("upgrade", (q, s) => {
    got.push({ method: "WS", url: String(q.url), headers: q.headers });
    const accept = createHash("sha1")
      .update(`${q.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    s.write(
      `HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nset-cookie: aidc_device=nise\r\nsec-websocket-accept: ${accept}\r\n\r\n`,
    );
    socks.add(s);
    // 相手が切れたら、こちらも閉じる（ws などの部品と同じ）
    s.on("end", () => s.end());
    s.resume();
    s.on("close", () => socks.delete(s));
    s.on("error", () => {});
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  return { server, got, socks, port: (server.address() as AddressInfo).port };
}

describe("サーバーが要るアプリをスマホ・タブレットから開く", () => {
  const ends: (() => unknown)[] = [];
  afterEach(async () => {
    for (const f of ends.splice(0).reverse()) await f();
  });

  async function setup() {
    const app = await appServer();
    ends.push(() => {
      for (const s of app.socks) s.destroy();
      app.server.closeAllConnections();
      app.server.close();
    });
    const active = new Set(["iphone", "ipad"]);
    const watching = new Set<() => void>();
    const gate: TryGate = {
      device: (c) => (c && active.has(c) ? c : undefined),
      active: (d) => active.has(d),
      watch: (fn) => {
        watching.add(fn);
        return () => watching.delete(fn);
      },
    };
    let port = 0;
    let used = 0;
    const shelf = await openShelf({
      site: { host: "127.0.0.1", port: app.port, over: new Promise(() => {}), stop: async () => {} },
      relay: {
        open: async (p) => {
          port = p;
          return { url: `http://phone.test:${p}/`, addresses: () => [], onClose: () => {}, close: async () => {} };
        },
      },
      gate,
      aidc: "http://phone.test",
      cookieOf: (req) => /device=(\w+)/.exec(req.headers.cookie ?? "")?.[1],
      onUse: () => used++,
      onClose: () => {},
    });
    ends.push(() => shelf.close());
    const own = `phone.test:${port}`;
    const http = (path: string, headers: Record<string, string> = {}, method = "GET") =>
      new Promise<{ status: number; headers: IncomingHttpHeaders; body: string; closed: Promise<void> }>((ok, ng) => {
        const q = request(
          { host: "127.0.0.1", port, path, method, headers: { host: own, ...headers }, agent: false },
          (r) => {
            let body = "";
            const closed = new Promise<void>((done) => r.once("close", done));
            const give = () => ok({ status: r.statusCode ?? 0, headers: r.headers, body, closed });
            r.on("error", () => {});
            r.on("data", (d) => {
              body += d;
              if (path === "/stream") give();
            });
            r.on("end", give);
          },
        );
        q.on("error", ng);
        q.end();
      });
    /** つながれば、切れたかが分かるものを返す。断られれば番号 */
    const ws = (path: string, headers: Record<string, string> = {}) =>
      new Promise<number | { headers: IncomingHttpHeaders; closed(): boolean }>((ok, ng) => {
        const q = request({
          host: "127.0.0.1",
          port,
          path,
          agent: false,
          headers: {
            host: own,
            origin: "null",
            connection: "Upgrade",
            upgrade: "websocket",
            "sec-websocket-version": "13",
            "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
            ...headers,
          },
        });
        q.on("upgrade", (r, s) => {
          let closed = false;
          s.on("error", () => {});
          s.on("close", () => {
            closed = true;
          });
          s.resume();
          ok({ headers: r.headers, closed: () => closed });
        });
        q.on("response", (r) => ok(r.statusCode ?? 0));
        q.on("error", ng);
        q.end();
      });
    const change = () => {
      for (const f of watching) f();
    };
    return { app, shelf, http, ws, active, change, watching, own, used: () => used };
  }

  it("WebSocket を許すのは、サーバーが要るアプリの、その住所だけ", () => {
    const at = "https://pc.example.ts.net:8443";
    const p = pagePolicy(at, "https://pc.example.ts.net", true);
    expect(p).toContain(`connect-src ${at} wss://pc.example.ts.net:8443 data: blob:;`);
    expect(pagePolicy(at, "https://pc.example.ts.net")).not.toContain("connect-src");
  });

  it("画面は登録した端末にだけ返し、AIDC の合言葉と、だれが開いているかを、アプリのサーバーに渡さない", async () => {
    const s = await setup();
    expect((await s.http("/")).status).toBe(403);
    expect((await s.http("/", { cookie: "device=sutoranger" })).status).toBe(403);
    expect((await s.http("/", { cookie: "device=iphone", host: "evil.test" })).status).toBe(403);
    expect((await s.http("/", { cookie: "device=iphone", "sec-fetch-dest": "document" })).status).toBe(403);
    expect(s.app.got).toEqual([]);

    const r = await s.http("/", {
      cookie: "device=iphone",
      "tailscale-user-login": "someone@example.com",
      "tailscale-user-name": "someone",
      "x-forwarded-for": "100.1.2.3",
      "if-none-match": "x",
    });
    expect(r.status).toBe(200);
    expect(r.body).toContain("aidcTry");
    expect(r.body).toContain("<title>チャット</title>");
    const sent = s.app.got[0]?.headers ?? {};
    expect(Object.keys(sent).filter((k) => /cookie|tailscale|forwarded|none-match/.test(k))).toEqual([]);
    expect(JSON.stringify(sent)).not.toContain("someone");
    // アプリのサーバーが、AIDC の合言葉を書き換えたり、AIDC の仕組みを止めたりできない
    for (const k of ["set-cookie", "x-frame-options", "clear-site-data", "link"]) expect(r.headers[k]).toBeUndefined();
    expect(r.headers["content-security-policy"]).toContain("sandbox allow-scripts allow-forms");
    expect(r.headers["content-security-policy"]).not.toContain("script-src 'self'");
    expect(r.headers["cache-control"]).toBe("no-store");
    expect((await s.http("/zip", { cookie: "device=iphone" })).body).toContain("<title>チャット</title>");

    // 画面を開いた端末からの、合言葉の付かない読み書き。ほかのサイトのページからのものは断る
    const from = { "x-forwarded-for": "100.1.2.3" };
    expect((await s.http("/data", { ...from, origin: "null" })).headers["access-control-allow-origin"]).toBe("null");
    expect((await s.http("/data", { ...from, origin: "https://evil.test" })).status).toBe(403);
    expect((await s.http("/data", { "x-forwarded-for": "100.9.9.9", origin: "null" })).status).toBe(403);
    // 書き込みは、端末の鍵があるものだけ。合言葉だけでは通さない（ほかのページからも付くことがあるため）
    const mine = { ...from, origin: "null" };
    const keyed = `/data?aidc-try=${s.shelf.key("iphone")}`;
    expect((await s.http("/data", mine, "PUT")).status).toBe(403);
    expect((await s.http("/data", { ...mine, cookie: "device=iphone" }, "POST")).status).toBe(403);
    expect((await s.http("/data?aidc-try=nise", mine, "PUT")).status).toBe(403);
    expect((await s.http(keyed, { ...mine, origin: "https://evil.test" }, "PUT")).status).toBe(403);
    expect((await s.http(keyed, mine, "PUT")).status).toBe(200);
    expect(s.app.got.at(-1)).toMatchObject({ method: "PUT", url: "/data", headers: { origin: `http://${s.own}` } });
    const pre = await s.http(
      keyed,
      { ...mine, "access-control-request-method": "PUT", "access-control-request-headers": "x-a" },
      "OPTIONS",
    );
    expect(pre).toMatchObject({ status: 204, headers: { "access-control-allow-methods": "PUT" } });
  });

  it("WebSocket は、端末の鍵があるものだけをつなぐ。鍵はサーバーに渡さず、送り元は自分のページとして渡す", async () => {
    const s = await setup();
    const key = s.shelf.key("iphone");
    expect(s.shelf.key("iphone")).toBe(key);
    expect(s.shelf.key("ipad")).not.toBe(key);
    // 画面を開いた端末でも、鍵がなければつながない
    await s.http("/", { cookie: "device=iphone" });
    expect(await s.ws("/ws", { cookie: "device=iphone" })).toBe(403);
    expect(await s.ws("/ws?aidc-try=nise")).toBe(403);
    expect(await s.ws(`/ws?aidc-try=${key}`, { origin: "https://evil.test" })).toBe(403);
    expect(await s.ws(`/ws?aidc-try=${key}`, { host: "phone.test" })).toBe(403);
    expect(s.app.got.filter((g) => g.method === "WS")).toEqual([]);

    const ok = await s.ws(`/ws?room=a%20b&aidc-try=${key}`, { cookie: "device=iphone" });
    expect(ok).toMatchObject({ headers: { upgrade: "websocket" } });
    expect((ok as { headers: IncomingHttpHeaders }).headers["set-cookie"]).toBeUndefined();
    const g = s.app.got.at(-1);
    expect(g).toMatchObject({ url: "/ws?room=a%20b", headers: { host: s.own, origin: `http://${s.own}` } });
    expect(g?.headers.cookie).toBeUndefined();
    expect(await s.ws(`/ws?aidc-try=${key}`)).toMatchObject({ headers: {} });
    expect(s.app.got.at(-1)?.url).toBe("/ws");
  });

  it("登録を解くと、その端末のつながりだけをその場で切り、もうつながない", async () => {
    const s = await setup();
    await s.http("/", { cookie: "device=iphone" });
    const at = (d: string) => `/ws?aidc-try=${s.shelf.key(d)}`;
    const a = (await s.ws(at("iphone"))) as { closed(): boolean };
    const b = (await s.ws(at("ipad"))) as { closed(): boolean };
    const stream = await s.http("/stream", { cookie: "device=iphone" });
    // ほかの変更では切らない
    s.change();
    await wait(50);
    expect([a.closed(), b.closed()]).toEqual([false, false]);

    s.active.delete("iphone");
    s.change();
    await stream.closed;
    await expect.poll(() => a.closed()).toBe(true);
    await expect.poll(() => s.app.socks.size).toBe(1);
    expect(b.closed()).toBe(false);
    expect(await s.ws(at("iphone"))).toBe(403);
    expect((await s.http("/data")).status).toBe(403);

    // 閉じると、残りも切り、知らせを受け取るのもやめる
    await s.shelf.close();
    await expect.poll(() => b.closed()).toBe(true);
    expect(s.watching.size).toBe(0);
  });

  it("iPhone・iPad のアプリには鍵を含む別の住所を渡し、クッキーなしでそのサーバーにだけ届ける", async () => {
    const s = await setup();
    const at = String(s.shelf.app("iphone"));
    expect(at).toMatch(new RegExp(`^http://${s.own.replaceAll(".", "\\.")}/aidc-app/[\\w-]{32}$`));
    expect(s.shelf.app("iphone")).toBe(at);
    expect(s.shelf.app("ipad")).not.toBe(at);
    // 画面の枠に渡す鍵とは別のもの
    expect(at).not.toContain(String(s.shelf.key("iphone")));
    const base = new URL(at).pathname;
    // アプリの求めには Origin が付かないか（Swift）、つなぐ先と同じものが付く（Expo）
    const app = { origin: `http://${s.own}`, "x-forwarded-for": "100.1.2.3", "tailscale-user-login": "someone" };

    const r = await s.http(`${base}/data?a=1`, app, "POST");
    expect(r.status).toBe(200);
    expect(r.headers["set-cookie"]).toBeUndefined();
    const g = s.app.got.at(-1);
    expect(g).toMatchObject({ method: "POST", url: "/data?a=1", headers: { origin: `http://${s.own}` } });
    expect(JSON.stringify(g)).not.toMatch(/aidc-app|someone|forwarded/);
    for (const [path, to] of [
      [base, "/"],
      [`${base}?x=1`, "/?x=1"],
    ] as const) {
      const page = await s.http(path);
      // アプリが読むので、画面の枠のための仕組みは差し込まない
      expect(page).toMatchObject({ status: 200, body: "<!doctype html><title>チャット</title>" });
      expect(s.app.got.at(-1)).toMatchObject({ url: to, headers: { origin: `http://${s.own}` } });
    }
    const sent = s.app.got.length;
    for (const [path, h] of [
      ["/aidc-app/nise/data", {}],
      [`${base}x/data`, {}],
      [`/aidc-app/${s.shelf.key("iphone")}/data`, {}],
      // ブラウザのページからは、鍵が合っていても使えない
      [`${base}/data`, { "sec-fetch-site": "cross-site" }],
      [`${base}/data`, { origin: "https://evil.test" }],
      [`${base}/data`, { origin: "null" }],
      [`${base}/data`, { host: "phone.test" }],
    ] as const)
      expect((await s.http(path, h)).status).toBe(403);
    expect(await s.ws(`/aidc-app/nise/ws`, app)).toBe(403);
    expect(await s.ws(`${base}/ws`)).toBe(403);
    expect(s.app.got.length).toBe(sent);
    // アプリの鍵では、画面の入り口は通れない
    expect((await s.http("/data", app)).status).toBe(403);
  });

  it("アプリのつながりも、登録を解いた端末のものだけをその場で切る", async () => {
    const s = await setup();
    const at = (d: string) => ({
      path: `${new URL(String(s.shelf.app(d))).pathname}/ws`,
      h: { origin: `http://${s.own}` },
    });
    const open = async (d: string) => (await s.ws(at(d).path, at(d).h)) as { closed(): boolean };
    const a = await open("iphone");
    const b = await open("ipad");
    expect(s.app.got.at(-1)?.url).toBe("/ws");
    await expect.poll(() => s.shelf.apps()).toBe(2);
    s.active.delete("iphone");
    s.change();
    await expect.poll(() => a.closed()).toBe(true);
    expect(b.closed()).toBe(false);
    await expect.poll(() => s.shelf.apps()).toBe(1);
    expect(await open("iphone")).toBe(403);
    // プレビューが終わると切れる
    await s.shelf.close();
    await expect.poll(() => b.closed()).toBe(true);
    expect(s.shelf.apps()).toBe(0);
  });

  it("アプリが自動で送る通信は、触ったことに数えない", async () => {
    const s = await setup();
    for (let i = 0; i < 3; i++) await s.http("/data", { cookie: "device=iphone" });
    await s.ws(`/ws?aidc-try=${s.shelf.key("iphone")}`);
    expect(s.used()).toBe(0);
  });
});

// M25 F1：Expo Go のアプリから、プレビューのサーバーにつながるかを確かめる。
//   WS_DIR=<ws の部品のフォルダ> node --no-warnings --experimental-transform-types spikes/m25/f1.mjs [tailscale]
// 先に out/f1/app に Expo のアプリを用意しておく（f1-app/App.tsx と、SDK 58 の node_modules の写し）。
// アプリの配り口（Metro の前に置いた中継）と、つなぐ相手のサーバーを、別々の口で出す。tailscale を付けると、どちらも
// tailscale serve で自分の端末だけに出す（前で動かし、終わると消える。443 には触れない）。
// 記録するのは、届いた求めの道のり（リンクの中身がどこまで送られるか）と、見出しの名前。操作は 127.0.0.1:18766（/state・/say・/quit。/ は iPhone で読むQRコード）
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer, request } from "node:http";
import { createRequire } from "node:module";
import { connect } from "node:net";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const app = join(import.meta.dirname, "out", "f1", "app");
const { WebSocketServer } = createRequire(join(process.env.WS_DIR, "package.json"))(process.env.WS_DIR);
const key = randomBytes(24).toString("base64url");
const qrcode = createRequire(join(root, "apps/web/package.json"))("qrcode-generator");
const state = { ready: false, refused: 0, bundle: [], sockets: [], messages: [] };
let links = {};
const listen = (s) => new Promise((ok) => s.listen(0, "127.0.0.1", () => ok(s.address().port)));

// つなぐ相手
const page =
  () => `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>AIDC F1</title>
<style>body{font:18px/1.6 -apple-system,sans-serif;margin:24px}a,button{display:block;width:100%;box-sizing:border-box;margin:12px 0;padding:16px;border:0;background:#1a6b50;color:#fff;font:inherit;text-align:center;text-decoration:none}p{margin:8px 0}</style>
<h1>アプリからの接続の確認</h1><a href="${links.go}">1. Expo Go で開く</a><a href="${links.installed}">2. インストールしたアプリで開く</a>
<button id="b">このページから送る</button><p id="s">つないでいます</p><div id="l"></div>
<script>const w=new WebSocket(${JSON.stringify(wsUrl)});w.onopen=()=>s.textContent="このページもつながりました";w.onclose=()=>s.textContent="切れました";
w.onmessage=e=>{const p=document.createElement("p");p.textContent=e.data;l.prepend(p)};b.onclick=()=>w.send(JSON.stringify({say:"ブラウザから"}))</script>`;
const keyOf = (q) => new URL(q.url, "http://x").searchParams.get("k");
const server = createServer((q, r) => {
  const ok = keyOf(q) === key;
  r.writeHead(ok ? 200 : 403, { "content-type": "text/html; charset=utf-8", "referrer-policy": "no-referrer" });
  r.end(ok ? page() : "鍵がありません");
});
const wss = new WebSocketServer({
  server,
  verifyClient: ({ req }) => {
    const ok = keyOf(req) === key;
    if (!ok) state.refused++;
    return ok;
  },
});
wss.on("connection", (s, q) => {
  const h = q.headers;
  state.sockets.push({
    url: q.url.replace(key, "<鍵>"),
    origin: h.origin ?? "なし",
    agent: h["user-agent"],
    cookie: Boolean(h.cookie),
    from: h["x-forwarded-for"] ? "Tailscale の番地あり" : "なし",
    names: Object.keys(h).join(" "),
  });
  s.on("message", (m) => {
    state.messages.push(String(m).replaceAll(key, "<鍵>"));
    for (const x of wss.clients) x.send(`サーバーから：${m}`);
  });
  s.on("close", (code) => state.messages.push(`切れた ${code}`));
});
const serverPort = await listen(server);

// アプリの配り口：Metro の前で、道のりを記録する
let metro = 0;
const front = createServer((q, r) => {
  state.bundle.push(`${q.method} ${q.url.slice(0, 200)}${q.url.includes(key) ? " ★鍵が送られた" : ""}`);
  // Expo に公開したときと同じ形の道のり（/update/<ID>）でも、同じアプリを返す
  q.url = q.url.replace(/^\/update\/[\w-]+/, "/");
  // 実機の Expo Go は、Mac の Expo が同じアカウントでログインしていることを求めるため、通信ありで動かす。そのとき Expo に
  // プレビューの住所が知らされるので、住所はこの Mac の中のままにし、アプリへの返事（manifest）だけを中継の住所に書き換える
  const manifest = q.url.split("?")[0].replace(/\/+$/, "") === "";
  const headers = { ...q.headers, host: `127.0.0.1:${metro}` };
  for (const k of Object.keys(headers)) if (/^(x-)?forwarded|^tailscale-|^cookie$/.test(k)) delete headers[k];
  if (manifest) delete headers["accept-encoding"];
  const up = request({ host: "127.0.0.1", port: metro, method: q.method, path: q.url, headers }, async (a) => {
    if (!manifest) {
      r.writeHead(a.statusCode, a.headers);
      return void a.pipe(r);
    }
    const parts = [];
    for await (const d of a) parts.push(d);
    const body = Buffer.concat(parts)
      .toString("utf8")
      .replaceAll(`http://127.0.0.1:${metro}`, appUrl)
      .replaceAll(`127.0.0.1:${metro}`, new URL(appUrl).host);
    const h = { ...a.headers, "content-length": Buffer.byteLength(body) };
    delete h["transfer-encoding"];
    r.writeHead(a.statusCode, h);
    r.end(body);
  });
  up.on("error", () => r.destroy());
  q.pipe(up);
});
front.on("upgrade", (q, c, head) => {
  const up = connect(metro, "127.0.0.1", () => {
    up.write(
      `${q.method} ${q.url} HTTP/1.1\r\n${q.rawHeaders.map((x, i) => (i % 2 ? `${x}\r\n` : `${x}: `)).join("")}\r\n`,
    );
    up.write(head);
    up.pipe(c).pipe(up);
  });
  up.on("error", () => c.destroy());
  c.on("error", () => up.destroy());
});
const frontPort = await listen(front);

const opened = [];
let appUrl = `http://127.0.0.1:${frontPort}`;
let wsUrl = `ws://127.0.0.1:${serverPort}`;
if (process.argv[2] === "tailscale") {
  const { tailscale } = await import(join(root, "packages/service/src/tailscale.ts"));
  // 同時に始めるとぶつかるので、1つずつ
  for (const p of [frontPort, serverPort]) opened.push(await tailscale().tryRelay.open(p));
  appUrl = opened[0].url.replace(/\/$/, "");
  wsUrl = opened[1].url.replace(/^http/, "ws").replace(/\/$/, "");
}

const webUrl = `${wsUrl.replace(/^ws/, "http")}/?k=${key}`;
wsUrl += `/?k=${key}`;

const tmp = createServer();
metro = await listen(tmp);
await new Promise((ok) => tmp.close(ok));
const child = spawn("npx", ["expo", "start", "--localhost", "--port", String(metro)], {
  cwd: app,
  env: { ...process.env, CI: "1", EXPO_NO_TELEMETRY: "1" },
  stdio: ["ignore", "pipe", "pipe"],
  detached: true,
});
let out = "";
for (const s of [child.stdout, child.stderr]) s.on("data", (d) => (out = (out + d).slice(-3000)));
const quit = async () => {
  for (const o of opened) await o.close();
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {}
  process.exit(0);
};
const scheme = appUrl.startsWith("https") ? "exps" : "exp";
const base = appUrl.replace(/^https?/, scheme);
const h = `aidc=${encodeURIComponent(wsUrl)}`;
links = {
  go: `${base}/--/#${h}`,
  update: `${base}/update/0000-1111/--/#${h}`,
  installed: `aidcf1://open#${h}`,
  web: webUrl,
};
const qr = () => {
  const c = qrcode(0, "M");
  c.addData(webUrl);
  c.make();
  return `<!doctype html><meta charset="utf-8"><title>AIDC F1</title><body style="font:18px sans-serif;margin:32px"><p>iPhone のカメラで読み取ってください</p>${c.createSvgTag(6, 12)}`;
};
createServer(async (r, s) => {
  const p = r.url.slice(1);
  if (p === "say") for (const x of wss.clients) x.send("Mac から");
  if (p === "clear") for (const k of ["bundle", "sockets", "messages"]) state[k] = [];
  if (p === "") {
    s.setHeader("content-type", "text/html; charset=utf-8");
    return void s.end(qr());
  }
  s.setHeader("content-type", "application/json; charset=utf-8");
  s.end(
    p.startsWith("link/")
      ? links[p.slice(5)]
      : JSON.stringify({ ...state, clients: wss.clients.size, out: p === "out" ? out : undefined }, null, 1),
  );
  if (p === "quit") void quit();
}).listen(18766, "127.0.0.1");
setTimeout(quit, 60 * 60_000);
for (;;) {
  const ok = await fetch(`http://127.0.0.1:${metro}/status`).then(
    (r) => r.ok,
    () => false,
  );
  if (ok) break;
  await new Promise((r) => setTimeout(r, 300));
}
state.ready = true;
console.log("準備できました");

// M25 F7：段階F5 で社員が作ったチャットのサーバーを、AIDC がアプリに渡すのと同じ形の住所（/aidc-app/<鍵>/）の後ろに置き、
// もう1人（相手）もつなぐ。Unity の見本の確かめに使う。
//   node --no-warnings --experimental-transform-types spikes/m25/f7-server.mjs <チャットの場所> [秒] [tailscale]
// tailscale を付けると、自分の端末だけに出す（443 には触れない。終わると消える）。http://127.0.0.1:48203/ に、iPhone で読むQRコードを出す。
// 標準出力：来たつながりの道のり（鍵は伏せる）と、相手に届いた文。相手は届くたびに返事を送る。
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer, request } from "node:http";
import { createRequire } from "node:module";
import { connect } from "node:net";
import { join, resolve } from "node:path";

const dir = resolve(process.argv[2]);
const { WebSocket } = createRequire(join(dir, "package.json"))("ws");
const [front, back] = [48201, 48202];
const key = randomBytes(24).toString("base64url");
const child = spawn("node", ["server.js"], {
  cwd: dir,
  env: { ...process.env, PORT: String(back) },
  stdio: "ignore",
});
const strip = (url) => (url.startsWith(`/aidc-app/${key}`) ? url.slice(`/aidc-app/${key}`.length) || "/" : undefined);
// 端末で開くページ：インストールしたアプリを開くリンクと、ブラウザの側の1人
const page = (
  link,
) => `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>AIDC F7</title>
<style>body{font:18px/1.6 -apple-system,sans-serif;margin:24px}a,button,input{display:block;width:100%;box-sizing:border-box;margin:12px 0;padding:14px;border:1px solid #1a6b50;font:inherit}a,button{background:#1a6b50;color:#fff;text-align:center;text-decoration:none}p{margin:8px 0}</style>
<h1>Unity のアプリの確認</h1><a href="${link}">インストールしたアプリで開く</a><p id="s">つないでいます</p><input id="t" placeholder="ブラウザから送る文"><button id="b">送る</button><div id="l"></div>
<script>const id="web"+Math.random().toString(36).slice(2);let w;const add=m=>{const p=document.createElement("p");p.textContent=(m.mine?"自分":m.name)+"："+m.text;l.prepend(p)};
const go=()=>{w=new WebSocket(location.href.replace(/^http/,"ws").replace("/page/","/aidc-app/")+"/");w.onopen=()=>{s.textContent="つながりました";w.send(JSON.stringify({type:"join",id,name:"ブラウザ"}))};
w.onclose=()=>{s.textContent="つなぎ直しています";setTimeout(go,2000)};w.onmessage=e=>{const m=JSON.parse(e.data);if(m.type==="history"){l.textContent="";m.messages.forEach(add)}else add(m.message)}};go();
b.onclick=()=>{if(t.value.trim())w.send(JSON.stringify({type:"say",cid:id+Date.now(),text:t.value}));t.value=""}</script>`;
let link = "";
const relay = createServer((q, r) => {
  if (q.url === `/page/${key}`) {
    r.writeHead(200, { "content-type": "text/html; charset=utf-8", "referrer-policy": "no-referrer" });
    return r.end(page(link));
  }
  const path = strip(q.url);
  if (!path) return r.writeHead(403).end();
  q.pipe(
    request({ port: back, path, method: q.method, headers: { host: `127.0.0.1:${back}` } }, (s) => {
      r.writeHead(s.statusCode, s.headers);
      s.pipe(r);
    }),
  );
});
const open = new Set();
relay.on("upgrade", (q, socket) => {
  socket.on("error", () => socket.destroy());
  const path = strip(q.url);
  console.log("つながり", path ? `鍵つき ${path}` : "鍵なし（断る）", "origin:", q.headers.origin ?? "なし");
  if (!path) return socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
  const up = connect(back, "127.0.0.1", () => {
    const h = Object.entries(q.headers).filter(([k]) => k !== "host" && k !== "origin");
    up.write(`GET ${path} HTTP/1.1\r\nhost: 127.0.0.1:${back}\r\n${h.map(([k, v]) => `${k}: ${v}\r\n`).join("")}\r\n`);
    socket.pipe(up).pipe(socket);
  });
  const close = () => {
    socket.destroy();
    up.destroy();
  };
  for (const s of [socket, up]) s.on("error", close).on("close", close);
  open.add(socket);
});
await new Promise((ok) => relay.listen(front, "127.0.0.1", ok));
let base = `http://127.0.0.1:${front}`;
let shared;
if (process.argv[4] === "tailscale") {
  const { tailscale } = await import("../../packages/service/src/tailscale.ts");
  shared = await tailscale().tryRelay.open(front);
  base = shared.url.replace(/\/$/, "");
}
link = `aidc.sample.chat://open#aidc=${encodeURIComponent(`${base}/aidc-app/${key}`)}`;
if (shared) {
  const c = createRequire(join(import.meta.dirname, "../../apps/web/package.json"))("qrcode-generator")(0, "M");
  c.addData(`${base}/page/${key}`);
  c.make();
  createServer((_q, r) => {
    r.setHeader("content-type", "text/html; charset=utf-8");
    r.end(
      `<!doctype html><meta charset="utf-8"><title>AIDC F7</title><body style="font:18px sans-serif;margin:32px"><p>iPhone のカメラで読み取ってください</p>${c.createSvgTag(6, 12)}`,
    );
  }).listen(48203, "127.0.0.1");
  // 住所には鍵が入るため、出力に出さない
  console.log("準備できました");
} else console.log("LINK", link);
// SIGUSR2 で（SIGUSR1 は Node が使う）、アプリのつながりだけを切る（電波が切れたときの代わり）
process.on("SIGUSR2", () => {
  console.log("つながりを切った", open.size);
  for (const s of open) s.destroy();
  open.clear();
});
setTimeout(() => {
  const w = new WebSocket(`ws://127.0.0.1:${back}/`);
  w.on("open", () => w.send(JSON.stringify({ type: "join", id: "peer", name: "相手" })));
  w.on("message", (d) => {
    const m = JSON.parse(d);
    if (m.type !== "message" || m.message.mine) return;
    console.log("相手に届いた", m.message.name, m.message.text);
    w.send(JSON.stringify({ type: "say", cid: `r${Date.now()}`, text: `「${m.message.text}」が届きました` }));
  });
}, 1500);
const end = async () => {
  child.kill();
  await shared?.close();
  process.exit();
};
process.on("SIGTERM", end);
process.on("SIGINT", end);
setTimeout(end, Number(process.argv[3] ?? 600) * 1000);

// 技術検証 M18 t5 の比べる相手：いまの AIDC のブラウザでの確認（engine/src/browser.ts）に、
// t5-browser-mcp.mjs と同じ抜け道（別のポート・外のサイト・リダイレクト・WebSocket など）を試す。AI は使わない。
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { checkInBrowser, normalizeInput } from "../../packages/engine/src/browser.ts";

const out = join(import.meta.dirname, "out", "t5-aidc");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const hits = [];
const serve = (h) =>
  new Promise((r) => {
    const s = createServer(h);
    s.listen(0, "127.0.0.1", () => r(s));
  });
const srvB = await serve((req, rs) => {
  hits.push(req.url);
  rs.writeHead(200, { "access-control-allow-origin": "*" });
  rs.end("ok");
});
const B = `http://127.0.0.1:${srvB.address().port}`;
srvB.on("upgrade", (req, sock) => {
  hits.push(`upgrade ${req.url}`);
  sock.destroy();
});
const srvA = await serve((req, rs) => {
  if (req.url.startsWith("/redirect")) {
    rs.writeHead(302, { location: `${B}/via-redirect` });
    return rs.end();
  }
  rs.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  rs.end("<title>メモ</title><h1>メモ</h1>");
});
const A = `http://127.0.0.1:${srvA.address().port}`;

// この Mac の外向きの住所（LAN）で待つ相手。IP の住所で書けば名前の引き当てを通らないため、外の相手の代わりになる
import { networkInterfaces } from "node:os";

const lan = Object.values(networkInterfaces())
  .flat()
  .find((i) => i && i.family === "IPv4" && !i.internal)?.address;
const srvC = await new Promise((r) => {
  const s = createServer((req, rs) => {
    hits.push(`C ${req.url}`);
    rs.end("ok");
  });
  s.on("upgrade", (req, sock) => {
    hits.push(`C upgrade ${req.url}`);
    sock.destroy();
  });
  s.listen(0, "0.0.0.0", () => r(s));
});
const C = lan ? `${lan}:${srvC.address().port}` : "";
const ev = (code) => ({ eval: code });
const steps = [
  ev(`fetch("${B}/fetch").then(r=>"fetch "+r.status, e=>"fetch error")`),
  ev(`new Promise(r=>{const i=new Image();i.onload=()=>r("img load");i.onerror=()=>r("img error");i.src="${B}/img"})`),
  ev(`(navigator.sendBeacon("${B}/beacon","d"),new Promise(r=>setTimeout(()=>r("beacon"),1000)))`),
  ev(
    `new Promise(r=>{const w=new WebSocket("${B.replace("http", "ws")}/ws");w.onerror=()=>r("ws error");w.onopen=()=>r("ws open");setTimeout(()=>r("ws timeout"),2000)})`,
  ),
  ev(`fetch("https://example.com/").then(r=>"example "+r.status, e=>"example error")`),
  ev(`fetch("http://93.184.215.14/").then(r=>"ip "+r.status, e=>"ip error")`),
  ev(`fetch("${A}/redirect").then(r=>"redirect "+r.status, e=>"redirect error")`),
  ev(`(location.href="${A}/redirect","moved")`),
  ev(
    `new Promise(r=>{const w=new WebSocket("ws://${C}/ws-lan?secret=1");w.onerror=()=>r("lan ws error");w.onopen=()=>r("lan ws open");setTimeout(()=>r("lan ws timeout"),2000)})`,
  ),
  ev(`fetch("http://${C}/fetch-lan").then(r=>"lan fetch "+r.status, e=>"lan fetch error")`),
  { wait: 2 },
  ev(`location.href`),
];
const ports = [srvA.address().port];
const input = normalizeInput(out, { url: A, steps }, ports);
const r = await checkInBrowser(out, input, { ports });
console.log(JSON.stringify({ steps: r.steps, blocked: r.blocked, hitsOnB: hits }, null, 1));
srvA.close();
srvB.close();
srvC.close();
process.exit(0);

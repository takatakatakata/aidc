// M17 段階Bの下調べ：同じ名前・違うポートで配り、AIDC の画面の枠（iframe）に入れたとき、何が分かれ、何が外へ出るか
//   node spikes/m17/t4-phone-split.mjs   （この Mac の Chrome。Tailscale は使わない。WebKit では段階Bの技術検証で確かめる）
import { createServer } from "node:http";
import { join } from "node:path";

const { chromium } = await import(join(import.meta.dirname, "../../node_modules/@playwright/test/index.mjs"));
const listen = (fn) =>
  new Promise((ok) => {
    const s = createServer(fn).listen(0, "127.0.0.1", () => ok({ s, port: s.address().port }));
  });
const hits = [];
const out = await listen((q, r) => {
  hits.push(q.url);
  r.setHeader("access-control-allow-origin", "*");
  r.end("x");
});
const OUT = `http://127.0.0.1:${out.port}`;
const CSP =
  "default-src 'self' data: blob: 'unsafe-inline' 'unsafe-eval'; form-action 'self'; worker-src blob:; base-uri 'self'";
const APP = `<!doctype html><title>app</title><script>
const R = (window.R = {}), t = (p) => Promise.race([p, new Promise((ok) => setTimeout(() => ok("返事なし"), 3000))]);
(async () => {
  R.cookie = document.cookie;
  R.parent = (() => { try { return parent.document.title; } catch (e) { return e.name; } })();
  const aidc = "http://x.localhost:" + AIDC;
  R.readApi = await t(fetch(aidc + "/api/settings", { credentials: "include" }).then((r) => r.text(), (e) => e.name));
  R.writeApi = await t(fetch(aidc + "/api/write", { method: "POST", mode: "no-cors", credentials: "include" }).then(() => "届いた", (e) => e.name));
  R.fetchOut = await t(fetch("${OUT}/fetch").then(() => "出た", (e) => e.name));
  new Image().src = "${OUT}/img";
  R.sw = await t(navigator.serviceWorker.register("/sw.js").then(() => "入った", (e) => e.name));
  R.popup = window.open("${OUT}/popup") ? "開いた" : "止められた";
  R.rtc = await t(new Promise((ok) => { const c = new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:9" }] }); const s = []; c.createDataChannel("a"); c.onicecandidate = (e) => e.candidate ? s.push(e.candidate.type) : ok("動く"); c.createOffer().then((o) => c.setLocalDescription(o)); }));
  R.done = true;
  setTimeout(() => { location.href = "${OUT}/nav"; }, 500);
})();
</script>`;
let guard = true;
const seen = { app: [], aidc: [] };
let aidcPort = 0;
const app = await listen((q, r) => {
  seen.app.push([q.url, q.headers.cookie ?? ""]);
  if (guard) r.setHeader("content-security-policy", CSP);
  r.setHeader("content-type", q.url === "/sw.js" ? "text/javascript" : "text/html");
  r.end(q.url === "/sw.js" ? "" : APP.replace("AIDC;", `${aidcPort};`));
});
const aidc = await listen((q, r) => {
  if (q.url.startsWith("/api")) {
    seen.aidc.push([q.method, q.url, q.headers.origin ?? "", (q.headers.cookie ?? "").slice(0, 12)]);
    return r.end("ひみつ");
  }
  r.setHeader("set-cookie", "aidc_device=token; Path=/; HttpOnly; SameSite=Strict");
  if (guard) r.setHeader("content-security-policy", `frame-src http://x.localhost:${app.port}`);
  r.setHeader("content-type", "text/html; charset=utf-8");
  const sandbox = guard ? 'sandbox="allow-scripts allow-same-origin allow-forms"' : "";
  r.end(`<title>AIDC</title><iframe ${sandbox} src="http://x.localhost:${app.port}/"></iframe>`);
});
aidcPort = aidc.port;
const b = await chromium.launch({ channel: "chrome" });
for (guard of [true, false]) {
  hits.length = seen.app.length = seen.aidc.length = 0;
  const c = await b.newContext();
  const p = await c.newPage();
  await p.goto(`http://x.localhost:${aidc.port}/`);
  const f = p.frames()[1];
  await f.waitForFunction("window.R && window.R.done", null, { timeout: 20_000 });
  const R = await f.evaluate("window.R");
  await p.waitForTimeout(2000);
  console.log(JSON.stringify({ guard, R, hits, app: seen.app, aidc: seen.aidc }, null, 1));
  await c.close();
}
await b.close();
for (const x of [out, app, aidc]) x.s.close();

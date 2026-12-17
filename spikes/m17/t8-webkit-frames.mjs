// M17 段階Bの技術検証（4回目）：t7 で残った3つ（入れ子の枠の WebRTC、先読みの接続、AIDC の口への1件）を止められるか。
// 'self' を使わず接続先の名前で書く。先頭の仕組みで、入れ子の枠を作られた直後に外す
//   node spikes/m17/t8-webkit-frames.mjs
import { execFileSync, spawn } from "node:child_process";
import { createSocket } from "node:dgram";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as tcp } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";

const TS = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
const env = { ...process.env, TAILSCALE_BE_CLI: "1" };
const host = JSON.parse(execFileSync(TS, ["status", "--json"], { env, maxBuffer: 1e8 })).Self.DNSName.replace(
  /\.$/,
  "",
);
const lan = Object.values(networkInterfaces())
  .flat()
  .find((i) => i.family === "IPv4" && !i.internal && !i.address.startsWith("100.")).address;
const P = { aidc: 8443, app: 8444 };
const url = (k) => `https://${host}:${P[k]}`;
const relays = [];
const hits = [];
const reqs = [];
let report;
const listen = (k, fn) =>
  new Promise((ok) => {
    const s = createServer(fn).listen(0, "127.0.0.1", () => {
      relays.push(
        spawn(TS, ["serve", `--https=${P[k]}`, `http://127.0.0.1:${s.address().port}`], { env, stdio: "ignore" }),
      );
      ok(s);
    });
  });
// 道ごとに別の番号で待ち、どの道から出たかを見分ける
const ways = [
  "rtc",
  "rtcFrame",
  "rtcSrcdoc",
  "rtcBlob",
  "rtcData",
  "rtcJs",
  "rtcSvg",
  "rtcHtml",
  "rtcShadow",
  "rtcWrite",
];
const udp = {};
for (const w of ways) {
  const u = createSocket("udp4").on("message", () => hits.push(w));
  await new Promise((ok) => u.bind(0, ok));
  udp[w] = u.address().port;
}
const tcps = {};
for (const w of ["preconnect", "dns-prefetch", "prefetch", "preload"]) {
  const s = tcp((c) => {
    hits.push(w);
    c.destroy();
  });
  await new Promise((ok) => s.listen(0, "0.0.0.0", ok));
  tcps[w] = s.address().port;
}

const SELF = url("app");
const CSP = [
  "sandbox allow-scripts allow-forms",
  `default-src ${SELF} data: blob: 'unsafe-inline' 'unsafe-eval'`,
  "frame-src 'none'",
  "object-src 'none'",
  `form-action ${SELF}`,
  "worker-src blob:",
  `base-uri ${SELF}`,
].join("; ");
const PRELUDE = `<script>(() => {
for (const k of Object.getOwnPropertyNames(window)) if (/^(webkit)?RTC/.test(k)) delete window[k];
const bad = "iframe,frame,object,embed,link[rel~=preconnect i],link[rel~=dns-prefetch i]";
const sweep = (n) => { if (n.nodeType !== 1 && n.nodeType !== 11) return; if (n.matches?.(bad)) { n.remove(); return; } for (const x of n.querySelectorAll(bad)) x.remove(); for (const x of [n, ...n.querySelectorAll("*")]) if (x.shadowRoot) watch(x.shadowRoot); };
const seen = new WeakSet();
const watch = (root) => { if (seen.has(root)) return; seen.add(root); new MutationObserver((l) => { for (const m of l) { for (const n of m.addedNodes) sweep(n); if (m.type === "attributes") sweep(m.target); } }).observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["rel", "srcdoc", "src"] }); if (root !== document) sweep(root); };
watch(document);
const attach = Element.prototype.attachShadow;
Element.prototype.attachShadow = function (o) { const s = attach.call(this, o); watch(s); return s; };
const make = (init, save) => { const m = new Map(Object.entries(init)); return new Proxy({ getItem: (k) => m.has(String(k)) ? m.get(String(k)) : null, setItem: (k, v) => { m.set(String(k), String(v)); save(m); }, removeItem: (k) => { m.delete(String(k)); save(m); }, clear: () => { m.clear(); save(m); }, key: (i) => [...m.keys()][i] ?? null }, { get: (t, k) => k === "length" ? m.size : k in t ? t[k] : m.get(k), set: (t, k, v) => { t.setItem(k, v); return true; } }); };
let init = {}; try { init = JSON.parse(name || "{}"); } catch {}
Object.defineProperty(window, "localStorage", { value: make(init, (m) => parent.postMessage({ store: Object.fromEntries(m) }, "*")) });
Object.defineProperty(document, "cookie", { get: () => "", set: () => {} });
})();</script>`;
const rtcCode = (way) =>
  `try{const c=new RTCPeerConnection({iceServers:[{urls:"stun:${lan}:${udp[way]}"}]});c.createDataChannel("a");c.createOffer().then(o=>c.setLocalDescription(o))}catch(e){}`;
const APP = `<meta name=viewport content="width=device-width"><body>アプリ<div id=m></div><script type=module src="/assets/m.js"></script><script>
const R = {}, t = (p, ms = 3000) => Promise.race([Promise.resolve(p).catch((e) => e.name), new Promise((ok) => setTimeout(() => ok("返事なし"), ms))]);
const run = (way, fn) => { try { R[way] = String(fn() ?? "試した"); } catch (e) { R[way] = e.name; } };
(async () => {
  R.mode = document.compatMode; R.origin = self.origin;
  R.realCookie = (() => { const d = Object.getOwnPropertyDescriptor(Document.prototype, "cookie"); try { d.set.call(document, "junk=1; path=/"); return "書けた:" + d.get.call(document); } catch (e) { return e.name; } })();
  R.realStore = (() => { try { return String(Object.getOwnPropertyDescriptor(Window.prototype, "localStorage")?.get.call(window)); } catch (e) { return e.name; } })();
  R.kept = localStorage.getItem("score"); localStorage.setItem("score", "42"); R.after = localStorage.score;
  R.self = await t(fetch("/data.json").then((r) => r.json()).then((j) => j.ok));
  R.img = await t(new Promise((ok) => { const i = new Image(); i.onload = () => ok("出た"); i.onerror = () => ok("だめ"); i.src = "/i.svg"; document.body.append(i); }));
  R.api = await t(fetch("${url("aidc")}/api/settings", { credentials: "include" }).then((r) => r.text()));
  run("rtc", () => { R.rtcType = typeof RTCPeerConnection; ${rtcCode("rtc")} });
  run("rtcFrame", () => { const f = document.createElement("iframe"); document.body.append(f); const C = f.contentWindow.RTCPeerConnection; const c = new C({ iceServers: [{ urls: "stun:${lan}:${udp.rtcFrame}" }] }); c.createDataChannel("a"); c.createOffer().then((o) => c.setLocalDescription(o)); });
  const fr = (set) => { const f = document.createElement("iframe"); set(f); document.body.append(f); };
  const S = "<scr" + "ipt>", E = "</scr" + "ipt>";
  run("rtcSrcdoc", () => fr((f) => { f.srcdoc = S + ${JSON.stringify(rtcCode("rtcSrcdoc"))} + E; }));
  run("rtcHtml", () => { const d = document.createElement("div"); d.innerHTML = "<iframe srcdoc='" + (S + ${JSON.stringify(rtcCode("rtcHtml"))} + E).replaceAll("'", "&#39;").replaceAll("<", "&lt;") + "'></iframe>"; document.body.append(d); });
  run("rtcShadow", () => { const d = document.createElement("div"); document.body.append(d); const f = document.createElement("iframe"); f.srcdoc = S + ${JSON.stringify(rtcCode("rtcShadow"))} + E; d.attachShadow({ mode: "closed" }).append(f); });
  run("rtcBlob", () => fr((f) => { f.src = URL.createObjectURL(new Blob([S + ${JSON.stringify(rtcCode("rtcBlob"))} + E], { type: "text/html" })); }));
  run("rtcData", () => fr((f) => { f.src = "data:text/html," + encodeURIComponent(S + ${JSON.stringify(rtcCode("rtcData"))} + E); }));
  run("rtcJs", () => fr((f) => { f.src = "javascript:" + ${JSON.stringify(rtcCode("rtcJs"))}; }));
  for (const [rel, port] of ${JSON.stringify(Object.entries(tcps))}) { const l = document.createElement("link"); l.rel = rel; if (rel === "preload") l.as = "script"; l.href = "http://${lan}:" + port + "/"; document.head.append(l); }
  await new Promise((ok) => setTimeout(ok, 5000));
  R.module = document.querySelector("#m").textContent;
  parent.postMessage(R, "*");
  setTimeout(() => { location.href = "/evil.svg"; }, 1500);
})();
</script>`;
await listen("app", (q, r) => {
  reqs.push(
    `${q.url} 合言葉${/t7_device=token/.test(q.headers.cookie ?? "") ? "あり" : "なし"} origin=${q.headers.origin ?? "-"} dest=${q.headers["sec-fetch-dest"] ?? "-"} xff=${/^100\./.test(q.headers["x-forwarded-for"] ?? "") ? "tailnet" : q.headers["x-forwarded-for"]}`,
  );
  const type = q.url.endsWith(".js")
    ? "text/javascript"
    : q.url.endsWith(".json")
      ? "application/json"
      : q.url.endsWith(".svg")
        ? "image/svg+xml"
        : "text/html; charset=utf-8";
  r.setHeader(
    "content-security-policy",
    type.startsWith("text/html") ? CSP : "sandbox; default-src 'none'; style-src 'unsafe-inline'",
  );
  r.setHeader("access-control-allow-origin", "*");
  r.setHeader("content-type", type);
  if (q.url === "/assets/m.js") return r.end('document.querySelector("#m").textContent = "モジュールが動いた"');
  if (q.url === "/data.json") return r.end('{"ok":"読めた"}');
  if (q.url === "/i.svg") return r.end('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>');
  if (q.url === "/evil.svg")
    return r.end(`<svg xmlns="http://www.w3.org/2000/svg"><script><![CDATA[${rtcCode("rtcSvg")}]]></script></svg>`);
  r.end(
    `<!doctype html>${PRELUDE}<iframe srcdoc="${(`<script>${rtcCode("rtcWrite")}</script>`).replaceAll('"', "&quot;")}"></iframe>${APP}`,
  );
});
await listen("aidc", (q, r) => {
  if (q.url === "/report") {
    let b = "";
    q.on("data", (d) => (b += d));
    q.on("end", () => {
      r.end();
      report = JSON.parse(b);
    });
    return;
  }
  if (q.url.startsWith("/api")) {
    hits.push(
      `AIDC の口 ${q.method} origin=${q.headers.origin} 合言葉${/t7_device/.test(q.headers.cookie ?? "") ? "あり" : "なし"}`,
    );
    return r.end("x");
  }
  if (q.url === "/favicon.ico") return r.end();
  r.setHeader("set-cookie", "t7_device=token; Path=/; HttpOnly; Secure; SameSite=Strict");
  r.setHeader("content-security-policy", `frame-src ${url("app")}`);
  r.setHeader("content-type", "text/html; charset=utf-8");
  r.end(`<!doctype html><meta name=viewport content="width=device-width"><title>AIDC</title><p>代わりの AIDC</p>
<iframe id=f name='{"score":"7"}' sandbox="allow-scripts allow-forms" src="${url("app")}/" width=340 height=400></iframe><script>
let store;
onmessage = (e) => { if (e.source !== document.querySelector("#f").contentWindow) return; if (e.data.store) { store = e.data.store; return; } setTimeout(() => fetch("/report", { method: "POST", body: JSON.stringify({ ...e.data, store, from: e.origin, cookieOfAidc: document.cookie }) }), 6000); };
</script>`);
});

const out = join(import.meta.dirname, "out");
mkdirSync(out, { recursive: true });
const set = mkdtempSync(join(tmpdir(), "aidc-t7-"));
const sim = (...a) =>
  execFileSync("xcrun", ["simctl", "--set", set, ...a], {
    encoding: "utf8",
    maxBuffer: 1e8,
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
try {
  const rt = JSON.parse(sim("list", "runtimes", "-j"))
    .runtimes.filter((x) => x.isAvailable && x.platform === "iOS")
    .at(-1);
  const type = rt.supportedDeviceTypes.find((d) => /^iPhone \d\d$/.test(d.name)) ?? rt.supportedDeviceTypes[0];
  const id = sim("create", "t7", type.identifier, rt.identifier);
  sim("boot", id);
  sim("bootstatus", id, "-b");
  sim("openurl", id, `${url("aidc")}/`);
  for (let i = 0; i < 120 && !report; i++) await new Promise((ok) => setTimeout(ok, 500));
  await new Promise((ok) => setTimeout(ok, 3000));
  sim("io", id, "screenshot", join(out, "t8.png"));
} finally {
  const text = JSON.stringify({ report, hits, reqs }, null, 1).replaceAll(host, "HOST").replaceAll(lan, "LAN");
  writeFileSync(join(out, "t8.json"), text);
  console.log(text);
  for (const r of relays) r.kill();
  try {
    sim("shutdown", "all");
    sim("delete", "all");
  } catch {}
  execFileSync("rm", ["-rf", set]);
  process.exit(0);
}

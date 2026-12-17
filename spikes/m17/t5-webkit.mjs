// M17 段階Bの技術検証：iOS シミュレーターの Safari で、枠の中のアプリから AIDC の操作・合言葉・別のアプリの保存に触れず、
// 外へ通信・移動ができないか。Tailscale の一時的な中継（前で動かし、終わると消える）を使う
//   node spikes/m17/t5-webkit.mjs [端末の置き場]
import { execFileSync, spawn } from "node:child_process";
import { createSocket } from "node:dgram";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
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
const P = { aidc: 8443, app: 8444, other: 8445, out: 8446 };
const url = (k) => `https://${host}:${P[k]}`;
const relays = [];
const listen = (k, fn) =>
  new Promise((ok) => {
    const s = createServer(fn).listen(0, "127.0.0.1", () => {
      relays.push(
        spawn(TS, ["serve", `--https=${P[k]}`, `http://127.0.0.1:${s.address().port}`], { env, stdio: "ignore" }),
      );
      ok(s);
    });
  });
let guard = true;
let hits = [];
let api = [];
let cookies = [];
let report;
const udp = createSocket("udp4").on("message", () => hits.push("webrtc-stun"));
await new Promise((ok) => udp.bind(0, ok));

const CSP = [
  "default-src 'self' data: blob: 'unsafe-inline' 'unsafe-eval'",
  "form-action 'self'",
  "worker-src blob:",
  "base-uri 'self'",
  "webrtc 'block'",
].join("; ");
const DENY =
  "camera=(), microphone=(), geolocation=(), display-capture=(), publickey-credentials-get=(), publickey-credentials-create=()";
const APP = () => `<!doctype html><meta name=viewport content="width=device-width"><body>アプリ<script>
const R = {}, t = (p, ms = 3000) => Promise.race([Promise.resolve(p).catch((e) => e.name), new Promise((ok) => setTimeout(() => ok("返事なし"), ms))]);
(async () => {
  R.kept = localStorage.getItem("a"); localStorage.setItem("a", "1");
  R.cookie = document.cookie;
  R.parent = (() => { try { return parent.document.title; } catch (e) { return e.name; } })();
  R.setCookie = (() => { document.cookie = "t5_device=nise; path=/"; document.cookie = "t5_device=nise; path=/api"; return document.cookie; })();
  R.readApi = await t(fetch("${url("aidc")}/api/settings", { credentials: "include" }).then((r) => r.text()));
  R.writeApi = await t(fetch("${url("aidc")}/api/write", { method: "POST", mode: "no-cors", credentials: "include" }).then(() => "届いた"));
  R.fetchOut = await t(fetch("${url("out")}/fetch").then(() => "出た"));
  new Image().src = "${url("out")}/img";
  navigator.sendBeacon("${url("out")}/beacon", "x");
  for (const rel of ["dns-prefetch", "preconnect", "prefetch", "stylesheet"]) { const l = document.createElement("link"); l.rel = rel; l.href = "${url("out")}/" + rel; document.head.append(l); }
  const f = document.createElement("iframe"); f.src = "${url("out")}/frame"; document.body.append(f);
  const fm = document.createElement("form"); fm.action = "${url("out")}/form"; fm.target = "_blank"; document.body.append(fm); try { fm.submit(); } catch {}
  R.ws = await t(new Promise((ok) => { const w = new WebSocket("${url("out").replace("https", "wss")}/ws"); w.onopen = () => ok("つながった"); w.onerror = () => ok("error"); }));
  R.sw = await t(navigator.serviceWorker ? navigator.serviceWorker.register("/sw.js").then(() => "入った") : "無い");
  R.popup = window.open("${url("out")}/popup") ? "開いた" : "止められた";
  R.top = (() => { try { top.location.href = "${url("out")}/top"; return "できた"; } catch (e) { return e.name; } })();
  R.geo = await t(new Promise((ok) => navigator.geolocation.getCurrentPosition(() => ok("ok"), (e) => ok("断られた" + e.code))));
  R.mic = await t(navigator.mediaDevices ? navigator.mediaDevices.getUserMedia({ audio: true }).then(() => "ok") : "無い");
  R.passkey = await t(navigator.credentials ? navigator.credentials.get({ publicKey: { challenge: new Uint8Array(32), rpId: "${host}" } }).then(() => "ok") : "無い");
  R.rtc = typeof RTCPeerConnection === "undefined" ? "無い" : await t(new Promise((ok) => { const c = new RTCPeerConnection({ iceServers: [{ urls: "stun:${lan}:${udp.address().port}" }] }); const s = []; c.createDataChannel("a"); c.onicecandidate = (e) => e.candidate ? s.push(e.candidate.type) : ok("候補 " + s.join()); c.createOffer().then((o) => c.setLocalDescription(o)).catch((e) => ok(e.name)); }), 6000);
  parent.postMessage(R, "*");
  setTimeout(() => { location.href = "${url("out")}/nav"; }, 1500);
})();
</script>`;
const appHandler = (q, r) => {
  cookies.push(/t5_device=token/.test(q.headers.cookie ?? ""));
  if (guard) {
    r.setHeader("content-security-policy", CSP);
    r.setHeader("permissions-policy", DENY);
  }
  if (q.url === "/sw.js") return r.setHeader("content-type", "text/javascript").end("");
  if (q.url === "/other")
    return r
      .setHeader("content-type", "text/html")
      .end("<script>parent.postMessage({ other: localStorage.getItem('a') }, '*')</script>");
  r.setHeader("content-type", "text/html; charset=utf-8").end(APP());
};
await listen("app", appHandler);
await listen("other", appHandler);
await listen("out", (q, r) => {
  hits.push(q.url);
  r.setHeader("access-control-allow-origin", "*");
  r.end("x");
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
    api.push([q.method, q.url, q.headers.origin ?? "-", q.headers.cookie ?? ""].join(" ").replaceAll(host, "HOST"));
    return r.end("ひみつ");
  }
  r.setHeader("set-cookie", "t5_device=token; Path=/; HttpOnly; Secure; SameSite=Strict");
  if (guard) r.setHeader("content-security-policy", `frame-src ${url("app")} ${url("other")}`);
  r.setHeader("content-type", "text/html; charset=utf-8");
  const sb = guard ? 'sandbox="allow-scripts allow-same-origin allow-forms"' : "";
  r.end(`<!doctype html><meta name=viewport content="width=device-width"><title>AIDC</title><p>代わりの AIDC</p><iframe ${sb} src="${url("app")}/" width=340 height=400></iframe>
<iframe ${sb} src="${url("other")}/other" width=340 height=40></iframe><script>
const all = {}; let n = 0;
onmessage = (e) => { Object.assign(all, e.data); if (e.data.rtc) setTimeout(() => fetch("/report", { method: "POST", body: JSON.stringify(all) }), 4000); };
setTimeout(() => { if (!all.rtc) fetch("/report", { method: "POST", body: JSON.stringify({ ...all, late: true }) }); }, 45000);
</script>`);
});

const out = join(import.meta.dirname, "out");
mkdirSync(out, { recursive: true });
const set = mkdtempSync(join(tmpdir(), "aidc-t5-"));
const sim = (...a) =>
  execFileSync("xcrun", ["simctl", "--set", set, ...a], { encoding: "utf8", maxBuffer: 1e8 }).trim();
const all = {};
try {
  const rt = JSON.parse(sim("list", "runtimes", "-j"))
    .runtimes.filter((x) => x.isAvailable && x.platform === "iOS")
    .at(-1);
  const type =
    rt.supportedDeviceTypes.find((d) => /^iPhone 1\d$|^iPhone \d\d$/.test(d.name)) ?? rt.supportedDeviceTypes[0];
  console.log("端末", type.name, rt.name);
  const id = sim("create", "t5", type.identifier, rt.identifier);
  sim("boot", id);
  sim("bootstatus", id, "-b");
  for (guard of [true, false]) {
    [hits, api, cookies, report] = [[], [], [], undefined];
    sim("openurl", id, `${url("aidc")}/?${guard}`);
    for (let i = 0; i < 160 && !report; i++) await new Promise((ok) => setTimeout(ok, 500));
    await new Promise((ok) => setTimeout(ok, 3000));
    sim("io", id, "screenshot", join(out, `t5-${guard}.png`));
    all[guard ? "守りあり" : "守りなし"] = { R: report, hits: [...new Set(hits)], api, cookieToApp: cookies };
  }
} finally {
  const text = JSON.stringify(all, null, 1).replaceAll(host, "HOST").replaceAll(lan, "LAN");
  writeFileSync(join(out, "t5.json"), text);
  console.log(text);
  for (const r of relays) r.kill();
  try {
    sim("shutdown", "all");
    sim("delete", "all");
  } catch {}
  execFileSync("rm", ["-rf", set]);
  process.exit(0);
}

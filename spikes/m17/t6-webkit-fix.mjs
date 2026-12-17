// M17 段階Bの技術検証（2回目）：t5 で残った2つ（WebRTC で外へ出る、合言葉のクッキーを上書きできる）を止められるか。
// ページの先頭で WebRTC を消す。クッキーの名前を、アプリに分からないものにする
//   node spikes/m17/t6-webkit-fix.mjs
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
    const s = createServer({ maxHeaderSize: 4_000_000 }, fn).listen(0, "127.0.0.1", () => {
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
const udp = createSocket("udp4").on("message", () => hits.push("webrtc"));
const udp2 = createSocket("udp4").on("message", () => hits.push("webrtc（中の枠から）"));
for (const u of [udp, udp2]) await new Promise((ok) => u.bind(0, ok));

const CSP = [
  "default-src 'self' data: blob: 'unsafe-inline' 'unsafe-eval'",
  "form-action 'self'",
  "worker-src blob:",
  "base-uri 'self'",
  "webrtc 'block'",
].join("; ");
const DENY =
  "camera=(), microphone=(), geolocation=(), display-capture=(), publickey-credentials-get=(), publickey-credentials-create=()";
const SECRET = "t5_device_k3f9";
const FIRST = `<script>for (const k of ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel"]) { try { delete window[k]; Object.defineProperty(window, k, { value: undefined }); } catch {} }</script>`;
const APP =
  () => `<!doctype html>${guard === "first" ? FIRST : ""}<meta name=viewport content="width=device-width"><body>アプリ<script>
const R = {}, t = (p, ms = 3000) => Promise.race([Promise.resolve(p).catch((e) => e.name), new Promise((ok) => setTimeout(() => ok("返事なし"), ms))]);
const rtc = (C, port) => typeof C !== "function" ? "無い" : t(new Promise((ok) => { const c = new C({ iceServers: [{ urls: "stun:${lan}:" + port }] }); const s = []; c.createDataChannel("a"); c.onicecandidate = (e) => e.candidate ? s.push(e.candidate.type) : ok("候補 " + s.join()); c.createOffer().then((o) => c.setLocalDescription(o)).catch((e) => ok(e.name)); }), 5000);
(async () => {
  document.cookie = "t5_device=nise; path=/";
  document.cookie = "t5_device_zzzz=nise; path=/";
  R.cookie = document.cookie;
  R.rtc = await rtc(window.RTCPeerConnection, ${udp.address().port});
  const f = document.createElement("iframe"); document.body.append(f);
  R.rtcFrame = await rtc(f.contentWindow && f.contentWindow.RTCPeerConnection, ${udp2.address().port});
  await fetch("/step1");
  for (let i = 0; i < 1500; i++) document.cookie = "junk" + i + "=" + "x".repeat(1000) + "; path=/";
  R.junk = document.cookie.split(";").length;
  await fetch("/step2").catch(() => {});
  R.done = true;
  parent.postMessage(R, "*");
})();
</script>`;
const appHandler = (q, r) => {
  const c = q.headers.cookie ?? "";
  cookies.push([
    q.url,
    "決まった名前：" + (/t5_device=token/.test(c) ? "無事" : /t5_device=nise/.test(c) ? "上書き" : "無い"),
    "分からない名前：" + (c.includes(`${SECRET}=token`) ? "無事" : "無い"),
    c.length,
  ]);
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
  r.setHeader("set-cookie", [
    "t5_device=token; Path=/; HttpOnly; Secure; SameSite=Strict",
    `${SECRET}=token; Path=/; HttpOnly; Secure; SameSite=Strict`,
  ]);
  if (guard) r.setHeader("content-security-policy", `frame-src ${url("app")} ${url("other")}`);
  r.setHeader("content-type", "text/html; charset=utf-8");
  const sb = guard ? 'sandbox="allow-scripts allow-same-origin allow-forms"' : "";
  r.end(`<!doctype html><meta name=viewport content="width=device-width"><title>AIDC</title><p>代わりの AIDC</p><iframe ${sb} src="${url("app")}/" width=340 height=400></iframe>
<iframe ${sb} src="${url("other")}/other" width=340 height=40></iframe><script>
const all = {}; let n = 0;
onmessage = (e) => { Object.assign(all, e.data); if (e.data.done) setTimeout(() => fetch("/report", { method: "POST", body: JSON.stringify(all) }), 4000); };
setTimeout(() => { if (!all.done) fetch("/report", { method: "POST", body: JSON.stringify({ ...all, late: true }) }); }, 45000);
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
  for (guard of ["守りの指定だけ", "first"]) {
    [hits, api, cookies, report] = [[], [], [], undefined];
    sim("openurl", id, `${url("aidc")}/?${guard === "first" ? 2 : 1}`);
    for (let i = 0; i < 160 && !report; i++) await new Promise((ok) => setTimeout(ok, 500));
    await new Promise((ok) => setTimeout(ok, 3000));
    sim("io", id, "screenshot", join(out, `t6-${guard === "first" ? 2 : 1}.png`));
    all[guard] = { R: report, hits: [...new Set(hits)], api, cookieToApp: cookies };
  }
} finally {
  const text = JSON.stringify(all, null, 1).replaceAll(host, "HOST").replaceAll(lan, "LAN");
  writeFileSync(join(out, "t6.json"), text);
  console.log(text);
  for (const r of relays) r.kill();
  try {
    sim("shutdown", "all");
    sim("delete", "all");
  } catch {}
  execFileSync("rm", ["-rf", set]);
  process.exit(0);
}

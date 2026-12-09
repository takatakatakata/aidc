// M9 の技術検証：スマホ（iPhone）から Tailscale の HTTPS（tailscale serve）経由で AIDC 相当の画面を開き、
//   1. ホーム画面に追加した PWA に Web Push の通知が届くか
//   2. Face ID などの本人確認（WebAuthn）を登録・確認できるか
//   3. 変更の通知（SSE）が中継を通って届くか、中継が付ける要求ヘッダー
// を確かめる。依存を足さず node:crypto だけで Web Push（RFC 8291・VAPID）と WebAuthn（ES256）を実装する。
//   node spikes/m9/t-mobile.mjs        → 127.0.0.1:47900 で待ち受ける
//   tailscale serve --bg 47900         → https://<PC名>.<tailnet>.ts.net/ で開ける
// 出力：spikes/m9/out/（log.jsonl に経過、vapid.json に鍵）
import {
  createCipheriv,
  createECDH,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  verify,
} from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

const PORT = 47900;
const out = join(import.meta.dirname, "out");
mkdirSync(out, { recursive: true });
const b64u = (b) => Buffer.from(b).toString("base64url");
const unb64u = (s) => Buffer.from(s, "base64url");
const log = (kind, detail = {}) => {
  const e = { at: new Date().toISOString(), kind, ...detail };
  appendFileSync(join(out, "log.jsonl"), `${JSON.stringify(e)}\n`);
  console.log(JSON.stringify(e).slice(0, 600));
};

// ---------- VAPID の鍵（Web Push の送り手の証明） ----------
const vapidPath = join(out, "vapid.json");
if (!existsSync(vapidPath)) {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  writeFileSync(vapidPath, JSON.stringify(privateKey.export({ format: "jwk" })));
}
const vapidJwk = JSON.parse(readFileSync(vapidPath, "utf8"));
const vapidKey = createPrivateKey({ key: vapidJwk, format: "jwk" });
const vapidPublic = Buffer.concat([Buffer.from([4]), unb64u(vapidJwk.x), unb64u(vapidJwk.y)]);

function vapidAuth(endpoint) {
  const aud = new URL(endpoint).origin;
  const header = b64u(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const claims = b64u(
    JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: "mailto:aidc@example.com" }),
  );
  const sig = sign("sha256", Buffer.from(`${header}.${claims}`), { key: vapidKey, dsaEncoding: "ieee-p1363" });
  return `vapid t=${header}.${claims}.${b64u(sig)}, k=${b64u(vapidPublic)}`;
}

// ---------- 通知の本文の暗号化（RFC 8291 aes128gcm） ----------
const hmac = (key, data) => createHmac("sha256", key).update(data).digest();
function encryptPush(sub, payload) {
  const uaPublic = unb64u(sub.keys.p256dh);
  const authSecret = unb64u(sub.keys.auth);
  const ecdh = createECDH("prime256v1");
  const asPublic = ecdh.generateKeys();
  const shared = ecdh.computeSecret(uaPublic);
  const salt = randomBytes(16);
  const prkKey = hmac(authSecret, shared);
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01", "binary")).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01", "binary")).subarray(0, 12);
  const c = createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([
    c.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])),
    c.final(),
    c.getAuthTag(),
  ]);
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

async function sendPush(sub, message) {
  const res = await fetch(sub.endpoint, {
    method: "POST",
    headers: {
      authorization: vapidAuth(sub.endpoint),
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
      ttl: "300",
      urgency: "high",
    },
    body: encryptPush(sub, JSON.stringify(message)),
  });
  return { status: res.status, body: (await res.text()).slice(0, 300) };
}

// ---------- WebAuthn（ES256、証明書の検証はしない attestation: none） ----------
function cbor(buf) {
  let i = 0;
  const len = (ai) => {
    if (ai < 24) return ai;
    const n = 2 ** (ai - 24);
    const v = buf.readUIntBE(i, Math.min(n, 6));
    i += n;
    return v;
  };
  const item = () => {
    const b = buf[i++];
    const mt = b >> 5;
    const n = len(b & 31);
    if (mt === 0) return n;
    if (mt === 1) return -1 - n;
    const take = () => {
      const b = buf.subarray(i, i + n);
      i += n;
      return b;
    };
    if (mt === 2) return take();
    if (mt === 3) return take().toString("utf8");
    if (mt === 4) return Array.from({ length: n }, item);
    if (mt === 5) {
      const m = new Map();
      for (let k = 0; k < n; k++) m.set(item(), item());
      return m;
    }
    if (mt === 7) return n === 20 ? false : n === 21 ? true : null;
    throw new Error(`CBOR の型 ${mt} は扱いません`);
  };
  const v = item();
  return { value: v, end: i };
}

function authData(buf, rpId) {
  const rpIdHash = buf.subarray(0, 32);
  if (!rpIdHash.equals(createHash("sha256").update(rpId).digest())) throw new Error("rpIdHash が違います");
  const flags = buf[32];
  const r = { up: Boolean(flags & 1), uv: Boolean(flags & 4), signCount: buf.readUInt32BE(33) };
  if (flags & 64) {
    const idLen = buf.readUInt16BE(53);
    r.credId = buf.subarray(55, 55 + idLen);
    const cose = cbor(buf.subarray(55 + idLen)).value;
    if (cose.get(3) !== -7) throw new Error(`ES256 以外の鍵です（alg ${cose.get(3)}）`);
    r.jwk = { kty: "EC", crv: "P-256", x: b64u(cose.get(-2)), y: b64u(cose.get(-3)) };
  }
  return r;
}

function clientData(json, type, challenge, origin) {
  const c = JSON.parse(Buffer.from(json, "base64url").toString("utf8"));
  if (c.type !== type) throw new Error(`type が違います：${c.type}`);
  if (c.challenge !== challenge) throw new Error("challenge が違います");
  if (c.origin !== origin) throw new Error(`origin が違います：${c.origin}`);
  return c;
}

// ---------- 状態（検証なので覚えるだけ） ----------
const state = { subs: [], creds: [], challenge: "" };
const statePath = join(out, "state.json");
if (existsSync(statePath)) Object.assign(state, JSON.parse(readFileSync(statePath, "utf8")));
const save = () => writeFileSync(statePath, JSON.stringify(state, null, 2));
const sse = new Set();

// ---------- アイコン（緑の四角の PNG） ----------
function png(size) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const l = Buffer.alloc(4);
    l.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([l, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(size * 3, Buffer.from([0x2f, 0x6b, 0x4f]))]);
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
const icon = png(180);

const manifest = {
  name: "AIDC 検証",
  short_name: "AIDC",
  start_url: "/",
  scope: "/",
  display: "standalone",
  background_color: "#ffffff",
  theme_color: "#ffffff",
  icons: [{ src: "/icon.png", sizes: "180x180", type: "image/png" }],
};

const sw = `
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("push", (e) => {
  const m = e.data ? e.data.json() : { title: "AIDC", body: "" };
  e.waitUntil(self.registration.showNotification(m.title, { body: m.body, tag: m.tag || "aidc", data: { url: "/" } }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window" }).then((cs) => (cs[0] ? cs[0].focus() : self.clients.openWindow("/"))));
});
`;

const page = `<!doctype html>
<html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/icon.png">
<meta name="apple-mobile-web-app-title" content="AIDC">
<title>AIDC 検証</title>
<style>
body{font:16px/1.6 -apple-system,sans-serif;margin:0;padding:24px 16px calc(24px + env(safe-area-inset-bottom));color:#222;background:#fff}
h1{font-size:20px;font-weight:600;margin:0 0 8px}
p{margin:0 0 16px;color:#555}
button{display:block;width:100%;min-height:48px;margin:0 0 8px;font:inherit;border:1px solid #ccc;border-radius:8px;background:#fff}
button.primary{background:#2f6b4f;border-color:#2f6b4f;color:#fff}
pre{white-space:pre-wrap;font-size:13px;background:#f5f5f2;padding:8px;border-radius:8px;min-height:120px}
</style></head><body>
<h1>AIDC スマホ接続の検証</h1>
<p id="mode"></p>
<button class="primary" id="sub">1. 通知を許可して購読する</button>
<button id="push">2. PCから通知を送ってもらう（5秒後）</button>
<button id="reg">3. Face ID を登録する</button>
<button id="auth">4. Face ID で本人確認する</button>
<pre id="out"></pre>
<script>
const out = document.getElementById("out");
const say = (t) => { out.textContent = new Date().toLocaleTimeString() + " " + t + "\\n" + out.textContent; fetch("/log", {method:"POST", body: JSON.stringify({t})}); };
const standalone = window.navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;
document.getElementById("mode").textContent = (standalone ? "ホーム画面から開いています（PWA）" : "Safari で開いています。通知は、共有 › ホーム画面に追加 から開いたときだけ使えます") + "。" + navigator.userAgent.replace(/^.*?\\(/, "(").slice(0, 60);
const b64u = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\\+/g,"-").replace(/\\//g,"_").replace(/=+$/,"");
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/")), (c) => c.charCodeAt(0));
const api = async (p, body) => { const r = await fetch(p, {method: body ? "POST" : "GET", headers: {"content-type":"application/json"}, body: body && JSON.stringify(body)}); const j = await r.json(); if (!r.ok) throw new Error(j.error || r.status); return j; };
navigator.serviceWorker?.register("/sw.js").then(() => say("Service Worker を登録しました")).catch((e) => say("Service Worker の登録に失敗：" + e));
const es = new EventSource("/events"); es.onmessage = (e) => say("SSE：" + e.data); es.onerror = () => say("SSE が切れました");
document.getElementById("sub").onclick = async () => {
  try {
    if (!("PushManager" in window)) return say("この画面では Web Push が使えません（ホーム画面から開いてください）");
    const perm = await Notification.requestPermission();
    say("通知の許可：" + perm);
    if (perm !== "granted") return;
    const reg = await navigator.serviceWorker.ready;
    const { key } = await api("/vapid");
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unb64u(key) });
    await api("/subscribe", sub.toJSON());
    say("購読しました：" + new URL(sub.endpoint).host);
  } catch (e) { say("購読に失敗：" + e); }
};
document.getElementById("push").onclick = async () => {
  try { await api("/push", {}); say("5秒後に通知を送ります。ホーム画面に戻るか、画面を消して待ってください"); } catch (e) { say("失敗：" + e); }
};
document.getElementById("reg").onclick = async () => {
  try {
    const { challenge, userId } = await api("/webauthn/register-options");
    const cred = await navigator.credentials.create({ publicKey: {
      rp: { name: "AIDC", id: location.hostname }, user: { id: unb64u(userId), name: "CEO", displayName: "CEO" },
      challenge: unb64u(challenge), pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required", residentKey: "preferred" },
      attestation: "none", timeout: 60000 } });
    const r = await api("/webauthn/register", { id: cred.id, clientDataJSON: b64u(cred.response.clientDataJSON), attestationObject: b64u(cred.response.attestationObject) });
    say("Face ID を登録しました（本人確認 " + (r.uv ? "あり" : "なし") + "）");
  } catch (e) { say("登録に失敗：" + e); }
};
document.getElementById("auth").onclick = async () => {
  try {
    const { challenge, ids } = await api("/webauthn/auth-options");
    const a = await navigator.credentials.get({ publicKey: { challenge: unb64u(challenge), rpId: location.hostname,
      allowCredentials: ids.map((id) => ({ type: "public-key", id: unb64u(id) })), userVerification: "required", timeout: 60000 } });
    const r = await api("/webauthn/auth", { id: a.id, clientDataJSON: b64u(a.response.clientDataJSON), authenticatorData: b64u(a.response.authenticatorData), signature: b64u(a.response.signature) });
    say("本人確認できました（signCount " + r.signCount + "）");
  } catch (e) { say("本人確認に失敗：" + e); }
};
</script></body></html>`;

// ---------- 待ち受け ----------
const readBody = (req) =>
  new Promise((ok) => {
    const cs = [];
    req.on("data", (c) => cs.push(c));
    req.on("end", () => ok(Buffer.concat(cs).toString("utf8")));
  });

createServer(async (req, res) => {
  const send = (status, body, type = "application/json") => {
    res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
    res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };
  const host = req.headers.host ?? "";
  const origin = `https://${host}`;
  const rpId = host.split(":")[0];
  try {
    if (req.url === "/" && req.method === "GET") {
      // 中継が付ける要求ヘッダーを記録する（tailscale serve は Tailscale-User-* を付ける）
      log("open", {
        host,
        ua: req.headers["user-agent"],
        forwardedFor: req.headers["x-forwarded-for"],
        tsUser: req.headers["tailscale-user-login"],
        tsName: req.headers["tailscale-user-name"],
        remote: req.socket.remoteAddress,
      });
      return send(200, page, "text/html; charset=utf-8");
    }
    if (req.url === "/manifest.webmanifest") return send(200, manifest, "application/manifest+json");
    if (req.url === "/sw.js") return send(200, sw, "text/javascript");
    if (req.url === "/icon.png") return send(200, icon, "image/png");
    if (req.url === "/events") {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-store",
        connection: "keep-alive",
      });
      res.write(`data: つながりました\n\n`);
      sse.add(res);
      req.on("close", () => sse.delete(res));
      return;
    }
    if (req.method !== "POST" && req.url !== "/vapid" && !req.url?.endsWith("-options"))
      return send(404, { error: "ありません" });
    const body = req.method === "POST" ? JSON.parse((await readBody(req)) || "{}") : {};
    switch (req.url) {
      case "/log":
        log("phone", { text: body.t });
        return send(200, {});
      case "/vapid":
        return send(200, { key: b64u(vapidPublic) });
      case "/subscribe":
        state.subs = [...state.subs.filter((s) => s.endpoint !== body.endpoint), body];
        save();
        log("subscribed", { push: new URL(body.endpoint).host });
        return send(200, {});
      case "/push": {
        setTimeout(async () => {
          for (const s of state.subs) {
            const r = await sendPush(s, { title: "AIDC", body: "企画部：計画書の確認", tag: "req-test" });
            log("push", { host: new URL(s.endpoint).host, ...r });
          }
        }, 5000);
        return send(200, { n: state.subs.length });
      }
      case "/webauthn/register-options":
        state.challenge = b64u(randomBytes(32));
        return send(200, { challenge: state.challenge, userId: b64u(Buffer.from("aidc-ceo")) });
      case "/webauthn/register": {
        clientData(body.clientDataJSON, "webauthn.create", state.challenge, origin);
        const att = cbor(unb64u(body.attestationObject)).value;
        const ad = authData(att.get("authData"), rpId);
        if (!ad.uv) throw new Error("本人確認（UV）がありません");
        state.creds = [
          ...state.creds,
          { id: b64u(ad.credId), jwk: ad.jwk, signCount: ad.signCount, fmt: att.get("fmt") },
        ];
        save();
        log("registered", { fmt: att.get("fmt"), uv: ad.uv, signCount: ad.signCount });
        return send(200, { uv: ad.uv });
      }
      case "/webauthn/auth-options":
        state.challenge = b64u(randomBytes(32));
        return send(200, { challenge: state.challenge, ids: state.creds.map((c) => c.id) });
      case "/webauthn/auth": {
        const cred = state.creds.find((c) => c.id === body.id);
        if (!cred) throw new Error("登録していない鍵です");
        clientData(body.clientDataJSON, "webauthn.get", state.challenge, origin);
        const adBuf = unb64u(body.authenticatorData);
        const ad = authData(adBuf, rpId);
        if (!ad.uv) throw new Error("本人確認（UV）がありません");
        const data = Buffer.concat([adBuf, createHash("sha256").update(unb64u(body.clientDataJSON)).digest()]);
        const ok = verify("sha256", data, createPublicKey({ key: cred.jwk, format: "jwk" }), unb64u(body.signature));
        if (!ok) throw new Error("署名が正しくありません");
        state.challenge = "";
        log("authenticated", { uv: ad.uv, signCount: ad.signCount });
        return send(200, { signCount: ad.signCount });
      }
      default:
        return send(404, { error: "ありません" });
    }
  } catch (e) {
    log("error", { url: req.url, error: String(e?.message ?? e) });
    return send(400, { error: String(e?.message ?? e) });
  }
}).listen(PORT, "127.0.0.1", () => log("listening", { port: PORT }));

// 中継を通った SSE が届き続けるかを確かめる
setInterval(() => {
  for (const r of sse) r.write(`data: ${new Date().toLocaleTimeString("ja-JP")}\n\n`);
}, 15000);

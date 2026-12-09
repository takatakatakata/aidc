import {
  createCipheriv,
  createECDH,
  createHmac,
  createPrivateKey,
  generateKeyPairSync,
  type KeyObject,
  randomBytes,
  sign,
} from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// スマホへのプッシュ通知（Web Push。RFC 8030・8291・8292）。外部のライブラリを使わず node:crypto で作る。
// 送り手の証明（VAPID）の鍵はAIDCが自分で作り、データ領域に置く（利用者のログイン情報ではない）。
// 技術検証 spikes/m9/t-mobile.mjs で、iPhone（web.push.apple.com）に届くことを確かめた。

export const VAPID_FILE = "push-vapid.json";
/** VAPID の連絡先。送り先（Apple など）が問題のあるときに連絡する宛先で、利用者の情報は入れない */
const VAPID_SUBJECT = "mailto:aidc@example.com";

const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const unb64u = (s: string) => Buffer.from(s, "base64url");

export interface PushKeys {
  /** 画面がブラウザに渡す公開鍵（applicationServerKey） */
  publicKey: string;
  key: KeyObject;
}

/** VAPID の鍵を読む。なければ作って保存する（本人だけが読める権限） */
export function vapidKeys(dataDir: string): PushKeys {
  const file = join(dataDir, VAPID_FILE);
  if (!existsSync(file)) {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    writeFileSync(file, JSON.stringify(privateKey.export({ format: "jwk" })), { mode: 0o600 });
    chmodSync(file, 0o600);
  }
  const jwk = JSON.parse(readFileSync(file, "utf8")) as { x: string; y: string };
  const key = createPrivateKey({ key: jwk as never, format: "jwk" });
  return { publicKey: b64u(Buffer.concat([Buffer.from([4]), unb64u(jwk.x), unb64u(jwk.y)])), key };
}

function vapidAuth(keys: PushKeys, endpoint: string) {
  const aud = new URL(endpoint).origin;
  const header = b64u(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const claims = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: VAPID_SUBJECT }));
  const sig = sign("sha256", Buffer.from(`${header}.${claims}`), { key: keys.key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${header}.${claims}.${b64u(sig)}, k=${keys.publicKey}`;
}

const hmac = (key: Buffer, data: Buffer) => createHmac("sha256", key).update(data).digest();

/** 通知の本文を受け手の鍵で暗号化する（aes128gcm） */
export function encryptPush(sub: { p256dh: string; auth: string }, payload: string): Buffer {
  const uaPublic = unb64u(sub.p256dh);
  const authSecret = unb64u(sub.auth);
  const ecdh = createECDH("prime256v1");
  const asPublic = ecdh.generateKeys();
  const shared = ecdh.computeSecret(uaPublic);
  const salt = randomBytes(16);
  const ikm = hmac(
    hmac(authSecret, shared),
    Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic, Buffer.from([1])]),
  );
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

export interface PushMessage {
  title: string;
  body: string;
  /** 同じ tag の通知は置き換わる */
  tag: string;
  /** 通知を押したときに開く画面（#inbox=依頼の id など） */
  url: string;
}

export type PushResult = "sent" | "gone" | "failed";

/** 1つの受け先に送る。受け先が無効（404・410）なら gone */
export async function sendPush(
  keys: PushKeys,
  sub: { endpoint: string; p256dh: string; auth: string },
  message: PushMessage,
  fetcher: typeof fetch = fetch,
): Promise<PushResult> {
  try {
    const res = await fetcher(sub.endpoint, {
      method: "POST",
      headers: {
        authorization: vapidAuth(keys, sub.endpoint),
        "content-encoding": "aes128gcm",
        "content-type": "application/octet-stream",
        ttl: String(24 * 3600),
        urgency: "high",
        topic: message.tag.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) || "aidc",
      },
      body: new Uint8Array(encryptPush(sub, JSON.stringify(message))),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 404 || res.status === 410) return "gone";
    return res.ok ? "sent" : "failed";
  } catch {
    return "failed";
  }
}

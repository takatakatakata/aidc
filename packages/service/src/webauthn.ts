import { createHash, createPublicKey, type JsonWebKey, randomBytes, verify } from "node:crypto";

// スマホ・タブレットの本人確認（要件「スマホ・タブレットからの操作」の乗っ取りへの対応）。WebAuthn のパスキーで、iPhone・iPad では Face ID・Touch ID を使う。
// 鍵は ES256 だけを受け付け、証明書の検証はしない（attestation: none。鍵が端末の中にあることより、
// 登録済みの端末で生体認証を通したこと＝UV を確かめるのが目的のため）。技術検証 spikes/m9/t-mobile.mjs で実機を確かめた。
// iCloud キーチェーンで同期されるパスキーは署名の回数が常に 0 のため、回数での複製の検出はしない。

/** 確認の問い（challenge）の有効期間 */
export const CHALLENGE_MS = 2 * 60_000;

export class WebAuthnError extends Error {}

const b64u = (b: Buffer) => b.toString("base64url");
const unb64u = (s: unknown) => {
  if (typeof s !== "string" || !s) throw new WebAuthnError("本人確認の値が足りません");
  return Buffer.from(s, "base64url");
};

export const newChallenge = () => b64u(randomBytes(32));

/** 最小限の CBOR の読み取り（鍵の情報と attestationObject に必要な型だけ） */
export function cbor(buf: Buffer): unknown {
  let i = 0;
  const len = (ai: number) => {
    if (ai < 24) return ai;
    if (ai > 27) throw new WebAuthnError("CBOR の長さが読めません");
    const n = 2 ** (ai - 24);
    if (i + n > buf.length) throw new WebAuthnError("CBOR が途中で切れています");
    const v = buf.readUIntBE(i, Math.min(n, 6));
    i += n;
    return v;
  };
  const take = (n: number) => {
    if (i + n > buf.length) throw new WebAuthnError("CBOR が途中で切れています");
    const b = buf.subarray(i, i + n);
    i += n;
    return b;
  };
  const item = (depth: number): unknown => {
    if (depth > 8 || i >= buf.length) throw new WebAuthnError("CBOR が読めません");
    const b = buf[i++] as number;
    const mt = b >> 5;
    const n = len(b & 31);
    if (mt === 0) return n;
    if (mt === 1) return -1 - n;
    if (mt === 2) return take(n);
    if (mt === 3) return take(n).toString("utf8");
    if (mt === 4) return Array.from({ length: n }, () => item(depth + 1));
    if (mt === 5) {
      const m = new Map<unknown, unknown>();
      for (let k = 0; k < n; k++) m.set(item(depth + 1), item(depth + 1));
      return m;
    }
    if (mt === 7) return n === 20 ? false : n === 21 ? true : null;
    throw new WebAuthnError(`CBOR の型 ${mt} は扱いません`);
  };
  return item(0);
}

interface AuthData {
  uv: boolean;
  credentialId?: string;
  publicKey?: JsonWebKey;
}

function authData(buf: Buffer, rpId: string): AuthData {
  if (buf.length < 37) throw new WebAuthnError("認証の情報が短すぎます");
  if (!buf.subarray(0, 32).equals(createHash("sha256").update(rpId).digest()))
    throw new WebAuthnError("ほかの接続先の鍵です");
  const flags = buf[32] as number;
  const r: AuthData = { uv: Boolean(flags & 4) };
  if (flags & 64) {
    const idLen = buf.readUInt16BE(53);
    r.credentialId = b64u(buf.subarray(55, 55 + idLen));
    const cose = cbor(buf.subarray(55 + idLen));
    if (!(cose instanceof Map) || cose.get(3) !== -7 || cose.get(-1) !== 1)
      throw new WebAuthnError("この端末の鍵の種類には対応していません（ES256 だけ）");
    r.publicKey = { kty: "EC", crv: "P-256", x: b64u(cose.get(-2) as Buffer), y: b64u(cose.get(-3) as Buffer) };
  }
  return r;
}

function clientData(json: Buffer, type: string, challenge: string, origin: string) {
  let c: { type?: unknown; challenge?: unknown; origin?: unknown };
  try {
    c = JSON.parse(json.toString("utf8"));
  } catch {
    throw new WebAuthnError("本人確認の値が読めません");
  }
  if (c.type !== type) throw new WebAuthnError("本人確認の種類が違います");
  if (c.challenge !== challenge) throw new WebAuthnError("本人確認の期限が切れました。もう一度やり直してください");
  if (c.origin !== origin) throw new WebAuthnError("ほかの接続元からの本人確認です");
}

export interface Expect {
  challenge: string;
  rpId: string;
  origin: string;
}

/** 鍵の登録（navigator.credentials.create の結果）を確かめ、鍵の識別子と公開鍵を返す */
export function verifyRegistration(
  body: { clientDataJSON?: unknown; attestationObject?: unknown },
  expect: Expect,
): { credentialId: string; publicKey: string } {
  clientData(unb64u(body.clientDataJSON), "webauthn.create", expect.challenge, expect.origin);
  const att = cbor(unb64u(body.attestationObject));
  const raw = att instanceof Map ? att.get("authData") : undefined;
  if (!Buffer.isBuffer(raw)) throw new WebAuthnError("鍵の情報が読めません");
  const ad = authData(raw, expect.rpId);
  if (!ad.uv) throw new WebAuthnError("パスキーでの本人確認（Face ID・Touch ID など）が行われていません");
  if (!ad.credentialId || !ad.publicKey) throw new WebAuthnError("鍵の情報がありません");
  return { credentialId: ad.credentialId, publicKey: JSON.stringify(ad.publicKey) };
}

export interface Assertion {
  id?: unknown;
  clientDataJSON?: unknown;
  authenticatorData?: unknown;
  signature?: unknown;
}

/** 本人確認（navigator.credentials.get の結果）を、登録した鍵で確かめる */
export function verifyAssertion(a: Assertion, key: { credentialId: string; publicKey: string }, expect: Expect): void {
  if (a.id !== key.credentialId) throw new WebAuthnError("この端末に登録した鍵ではありません");
  const cd = unb64u(a.clientDataJSON);
  clientData(cd, "webauthn.get", expect.challenge, expect.origin);
  const adBuf = unb64u(a.authenticatorData);
  const ad = authData(adBuf, expect.rpId);
  if (!ad.uv) throw new WebAuthnError("パスキーでの本人確認（Face ID・Touch ID など）が行われていません");
  const data = Buffer.concat([adBuf, createHash("sha256").update(cd).digest()]);
  const pub = createPublicKey({ key: JSON.parse(key.publicKey) as JsonWebKey, format: "jwk" });
  if (!verify("sha256", data, pub, unb64u(a.signature))) throw new WebAuthnError("本人確認の署名が正しくありません");
}

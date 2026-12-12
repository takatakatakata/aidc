import type { Device } from "@aidc/shared";
import { useEffect, useId, useRef, useState } from "react";
import { call, errorText } from "./api.ts";
import { setVerifier } from "./web-bridge.ts";

// スマホ・タブレットの本人確認（要件「スマホ・タブレットからの操作」）。承認・決裁・中止などの前に、パスキー
// （端末の中に作る本人確認の鍵。使うときに Face ID・Touch ID など機種ごとの方法で確かめる）で確かめる。
// 画面の文言は機種によらず「パスキー」とする。iPhone・iPad の Safari は、画面を押した直後でないと確認を出さない
// ことがあるため、確認の画面を出して「パスキーで確認する」を押してもらってから呼ぶ。鍵がない端末では、先に鍵を作る。

interface Options {
  mode: "register" | "assert";
  challenge: string;
  rpId: string;
  userId: string;
  userName: string;
  credentialId: string | null;
}

const toBuf = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const toB64u = (b: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(b)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

const CANCELLED = "パスキーで確認できませんでした。もう一度押すか、やめてください";
const unsupported = () => !window.PublicKeyCredential || !navigator.credentials;

/** この端末に本人確認の鍵を作り、実行サービスに登録する */
export async function registerPasskey(): Promise<Device> {
  if (unsupported()) throw new Error("このブラウザはパスキーでの本人確認に対応していません");
  const o = await call<Options>("GET", "/api/devices/me/passkey/options");
  if (o.mode !== "register") throw new Error("この端末には本人確認の鍵がすでにあります");
  let cred: PublicKeyCredential;
  try {
    cred = (await navigator.credentials.create({
      publicKey: {
        rp: { name: "AIDC", id: o.rpId },
        user: { id: toBuf(o.userId), name: o.userName, displayName: `AIDC（${o.userName}）` },
        challenge: toBuf(o.challenge),
        pubKeyCredParams: [{ type: "public-key", alg: -7 }],
        authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required" },
        attestation: "none",
        timeout: 60_000,
      },
    })) as PublicKeyCredential;
  } catch {
    throw new Error(CANCELLED);
  }
  const r = cred.response as AuthenticatorAttestationResponse;
  return call<Device>("POST", "/api/devices/me/passkey", {
    clientDataJSON: toB64u(r.clientDataJSON),
    attestationObject: toB64u(r.attestationObject),
  });
}

/** パスキーで確かめ、操作に付ける確認の結果を返す */
async function assertPasskey(): Promise<string> {
  if (unsupported()) throw new Error("このブラウザはパスキーでの本人確認に対応していません");
  const o = await call<Options>("GET", "/api/devices/me/passkey/options");
  if (o.mode !== "assert" || !o.credentialId) throw new Error("この端末には本人確認の鍵がありません");
  let a: PublicKeyCredential;
  try {
    a = (await navigator.credentials.get({
      publicKey: {
        challenge: toBuf(o.challenge),
        rpId: o.rpId,
        allowCredentials: [{ type: "public-key", id: toBuf(o.credentialId) }],
        userVerification: "required",
        timeout: 60_000,
      },
    })) as PublicKeyCredential;
  } catch {
    throw new Error(CANCELLED);
  }
  const r = a.response as AuthenticatorAssertionResponse;
  const json = JSON.stringify({
    id: a.id,
    clientDataJSON: toB64u(r.clientDataJSON),
    authenticatorData: toB64u(r.authenticatorData),
    signature: toB64u(r.signature),
  });
  return toB64u(new TextEncoder().encode(json).buffer);
}

type Ask = { mode: "register" | "assert"; reason: string; done(v: string | null): void };

/** 本人確認の画面。スマホ・タブレットの画面に1つだけ置く */
export function VerifyDialog() {
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setVerifier(
      (mode, reason) =>
        new Promise((resolve) => {
          setError(undefined);
          setAsk({ mode, reason, done: resolve });
        }),
    );
    return () => setVerifier(undefined);
  }, []);
  useEffect(() => {
    if (ask) ref.current?.focus();
  }, [ask]);
  if (!ask) return null;
  const finish = (v: string | null) => {
    ask.done(v);
    setAsk(null);
  };
  const go = async () => {
    setBusy(true);
    setError(undefined);
    try {
      if (ask.mode === "register") {
        await registerPasskey();
        // 鍵を作ったら、続けて確認する（もう一度押してもらう）
        setAsk({ ...ask, mode: "assert" });
        return;
      }
      finish(await assertPasskey());
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const register = ask.mode === "register";
  return (
    <div className="ph-verify-scrim" role="presentation">
      <div className="ph-verify" role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1} ref={ref}>
        <h2 id={id} className="ph-h2">
          本人確認
        </h2>
        <p className="ph-verify-text">
          {register
            ? "この端末で初めての本人確認です。まず、この端末にパスキー（本人確認の鍵）を作ります。鍵は端末の中に作られ、確かめるときの Face ID・Touch ID などの情報はAIDCに送られません。"
            : "承認・決裁・中止など影響の大きい操作の前に、パスキーで本人確認をします。"}
        </p>
        {error && (
          <p className="ph-error" role="alert">
            {error}
          </p>
        )}
        <button type="button" className="btn primary ph-btn" disabled={busy} onClick={() => void go()}>
          {busy ? "確かめています…" : register ? "パスキーを登録する" : "パスキーで確認する"}
        </button>
        <button type="button" className="btn ph-btn" disabled={busy} onClick={() => finish(null)}>
          やめる
        </button>
      </div>
    </div>
  );
}

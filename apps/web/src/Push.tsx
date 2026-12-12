import type { Device } from "@aidc/shared";
import { useState } from "react";
import { call, errorText } from "./api.ts";
import { isIOS } from "./phone.ts";

// スマホ・タブレットの通知の受け先（要件「スマホ・タブレットからの操作」の通知）。iPhone・iPad では、ホーム画面に追加したAIDCから開いたときだけ
// 通知を受けられる。許可を求めるのは「通知を受け取る」を押したときだけにする（開いただけでは尋ねない）。

const toBuf = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

export const standalone = () =>
  (navigator as Navigator & { standalone?: boolean }).standalone === true ||
  matchMedia("(display-mode: standalone)").matches;

export function pushSupport(): "ok" | "not-installed" | "unsupported" {
  const ok = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  if (ok) return "ok";
  return isIOS() && !standalone() ? "not-installed" : "unsupported";
}

async function subscribe() {
  const permission = await Notification.requestPermission();
  if (permission !== "granted")
    throw new Error(
      "通知が許可されていません。iPhone・iPad の「設定 › 通知 › AIDC」で通知を許可してから、もう一度押してください",
    );
  const { publicKey } = await call<{ publicKey: string }>("GET", "/api/devices/me/push");
  const reg = await navigator.serviceWorker.ready;
  const old = await reg.pushManager.getSubscription();
  if (old) await old.unsubscribe();
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBuf(publicKey) });
  return call<Device>("PUT", "/api/devices/me/push", sub.toJSON());
}

async function unsubscribe() {
  const reg = await navigator.serviceWorker.ready;
  await (await reg.pushManager.getSubscription())?.unsubscribe();
  return call<Device>("DELETE", "/api/devices/me/push");
}

/** 設定 › この端末 の通知の欄 */
export function PushControl({ device, method, onChange }: { device: Device; method?: string; onChange(): void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const support = pushSupport();
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      onChange();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {support === "not-installed" && (
        <p className="ph-note">
          通知を受けるには、Safari の共有ボタンから「ホーム画面に追加」し、ホーム画面のAIDCから開いてください。
        </p>
      )}
      {support === "unsupported" && <p className="ph-note">このブラウザは通知に対応していません。</p>}
      {method === "app" && (
        <p className="ph-note">
          いまは「設定 › 通知設定」で「アプリ内だけ」にしているため、この端末には通知を送りません。
        </p>
      )}
      {error && (
        <p className="ph-error" role="alert">
          {error}
        </p>
      )}
      {support === "ok" &&
        (device.hasPush ? (
          <button type="button" className="btn ph-btn" disabled={busy} onClick={() => void run(unsubscribe)}>
            {busy ? "止めています…" : "通知を止める"}
          </button>
        ) : (
          <button type="button" className="btn primary ph-btn" disabled={busy} onClick={() => void run(subscribe)}>
            {busy ? "登録しています…" : "通知を受け取る"}
          </button>
        ))}
    </>
  );
}

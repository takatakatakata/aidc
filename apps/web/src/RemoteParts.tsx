import type { Device, SettingsResponse } from "@aidc/shared";
import { useEffect, useState } from "react";
import { errorText, useLive } from "./api.ts";
import { useConnection } from "./connection.ts";
import { when } from "./labels.ts";
import { useOldScreen } from "./new-screen.ts";
import { PushControl } from "./Push.tsx";
import { registerPasskey } from "./Verify.tsx";

// スマホとタブレットの画面で共通に使う部品（要件「スマホ・タブレットからの操作」）：
// 「PCに接続できません」の帯、通知を押したときの開き先、設定の「この端末」

/** PCに届かない間と、開いたままの画面が古くなったときに、画面の上に出す（要件「スマホ・タブレットからの操作」） */
export function OfflineBar() {
  const c = useConnection();
  const old = useOldScreen();
  if (c.online)
    return old ? (
      <div className="ph-offline ph-new" role="status">
        <span>AIDC が新しくなりました。書きかけの内容は消えます。</span>
        <button type="button" className="btn" onClick={() => location.reload()}>
          再読み込み
        </button>
      </div>
    ) : null;
  return (
    <div className="ph-offline" role="alert">
      <b className="ph-offline-title">PCに接続できません</b>
      <span>
        {c.lastConnected ? `最後に接続：${when(c.lastConnected)}。` : ""}
        PCが起動していて、Tailscale
        につながっているか確認してください。つながるまで操作は受け付けません。つながると自動で戻ります。
      </span>
    </div>
  );
}

export type OpenLink = { inbox: string } | { room: string };

/**
 * 通知を押したときの開き先。#inbox=依頼の id ならその依頼、#room=部署の id ならその部署の部屋を開く。
 * 画面を開いたときの URL と、開いている画面への知らせ（サービスワーカーから）の両方を受け取る
 */
export function useOpenLinks(open: ((link: OpenLink) => void) | undefined) {
  useEffect(() => {
    if (!open) return;
    const handle = (url: string) => {
      const m = /#(inbox|room)=([\w-]+)/.exec(url);
      if (!m?.[2]) return;
      history.replaceState(null, "", location.pathname);
      open(m[1] === "inbox" ? { inbox: m[2] } : { room: m[2] });
    };
    handle(location.hash);
    const onMessage = (e: MessageEvent<{ type?: string; url?: string }>) => {
      if (e.data?.type === "aidc-open" && e.data.url) handle(e.data.url);
    };
    navigator.serviceWorker?.addEventListener("message", onMessage);
    return () => navigator.serviceWorker?.removeEventListener("message", onMessage);
  }, [open]);
}

/** 設定の「この端末」：端末名・接続先・登録日・通知の受け取り・パスキー */
export function ThisDevice({ device: initial }: { device?: Device }) {
  const me = useLive<Device>("/api/devices/me", ["devices"]);
  const settings = useLive<SettingsResponse>("/api/settings", ["settings"]);
  const device = me.data ?? initial;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const register = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await registerPasskey();
      void me.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  if (!device) return <p className="empty">{me.error ?? "読み込んでいます…"}</p>;
  return (
    <>
      <dl className="ph-dl">
        <dt>端末名</dt>
        <dd>{device.name}</dd>
        <dt>接続先</dt>
        <dd>{location.host}（非公開のネットワーク）</dd>
        <dt>登録日</dt>
        <dd>{when(device.approvedAt)}</dd>
        <dt>通知</dt>
        <dd>{device.hasPush ? "CEOへの依頼とメンションを受け取ります" : "受け取りません"}</dd>
        <dt>本人確認</dt>
        <dd>{device.hasPasskey ? "パスキーで確認します（登録済み）" : "まだパスキーを登録していません"}</dd>
      </dl>
      <PushControl device={device} method={settings.data?.values["notify.method"]} onChange={() => void me.reload()} />
      {!device.hasPasskey && (
        <>
          <p className="ph-note">
            承認や中止の前に、この端末の Face ID・Touch ID などで本人確認をします。初めて確認するときにも登録できます。
          </p>
          {error && (
            <p className="ph-error" role="alert">
              {error}
            </p>
          )}
          <button type="button" className="btn primary ph-btn" disabled={busy} onClick={() => void register()}>
            {busy ? "登録中…" : "パスキーを登録"}
          </button>
        </>
      )}
    </>
  );
}

/** PCでだけ変更できる項目の説明（設定の「この端末」の下に出す） */
export const PC_ONLY_NOTE =
  "乗っ取られたときの被害が大きい項目は、PCでだけ変更します。この端末を失くしたときは、PCで登録を解除してください。";
export const PC_ONLY_LIST = (
  <ul>
    <li>権限とモデル、接続の設定（「緊急時の制限」で制限を強める操作は、この端末でもできます）</li>
    <li>スマホ・タブレットからの操作（端末の一覧と解除、有効・無効）</li>
    <li>データの削除・バックアップ・復元</li>
  </ul>
);

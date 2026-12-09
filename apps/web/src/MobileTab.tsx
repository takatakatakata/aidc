import type { Device, DevicePairing, MobileStatus, SettingsValues } from "@aidc/shared";
import qrcode from "qrcode-generator";
import { useEffect, useId, useMemo, useState } from "react";
import { call, errorText, useLive } from "./api.ts";
import { when } from "./labels.ts";
import { Field } from "./Projects.tsx";
import { Notice } from "./ui.tsx";

// 設定 › スマホからの操作（要件「スマホからの操作」。PCでだけ開く）：Tailscale での接続の準備、
// 登録用のQRコードと許可、登録した端末の一覧と解除、スマホからの操作全体の有効・無効

type Key = keyof SettingsValues;
type TabProps = { value(k: Key): string; set(k: Key, v: string): void };

export function MobileTab({ value, set }: TabProps) {
  const enabledId = useId();
  return (
    <>
      <Connection />
      <section className="section">
        <h3>スマホからの操作</h3>
        <Field
          label="スマホからの操作"
          id={enabledId}
          help="無効にすると、登録した端末からも操作できなくなります。端末を失くしたときは、下の一覧でその端末の登録を解除してください"
        >
          <label className="switch">
            <input
              id={enabledId}
              type="checkbox"
              checked={value("mobile.enabled") === "1"}
              onChange={(e) => set("mobile.enabled", e.target.checked ? "1" : "0")}
            />
            {value("mobile.enabled") === "1" ? "有効" : "無効"}
          </label>
        </Field>
      </section>
      <Devices />
    </>
  );
}

const TAILSCALE: Record<MobileStatus["tailscale"], string> = {
  missing: "入っていません",
  stopped: "動いていません（起動してログインしてください）",
  running: "動いています",
};

function Connection() {
  const status = useLive<MobileStatus | null>("/api/mobile", ["devices"]);
  const s = status.data;
  return (
    <section className="section">
      <div className="section-head">
        <h3>接続の準備</h3>
        <button type="button" className="btn sm" onClick={() => void status.reload()}>
          確かめ直す
        </button>
      </div>
      <p className="muted">
        スマホからは、自分の端末だけをつなぐ非公開のネットワーク（Tailscale）を通してこのPCにつなぎます。インターネットには公開しません。PCとスマホに
        Tailscale を入れて同じアカウントでログインし、Tailscale の管理画面で HTTPS 証明書を有効にしてください。
      </p>
      <Notice text={status.error} />
      {s === null && <p className="empty">この起動のしかたでは、スマホからの操作を使えません。</p>}
      {s && (
        <div className="status">
          <div className="row">
            <span className="label">Tailscale</span>
            <span className="value">{TAILSCALE[s.tailscale]}</span>
          </div>
          {s.host && (
            <div className="row">
              <span className="label">このPCの名前</span>
              <span className="value path">{s.host}</span>
            </div>
          )}
          {s.tailscale === "running" && (
            <div className="row">
              <span className="label">HTTPS 証明書</span>
              <span className="value">{s.https ? "使えます" : "有効になっていません"}</span>
            </div>
          )}
          {s.tailscale === "running" && (
            <div className="row">
              <span className="label">スマホからの接続</span>
              <span className="value">
                {s.served
                  ? `${s.url} で受け付けています`
                  : s.otherProxy
                    ? `中継がほかの用途で使われています（${s.otherProxy}）`
                    : "端末を追加すると受け付けます"}
              </span>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function Devices() {
  const list = useLive<Device[]>("/api/devices", ["devices"]);
  const [pairing, setPairing] = useState<DevicePairing>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [ask, setAsk] = useState<Device>();
  const devices = list.data ?? [];
  const pending = devices.filter((d) => d.status === "pending");
  const active = devices.filter((d) => d.status === "active");

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      await list.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const start = () => act(async () => setPairing(await call<DevicePairing>("POST", "/api/devices/pairings")));
  const stop = () =>
    act(async () => {
      if (pairing) await call("DELETE", `/api/devices/${pairing.device.id}/pairing`);
      setPairing(undefined);
    });

  return (
    <section className="section">
      <div className="section-head">
        <h3>登録した端末{list.data ? `（${active.length}台）` : ""}</h3>
        {!pairing && (
          <button type="button" className="btn" disabled={busy} onClick={() => void start()}>
            端末を追加
          </button>
        )}
      </div>
      <Notice text={error ?? list.error} />
      {pairing && <PairingPanel pairing={pairing} onStop={() => void stop()} />}
      {pending.map((d) => (
        <div key={d.id} className="confirm-bar" role="alert">
          <span className="confirm-text">「{d.name}」が登録を申し込んでいます。自分のスマホなら許可してください。</span>
          <button
            type="button"
            className="btn sm"
            disabled={busy}
            onClick={() => void act(() => call("DELETE", `/api/devices/${d.id}/pairing`))}
          >
            許可しない
          </button>
          <button
            type="button"
            className="btn sm primary"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                await call("POST", `/api/devices/${d.id}/approve`, { version: d.version });
                if (pairing?.device.id === d.id) setPairing(undefined);
              })
            }
          >
            許可する
          </button>
        </div>
      ))}
      {ask && (
        <div className="confirm-bar" role="alert">
          <span className="confirm-text">
            「{ask.name}」の登録を解除します。この端末からは操作できなくなり、使うには登録し直します。
          </span>
          <button type="button" className="btn sm" onClick={() => setAsk(undefined)}>
            やめる
          </button>
          <button
            type="button"
            className="btn sm danger-fill"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                await call("POST", `/api/devices/${ask.id}/revoke`, { version: ask.version });
                setAsk(undefined);
              })
            }
          >
            解除する
          </button>
        </div>
      )}
      {active.length > 0 && (
        <table className="t">
          <thead>
            <tr>
              <th>端末名</th>
              <th>登録日</th>
              <th>最後の接続</th>
              <th>本人確認</th>
              <th>通知</th>
              <th>
                <span className="sr-only">操作</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {active.map((d) => (
              <tr key={d.id}>
                <td>{d.name}</td>
                <td className="nowrap">{when(d.approvedAt)}</td>
                <td className="nowrap">{d.lastSeenAt ? when(d.lastSeenAt) : "まだありません"}</td>
                <td className="nowrap">{d.hasPasskey ? "Face ID など" : "未登録"}</td>
                <td className="nowrap">{d.hasPush ? "受け取る" : "受け取らない"}</td>
                <td>
                  <button
                    type="button"
                    className="btn sm"
                    aria-label={`「${d.name}」の登録を解除`}
                    onClick={() => setAsk(d)}
                  >
                    解除
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {list.data && active.length === 0 && !pairing && <p className="empty">まだ登録した端末はありません。</p>}
    </section>
  );
}

/** 登録用のQRコード。使い捨てで、期限が来たら表示をやめる */
function PairingPanel({ pairing, onStop }: { pairing: DevicePairing; onStop(): void }) {
  const [left, setLeft] = useState(() => Date.parse(pairing.expiresAt) - Date.now());
  useEffect(() => {
    const t = setInterval(() => setLeft(Date.parse(pairing.expiresAt) - Date.now()), 1000);
    return () => clearInterval(t);
  }, [pairing.expiresAt]);
  const cells = useMemo(() => {
    const q = qrcode(0, "M");
    q.addData(pairing.url);
    q.make();
    const n = q.getModuleCount();
    const dark: [number, number][] = [];
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) dark.push([c, r]);
    return { n, dark };
  }, [pairing.url]);
  const expired = left <= 0;
  const m = Math.max(0, Math.floor(left / 60_000));
  const sec = Math.max(0, Math.floor((left % 60_000) / 1000));
  return (
    <div className="pair-panel">
      {expired ? (
        <p className="pair-expired">QRコードの期限が切れました。もう一度「端末を追加」を押してください。</p>
      ) : (
        <svg
          className="pair-qr"
          viewBox={`-4 -4 ${cells.n + 8} ${cells.n + 8}`}
          role="img"
          aria-label="スマホの登録用のQRコード"
          shapeRendering="crispEdges"
        >
          <rect x={-4} y={-4} width={cells.n + 8} height={cells.n + 8} fill="#fff" />
          {cells.dark.map(([x, y]) => (
            <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} fill="#000" />
          ))}
        </svg>
      )}
      <div className="pair-steps">
        <ol>
          <li>スマホで Tailscale をつなぎます。</li>
          <li>スマホのカメラでこのQRコードを読み取り、Safari で開きます。</li>
          <li>スマホで端末名を確かめて申し込み、このPCで「許可する」を押します。</li>
          <li>登録できたら、Safari の共有ボタンから「ホーム画面に追加」します（通知を受けるのに要ります）。</li>
        </ol>
        <p className="muted small">
          {expired ? "" : `あと${m}分${String(sec).padStart(2, "0")}秒で使えなくなります。`}
          QRコードは1回だけ使えます。
        </p>
        <button type="button" className="btn sm" onClick={onStop}>
          {expired ? "閉じる" : "やめる"}
        </button>
      </div>
    </div>
  );
}

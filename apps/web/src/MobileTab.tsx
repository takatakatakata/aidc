import {
  DEVICE_KIND_LABEL,
  type Device,
  type DevicePairing,
  type MobileStatus,
  type SettingsValues,
} from "@aidc/shared";
import qrcode from "qrcode-generator";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { call, errorText, useLive } from "./api.ts";
import { when } from "./labels.ts";
import { Field } from "./Projects.tsx";
import { Notice } from "./ui.tsx";

// 設定 › スマホ・タブレットからの操作（要件「スマホ・タブレットからの操作」。PCでだけ開く）：Tailscale での接続の準備、
// 登録用のQRコードと許可、登録した端末の一覧と解除、スマホ・タブレットからの操作全体の有効・無効

type Key = keyof SettingsValues;
type TabProps = { value(k: Key): string; set(k: Key, v: string): void };

export function MobileTab({ value, set }: TabProps) {
  const enabledId = useId();
  return (
    <>
      <Connection />
      <section className="section">
        <h3>スマホ・タブレットからの操作</h3>
        <Field
          label="スマホ・タブレットからの操作"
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

/** いまの状態から、次にやること */
function nextSteps(s: MobileStatus): { title: string; steps: React.ReactNode[] } | null {
  if (s.tailscale === "missing")
    return {
      title: "Tailscale を入れる",
      steps: [
        <>
          このPCに Tailscale を入れます（
          <a className="mobile-next-link" href="https://tailscale.com/download/mac" target="_blank" rel="noreferrer">
            Mac 版のダウンロード
          </a>
          ）。入れたら起動して、自分のアカウントでログインします。
        </>,
        "iPhone に App Store から Tailscale を入れ、PCと同じアカウントでログインします。",
        "入れ終わったら、右上の「確かめ直す」を押してください。",
      ],
    };
  if (s.tailscale === "stopped")
    return {
      title: "Tailscale を起動する",
      steps: [
        "このPCで Tailscale を起動し、ログインして「接続」にします（メニューバーのアイコンから）。",
        "起動したら、右上の「確かめ直す」を押してください。",
      ],
    };
  if (!s.https)
    return {
      title: "HTTPS 証明書を有効にする",
      steps: [
        <>
          Tailscale の管理画面の
          <a className="mobile-next-link" href="https://login.tailscale.com/admin/dns" target="_blank" rel="noreferrer">
            DNS の設定
          </a>
          を開きます。
        </>,
        "「MagicDNS」と「HTTPS Certificates」を有効にします。",
        "有効にしたら、右上の「確かめ直す」を押してください。",
      ],
    };
  if (s.otherProxy)
    return {
      title: "ほかの用途の中継を確かめる",
      steps: [
        `Tailscale の中継（HTTPS）が、ほかの用途（${s.otherProxy}）で使われています。AIDC はほかの用途の中継を上書きしません。以前に開発版の AIDC で設定した中継が残っている場合もこの表示になります。`,
        <>
          その中継が要らなければ、ターミナルで{" "}
          <code>/Applications/Tailscale.app/Contents/MacOS/Tailscale serve --https=443 off</code>{" "}
          を実行して外し、「端末を追加」を押してください（Homebrew で入れた場合は{" "}
          <code>tailscale serve --https=443 off</code>）。
        </>,
      ],
    };
  if (!s.served)
    return {
      title: "スマホ・タブレットからの受け付けを始める",
      steps: ["下の「端末を追加」を押すと、スマホ・タブレットからの受け付けを始めて、登録用のQRコードを出します。"],
    };
  return null;
}

function Connection() {
  const status = useLive<MobileStatus | null>("/api/mobile", ["devices"]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [asking, setAsking] = useState(false);
  const s = status.data;
  const next = s ? nextSteps(s) : null;
  const stop = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await call("POST", "/api/mobile/stop");
      setAsking(false);
      await status.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="section">
      <div className="section-head">
        <h3>接続の準備</h3>
        <button type="button" className="btn sm" onClick={() => void status.reload()}>
          確かめ直す
        </button>
      </div>
      <p className="muted">
        スマホ・タブレットからは、自分の端末だけをつなぐ非公開のネットワーク（Tailscale）を通してこのPCにつなぎます。インターネットには公開しません。PCが起動していて
        Tailscale につながっている間だけ使えます。
      </p>
      <Notice text={status.error ?? error} />
      {s === null && <p className="empty">この起動のしかたでは、スマホ・タブレットからの操作を使えません。</p>}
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
              <span className="label">スマホ・タブレットからの接続</span>
              <span className="value">
                {s.served
                  ? `${s.url} で受け付けています`
                  : s.otherProxy
                    ? `中継がほかの用途で使われています（${s.otherProxy}）`
                    : "受け付けていません"}
              </span>
            </div>
          )}
        </div>
      )}
      {next && (
        <div className="mobile-next">
          <h4 className="mobile-next-title">次にやること：{next.title}</h4>
          <ol className="mobile-next-steps">
            {next.steps.map((st, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: 手順の順番は変わらない
              <li key={i}>{st}</li>
            ))}
          </ol>
        </div>
      )}
      {s?.served && (
        <>
          <p className="muted small">
            パスキー（本人確認の鍵）は「このPCの名前」にひも付きます。PCの名前や Tailscale
            のネットワークの名前を変えたら、端末を登録し直してください。
          </p>
          {asking ? (
            <div className="confirm-bar" role="alert">
              <span className="confirm-text">
                スマホ・タブレットからの受け付けをやめます（Tailscale
                の中継を外します）。登録した端末は残り、「端末を追加」で再開できます。
              </span>
              <button type="button" className="btn sm" onClick={() => setAsking(false)}>
                やめない
              </button>
              <button type="button" className="btn sm primary" disabled={busy} onClick={() => void stop()}>
                受け付けをやめる
              </button>
            </div>
          ) : (
            <div className="btns">
              <button type="button" className="btn sm" onClick={() => setAsking(true)}>
                受け付けをやめる
              </button>
            </div>
          )}
        </>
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
  const revoked = devices.filter((d) => d.status === "revoked");
  // 受け付けをやめたら、出しているQRコードは使えないので閉じる
  const mobile = useLive<MobileStatus | null>("/api/mobile", ["devices"]);
  const served = mobile.data?.served;
  const wasServed = useRef(served);
  useEffect(() => {
    if (wasServed.current && served === false) setPairing(undefined);
    wasServed.current = served;
  }, [served]);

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
          <span className="confirm-text">
            「{d.name}」（{DEVICE_KIND_LABEL[d.kind]}）が登録を申し込んでいます。自分の端末なら許可してください。
          </span>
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
              <th>種類</th>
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
                <td className="nowrap">{DEVICE_KIND_LABEL[d.kind]}</td>
                <td className="nowrap">{when(d.approvedAt)}</td>
                <td className="nowrap">{d.lastSeenAt ? when(d.lastSeenAt) : "まだありません"}</td>
                <td className="nowrap">{d.hasPasskey ? "パスキー" : "未登録"}</td>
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
      {revoked.length > 0 && (
        <details className="mobile-revoked">
          <summary className="mobile-revoked-summary">解除した端末（{revoked.length}台）</summary>
          <ul className="mobile-revoked-list">
            {revoked.map((d) => (
              <li key={d.id}>
                {d.name}（登録 {when(d.approvedAt)}・解除 {when(d.revokedAt)}）
              </li>
            ))}
          </ul>
        </details>
      )}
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
          aria-label="端末の登録用のQRコード"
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
          <li>スマホ・タブレットで Tailscale をつなぎます。</li>
          <li>その端末のカメラでこのQRコードを読み取り、Safari で開きます。</li>
          <li>その端末で端末名を確かめて申し込み、このPCで「許可する」を押します。</li>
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

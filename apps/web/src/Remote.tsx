import type { Device } from "@aidc/shared";
import { type ReactNode, useCallback, useEffect, useId, useState } from "react";
import { App } from "./App.tsx";
import { ApiError, call, errorText } from "./api.ts";
import { useConnection } from "./connection.ts";
import { when } from "./labels.ts";
import { PhoneMain } from "./PhoneApp.tsx";
import { standalone } from "./Push.tsx";
import { applyLayout, beforeSwitch, currentLayout, defaultDeviceName, deviceKind, layoutForWidth } from "./phone.ts";
import { OfflineError } from "./web-bridge.ts";

// PC以外（スマホ・タブレット）から開いた画面（要件「スマホ・タブレットからの操作」「タブレットからの操作」）。
// 登録していない端末では、PCに出したQRコードからの登録の申し込みと、PCの許可を待つ画面を出す。
// 登録済みなら、画面の構成（main.tsx で幅から決める）に合わせて、PCと同じ画面かスマホの画面を出す。

type Boot =
  | { kind: "loading" }
  | { kind: "ready"; device: Device }
  | { kind: "pair"; code: string }
  | { kind: "waiting"; device: Device }
  | { kind: "unpaired" }
  | { kind: "off"; message: string }
  | { kind: "offline"; message: string };

const pairCode = () => /(?:^#|&)pair=([\w-]+)/.exec(location.hash)?.[1];
const clearHash = () => history.replaceState(null, "", location.pathname);

export function RemoteApp() {
  const [boot, setBoot] = useState<Boot>({ kind: "loading" });
  const check = useCallback(async () => {
    try {
      const device = await call<Device>("GET", "/api/devices/me");
      if (pairCode()) clearHash();
      setBoot({ kind: "ready", device });
    } catch (e) {
      if (e instanceof OfflineError) return setBoot({ kind: "offline", message: e.message });
      if (e instanceof ApiError && e.status === 403) return setBoot({ kind: "off", message: e.message });
      const code = pairCode();
      if (code) return setBoot({ kind: "pair", code });
      // 申し込み済みで許可を待っている
      try {
        const d = await call<Device>("GET", "/api/pair/status");
        if (d.status === "pending") return setBoot({ kind: "waiting", device: d });
      } catch {
        // 申し込みもない
      }
      setBoot({ kind: "unpaired" });
    }
  }, []);
  useEffect(() => {
    void check();
  }, [check]);
  // 使っている間に幅が744ptをまたいだら、構成を切り替える（作成の途中の入力は、下書きに保存するかを尋ねて守る）
  const [layout, setLayout] = useState(currentLayout);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const onResize = () => {
      clearTimeout(t);
      t = setTimeout(() => {
        const next = layoutForWidth();
        if (next !== currentLayout()) beforeSwitch(() => setLayout(applyLayout(next)));
      }, 200);
    };
    window.addEventListener("resize", onResize);
    return () => {
      clearTimeout(t);
      window.removeEventListener("resize", onResize);
    };
  }, []);
  // PCが止まっていて開けなかったとき：つながったら自動で開き直す
  const conn = useConnection();
  useEffect(() => {
    if (conn.online && boot.kind === "offline") void check();
  }, [conn.online, boot.kind, check]);

  switch (boot.kind) {
    case "loading":
      return <Center title="AIDC">つないでいます…</Center>;
    case "ready":
      return layout === "tablet" ? <App device={boot.device} /> : <PhoneMain device={boot.device} />;
    case "pair":
      return <Pair code={boot.code} onDone={(d) => setBoot({ kind: "waiting", device: d })} />;
    case "waiting":
      return (
        <Waiting device={boot.device} onApproved={() => void check()} onLost={() => setBoot({ kind: "unpaired" })} />
      );
    case "unpaired":
      return <Unpaired />;
    case "off":
      return (
        <Center title="スマホ・タブレットからの操作は止めています">
          <p>{boot.message}</p>
          <button type="button" className="btn ph-btn" onClick={() => void check()}>
            もう一度つなぐ
          </button>
        </Center>
      );
    case "offline":
      return (
        <Center title="PCに接続できません">
          <p>PCが起動していて、Tailscale につながっているか確かめてください。つながると自動で開きます。</p>
          <LastConnected />
          <button type="button" className="btn ph-btn" onClick={() => void check()}>
            もう一度つなぐ
          </button>
        </Center>
      );
  }
}

function LastConnected() {
  const c = useConnection();
  return c.lastConnected ? <p className="ph-note">最後に接続：{when(c.lastConnected)}</p> : null;
}

function Center({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="ph-center">
      <h1 className="ph-h1">{title}</h1>
      <div className="ph-center-body">{children}</div>
    </main>
  );
}

function Unpaired() {
  return (
    <Center title="この端末を登録">
      <p>AIDCにつなぐには、この端末を登録します。</p>
      <ol className="ph-steps">
        <li>PCのAIDCで「設定 › スマホ・タブレットからの操作 › 端末を追加」を開きます。</li>
        <li>PCに表示されたQRコードを、この端末のカメラで読み取ります。</li>
        <li>開いた画面で端末名を確かめて申し込み、PCで許可します。</li>
      </ol>
      {standalone() && (
        <p className="ph-note">
          ホーム画面から開いた画面では登録できないことがあります。そのときは Safari
          でQRコードを読み取って登録し、ホーム画面に追加し直してください。
        </p>
      )}
    </Center>
  );
}

function Pair({ code, onDone }: { code: string; onDone(d: Device): void }) {
  const id = useId();
  const [name, setName] = useState(defaultDeviceName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const d = await call<Device>("POST", "/api/pair", { code, name, kind: deviceKind() });
      clearHash();
      onDone(d);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Center title="この端末を登録">
      <p>PCのAIDCに、この端末の登録を申し込みます。PCの画面に出る端末名で、自分の端末だと分かるようにしてください。</p>
      <label className="ph-label" htmlFor={id}>
        端末名
      </label>
      <input id={id} className="ph-input" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
      {error && (
        <p className="ph-error" role="alert">
          {error}
        </p>
      )}
      <button
        type="button"
        className="btn primary ph-btn"
        disabled={busy || !name.trim()}
        onClick={() => void submit()}
      >
        {busy ? "申し込んでいます…" : "登録を申し込む"}
      </button>
    </Center>
  );
}

function Waiting({ device, onApproved, onLost }: { device: Device; onApproved(): void; onLost(): void }) {
  useEffect(() => {
    const t = setInterval(async () => {
      try {
        const d = await call<Device>("GET", "/api/pair/status");
        if (d.status === "active") onApproved();
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) onLost();
      }
    }, 2000);
    return () => clearInterval(t);
  }, [onApproved, onLost]);
  return (
    <Center title="PCの許可を待っています">
      <p>
        PCのAIDCに「{device.name}
        」の申し込みが出ています。PCで「許可する」を押してください。5分たつと申し込みは無効になります。
      </p>
    </Center>
  );
}

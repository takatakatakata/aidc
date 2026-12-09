import type { CeoRequest, Device, Org } from "@aidc/shared";
import { type ReactNode, useCallback, useEffect, useId, useState } from "react";
import { ApiError, call, errorText, useLive } from "./api.ts";
import { REQUEST_KIND, when } from "./labels.ts";
import { OfflineError } from "./web-bridge.ts";

// スマホの画面（要件「スマホからの操作」、スマホ版の画面モック）。
// オフィスは出さず、受信箱を最初に開く。下のタブで受信箱・Message・プロジェクト・人事・設定を切り替える。
// 登録していない端末では、PCに出したQRコードからの登録の申し込みと、PCの許可を待つ画面を出す。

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
const standalone = () =>
  (navigator as Navigator & { standalone?: boolean }).standalone === true ||
  matchMedia("(display-mode: standalone)").matches;

export function PhoneApp() {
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

  switch (boot.kind) {
    case "loading":
      return <Center title="AIDC">つないでいます…</Center>;
    case "ready":
      return <Main device={boot.device} />;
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
        <Center title="スマホからの操作は止めています">
          <p>{boot.message}</p>
          <button type="button" className="btn ph-btn" onClick={() => void check()}>
            もう一度つなぐ
          </button>
        </Center>
      );
    case "offline":
      return (
        <Center title="PCに接続できません">
          <p>{boot.message}</p>
          <button type="button" className="btn ph-btn" onClick={() => void check()}>
            もう一度つなぐ
          </button>
        </Center>
      );
  }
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
        <li>PCのAIDCで「設定 › スマホからの操作 › 端末を追加」を開きます。</li>
        <li>PCに表示されたQRコードを、このスマホのカメラで読み取ります。</li>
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

const defaultName = () => {
  const ua = navigator.userAgent;
  return /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : "スマホ";
};

function Pair({ code, onDone }: { code: string; onDone(d: Device): void }) {
  const id = useId();
  const [name, setName] = useState(defaultName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const d = await call<Device>("POST", "/api/pair", { code, name });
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
      <p>
        PCのAIDCに、この端末の登録を申し込みます。PCの画面に出る端末名で、自分のスマホだと分かるようにしてください。
      </p>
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

// ---------- 登録済みの端末の画面 ----------

type PhoneTab = "inbox" | "message" | "projects" | "people" | "settings";

const TABS: [PhoneTab, string, ReactNode][] = [
  ["inbox", "受信箱", <path key="i" d="M4 13h4l2 3h4l2-3h4M4 13l2-8h12l2 8v6H4z" />],
  ["message", "Message", <path key="m" d="M5 5h14v10H9l-4 4z" />],
  ["projects", "プロジェクト", <path key="p" d="M8 6h11M8 12h11M8 18h11M4 6h.01M4 12h.01M4 18h.01" />],
  [
    "people",
    "人事",
    <path
      key="h"
      d="M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 19c0-3 3-5 6-5s6 2 6 5M16 5a3 3 0 0 1 0 6M18 14c2 1 3 3 3 5"
    />,
  ],
  ["settings", "設定", <path key="s" d="M4 7h10M18 7h2M4 17h4M12 17h8M14 5v4M8 15v4" />],
];

function Main({ device }: { device: Device }) {
  const [tab, setTab] = useState<PhoneTab>("inbox");
  const [hint, setHint] = useState(!standalone());
  const inbox = useLive<CeoRequest[]>("/api/inbox", ["inbox"]);
  const open = (inbox.data ?? []).filter((r) => r.status === "open");
  const title = TABS.find(([k]) => k === tab)?.[1] ?? "";
  return (
    <div className="ph-app">
      <header className="ph-header">
        <h1 className="ph-title">{title}</h1>
      </header>
      <main className="ph-main">
        {hint && (
          <div className="ph-hint" role="status">
            <p className="ph-hint-text">
              通知を受けるには、Safari の共有ボタンから「ホーム画面に追加」し、ホーム画面のアイコンから開いてください。
            </p>
            <button type="button" className="btn sm" onClick={() => setHint(false)}>
              閉じる
            </button>
          </div>
        )}
        {tab === "inbox" && <Inbox requests={open} error={inbox.error} loaded={Boolean(inbox.data)} />}
        {tab === "message" && <Later />}
        {tab === "projects" && <Later />}
        {tab === "people" && <Later />}
        {tab === "settings" && <PhoneSettings device={device} />}
      </main>
      <nav className="ph-tabs" aria-label="画面の切り替え">
        {TABS.map(([k, label, icon]) => (
          <button
            key={k}
            type="button"
            className={tab === k ? "ph-tab active" : "ph-tab"}
            aria-current={tab === k ? "page" : undefined}
            onClick={() => setTab(k)}
          >
            <span className="ph-tab-icon">
              <svg className="ph-tab-svg" viewBox="0 0 24 24" aria-hidden="true">
                {icon}
              </svg>
              {k === "inbox" && open.length > 0 && <span className="ph-badge">{open.length}</span>}
            </span>
            <span className="ph-tab-label">{label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}

function Inbox({ requests, error, loaded }: { requests: CeoRequest[]; error?: string; loaded: boolean }) {
  const org = useLive<Org>("/api/org", ["org"]);
  const dept = (id: string | null) => org.data?.departments.find((d) => d.id === id)?.name ?? "相談役";
  return (
    <>
      <section className="ph-count" aria-label="対応待ちの件数">
        <span className="ph-count-num">{loaded ? requests.length : "–"}</span>
        <span className="ph-count-label">件の対応待ち</span>
      </section>
      {error && (
        <p className="ph-error" role="alert">
          {error}
        </p>
      )}
      {loaded && requests.length === 0 && <p className="ph-empty">対応待ちの依頼はありません。</p>}
      <ul className="ph-list">
        {requests.map((r) => (
          <li key={r.id} className="ph-item">
            <span className="ph-item-meta">
              {dept(r.departmentId)}・{REQUEST_KIND[r.kind]}
            </span>
            <span className="ph-item-title">{r.title}</span>
            <span className="ph-item-when">{when(r.createdAt)}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

function Later() {
  return <p className="ph-empty">この画面は準備中です。いまはPCで操作してください。</p>;
}

function PhoneSettings({ device }: { device: Device }) {
  return (
    <>
      <section className="ph-section">
        <h2 className="ph-h2">この端末</h2>
        <dl className="ph-dl">
          <dt>端末名</dt>
          <dd>{device.name}</dd>
          <dt>接続先</dt>
          <dd>{location.host}（非公開のネットワーク）</dd>
          <dt>登録日</dt>
          <dd>{when(device.approvedAt)}</dd>
        </dl>
      </section>
      <section className="ph-section">
        <h2 className="ph-h2">PCでだけ変更できる項目</h2>
        <p className="ph-note">
          AI接続と認証、アクセス権限、スマホからの操作（端末の一覧と解除、有効・無効）、データの削除・バックアップ・復元は、乗っ取られたときの被害が大きいため、PCでだけ変更します。この端末を失くしたときは、PCで登録を解除してください。
        </p>
      </section>
    </>
  );
}

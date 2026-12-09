import type { AdvisorThread, CeoRequest, Device, Org, SettingsResponse } from "@aidc/shared";
import { type ReactNode, useCallback, useEffect, useId, useState } from "react";
import { AdvisorRoom } from "./Advisor.tsx";
import { ApiError, call, errorText, useLive } from "./api.ts";
import { useConnection } from "./connection.ts";
import { AppContext, type AppData, type MessageTarget, type SheetState, useApp } from "./context.tsx";
import { isOpen, when } from "./labels.ts";
import { Room as MsgRoom } from "./MessagePanel.tsx";
import { PushControl, standalone } from "./Push.tsx";
import { RequestCard } from "./RequestCard.tsx";
import { TopSheet, useSheetStack } from "./Sheets.tsx";
import { useShownOpen } from "./useShown.ts";
import { registerPasskey, VerifyDialog } from "./Verify.tsx";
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
  // PCが止まっていて開けなかったとき：つながったら自動で開き直す
  const conn = useConnection();
  useEffect(() => {
    if (conn.online && boot.kind === "offline") void check();
  }, [conn.online, boot.kind, check]);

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

/** PCに届かない間、画面の上に出す（要件「PCに接続できません」と最後に接続した時刻） */
function OfflineBar() {
  const c = useConnection();
  if (c.online) return null;
  return (
    <div className="ph-offline" role="alert">
      <b className="ph-offline-title">PCに接続できません</b>
      <span>
        {c.lastConnected ? `最後に接続：${when(c.lastConnected)}。` : ""}
        PCが起動していて、Tailscale
        につながっているか確かめてください。つながるまで操作は受け付けません。つながると自動で戻ります。
      </span>
    </div>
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

const ROOTS: Record<PhoneTab, SheetState[]> = {
  inbox: [],
  message: [],
  projects: [{ kind: "projects" }],
  people: [{ kind: "hr" }],
  settings: [],
};

/** 人事のタブの中の切り替え（社員・部署・役割） */
const PEOPLE: [string, string, SheetState][] = [
  ["hr", "社員", { kind: "hr" }],
  ["dept", "部署", { kind: "dept", chart: true }],
  ["roles", "役割", { kind: "roles" }],
];

type Room = { departmentId: string } | { advisor: true; threadId?: string };

function Main({ device }: { device: Device }) {
  const [tab, setTab] = useState<PhoneTab>("inbox");
  const [room, setRoom] = useState<Room | null>(null);
  const [hint, setHint] = useState(!standalone());
  const org = useLive<Org>("/api/org", ["org"]);
  const inbox = useLive<CeoRequest[]>("/api/inbox", ["inbox"]);
  const [root, setRoot] = useState<SheetState[]>([]);
  const message = useCallback((t: MessageTarget) => {
    if ("inbox" in t) {
      setTab("inbox");
      setRoot([]);
      return;
    }
    setTab("message");
    setRoot([]);
    setRoom(t);
  }, []);
  const { stack, setStack, nav, setGuard, leave, dialog } = useSheetStack({ message, root });
  const [focus, setFocus] = useState<string>();
  // 通知を押したとき：#inbox=依頼の id なら受信箱のその依頼、#room=部署の id ならその部屋を開く
  const openUrl = useCallback(
    (url: string) => {
      const m = /#(inbox|room)=([\w-]+)/.exec(url);
      if (!m) return;
      history.replaceState(null, "", location.pathname);
      setStack([]);
      setRoot([]);
      if (m[1] === "inbox") {
        setTab("inbox");
        setFocus(m[2]);
      } else {
        setTab("message");
        setRoom({ departmentId: m[2] as string });
      }
    },
    [setStack],
  );
  useEffect(() => {
    openUrl(location.hash);
    const onMessage = (e: MessageEvent<{ type?: string; url?: string }>) => {
      if (e.data?.type === "aidc-open" && e.data.url) openUrl(e.data.url);
    };
    navigator.serviceWorker?.addEventListener("message", onMessage);
    return () => navigator.serviceWorker?.removeEventListener("message", onMessage);
  }, [openUrl]);
  const go = (k: PhoneTab, r: SheetState[] = ROOTS[k]) =>
    leave(() => {
      setTab(k);
      setRoot(r);
      setStack(r);
      if (k === "message" && tab === "message") setRoom(null);
    });
  const open = (inbox.data ?? []).filter(isOpen);
  const data: AppData = {
    org: org.data,
    inbox: inbox.data,
    reloadInbox: () => void inbox.reload(),
    nav,
    setGuard,
    leave,
  };
  const overlay = stack.length > root.length;
  const peopleKey = PEOPLE.find(([, , st]) => st.kind === root[0]?.kind)?.[0] ?? "hr";
  const title = tab === "message" && room ? undefined : TABS.find(([k]) => k === tab)?.[1];

  return (
    <AppContext.Provider value={data}>
      <div className="ph-app">
        <OfflineBar />
        {!overlay && title && (
          <header className="ph-header">
            <h1 className="ph-title">{title}</h1>
            {tab === "people" && (
              <div className="seg ph-seg">
                {PEOPLE.map(([k, label, st]) => (
                  <button
                    key={k}
                    type="button"
                    className={peopleKey === k ? "active" : ""}
                    aria-pressed={peopleKey === k}
                    onClick={() => go("people", [st])}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </header>
        )}
        <main className={tab === "message" && room ? "ph-main ph-room-main" : "ph-main"} hidden={overlay}>
          {hint && tab === "inbox" && (
            <div className="ph-hint" role="status">
              <p className="ph-hint-text">
                通知を受けるには、Safari
                の共有ボタンから「ホーム画面に追加」し、ホーム画面のアイコンから開いてください。
              </p>
              <button type="button" className="btn sm" onClick={() => setHint(false)}>
                閉じる
              </button>
            </div>
          )}
          {tab === "inbox" && (
            <Inbox open={open.length} error={inbox.error} loaded={Boolean(inbox.data)} focus={focus} />
          )}
          {tab === "message" && !room && <Rooms onRoom={setRoom} />}
          {tab === "message" && room && <RoomView room={room} onRoom={setRoom} />}
          {root.length > 0 && (
            <div className="ph-sheet-root">
              <TopSheet stack={stack.slice(0, root.length)} />
            </div>
          )}
          {tab === "settings" && <PhoneSettings device={device} />}
        </main>
        {overlay && (
          <div className="ph-sheet">
            <TopSheet stack={stack} onBack={nav.back} />
          </div>
        )}
        <nav className="ph-tabs" aria-label="画面の切り替え">
          {TABS.map(([k, label, icon]) => (
            <button
              key={k}
              type="button"
              className={tab === k ? "ph-tab active" : "ph-tab"}
              aria-current={tab === k ? "page" : undefined}
              onClick={() => go(k)}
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
        {dialog}
        <VerifyDialog />
      </div>
    </AppContext.Provider>
  );
}

/** 受信箱：対応待ちの件数を大きく示し、依頼のカードから承認・差し戻し・回答する */
function Inbox({ open, error, loaded, focus }: { open: number; error?: string; loaded: boolean; focus?: string }) {
  const { inbox } = useApp();
  const [all, setAll] = useState(false);
  const visible = useShownOpen(inbox);
  const list = (inbox ?? []).filter((r) => all || visible(r) || r.id === focus);
  const has = list.some((r) => r.id === focus);
  useEffect(() => {
    if (focus && has) document.getElementById(`req-${focus}`)?.scrollIntoView({ block: "start" });
  }, [focus, has]);
  return (
    <>
      <section className="ph-count" aria-label="対応待ちの件数">
        <span className="ph-count-num">{loaded ? open : "–"}</span>
        <span className="ph-count-label">件の対応待ち</span>
      </section>
      <div className="seg ph-seg">
        <button type="button" className={all ? "" : "active"} aria-pressed={!all} onClick={() => setAll(false)}>
          対応待ち
        </button>
        <button type="button" className={all ? "active" : ""} aria-pressed={all} onClick={() => setAll(true)}>
          すべて
        </button>
      </div>
      {error && (
        <p className="ph-error" role="alert">
          {error}
        </p>
      )}
      {loaded && list.length === 0 && <p className="ph-empty">対応待ちの依頼はありません。</p>}
      <div className="ph-cards">
        {list.map((r) => (
          <div key={r.id} id={`req-${r.id}`} className={r.id === focus ? "ph-card focus" : "ph-card"}>
            <RequestCard request={r} />
          </div>
        ))}
      </div>
    </>
  );
}

/** Message の部屋の一覧：相談役、部署の部屋、解体した部署 */
function Rooms({ onRoom }: { onRoom(r: Room): void }) {
  const { org, inbox } = useApp();
  const threads = useLive<AdvisorThread[]>("/api/advisor/threads", ["advisor"]);
  const proposals = (threads.data ?? []).reduce((n, t) => n + t.openProposals, 0);
  const openIn = (id: string) => (inbox ?? []).filter((r) => isOpen(r) && r.departmentId === id).length;
  const departments = (org?.departments ?? []).filter((d) => !d.dissolved);
  const dissolved = (org?.departments ?? []).filter((d) => d.dissolved);
  const row = (key: string, name: string, sub: string, n: number, onClick: () => void, gone = false) => (
    <li key={key}>
      <button type="button" className={gone ? "ph-row gone" : "ph-row"} onClick={onClick}>
        <span className="ph-row-text">
          <span className="ph-row-title">{name}</span>
          {sub && <span className="ph-row-sub">{sub}</span>}
        </span>
        {n > 0 && <span className="ph-row-count">{n}</span>}
        <svg className="ph-row-go" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M9 5l7 7-7 7" />
        </svg>
      </button>
    </li>
  );
  return (
    <>
      <ul className="ph-rows">
        {row("advisor", "相談役", "組織の作り方や操作の案を相談します", proposals, () => onRoom({ advisor: true }))}
      </ul>
      <h2 className="ph-h2">部署の部屋</h2>
      <ul className="ph-rows">
        {departments.map((d) => row(d.id, d.name, d.domain, openIn(d.id), () => onRoom({ departmentId: d.id })))}
      </ul>
      {dissolved.length > 0 && (
        <>
          <h2 className="ph-h2">解体した部署</h2>
          <ul className="ph-rows">
            {dissolved.map((d) => row(d.id, d.name, "読み取り専用", 0, () => onRoom({ departmentId: d.id }), true))}
          </ul>
        </>
      )}
    </>
  );
}

function RoomView({ room, onRoom }: { room: Room; onRoom(r: Room | null): void }) {
  const { org } = useApp();
  const name =
    "advisor" in room ? "相談役" : (org?.departments.find((d) => d.id === room.departmentId)?.name ?? "部署");
  return (
    <div className="ph-room">
      <header className="ph-room-top">
        <button
          type="button"
          className="btn quiet icon ph-back"
          onClick={() => onRoom(null)}
          aria-label="部屋の一覧に戻る"
        >
          <svg className="ph-tab-svg" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M15 5l-7 7 7 7" />
          </svg>
        </button>
        <h1 className="ph-title">{name}</h1>
      </header>
      {"advisor" in room ? (
        <AdvisorRoom threadId={room.threadId} onThread={(threadId) => onRoom({ advisor: true, threadId })} />
      ) : (
        <MsgRoom departmentId={room.departmentId} />
      )}
    </div>
  );
}

/** スマホで開ける設定と確認の画面。PCでだけ変更できる項目はPCで行う */
const SETTINGS_LINKS: [string, string, SheetState][] = [
  ["利用枠", "5時間ごとの枠・週の枠の使用率とリセット予定", { kind: "usage" }],
  ["全体進捗", "部署ごとのプロジェクトの進み具合", { kind: "overview" }],
  ["資料室", "成果物と参考資料", { kind: "library" }],
  ["業務履歴", "組織と設定の変更の記録", { kind: "history" }],
  ["設定", "AI接続の初期値・実行管理・通知設定・会社情報", { kind: "settings", tab: "run" }],
];

function PhoneSettings({ device: initial }: { device: Device }) {
  const { nav } = useApp();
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
  return (
    <>
      <ul className="ph-rows">
        {SETTINGS_LINKS.map(([name, sub, st]) => (
          <li key={name}>
            <button type="button" className="ph-row" onClick={() => nav.open(st)}>
              <span className="ph-row-text">
                <span className="ph-row-title">{name}</span>
                <span className="ph-row-sub">{sub}</span>
              </span>
              <svg className="ph-row-go" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M9 5l7 7-7 7" />
              </svg>
            </button>
          </li>
        ))}
      </ul>
      <section className="ph-section">
        <h2 className="ph-h2">この端末</h2>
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
          <dd>{device.hasPasskey ? "Face ID などで確認します（鍵を登録済み）" : "まだ鍵を登録していません"}</dd>
        </dl>
        <PushControl
          device={device}
          method={settings.data?.values["notify.method"]}
          onChange={() => void me.reload()}
        />
        {!device.hasPasskey && (
          <>
            <p className="ph-note">
              承認・決裁・中止などの前に、Face ID などで本人確認をします。初めて確認するときに登録することもできます。
            </p>
            {error && (
              <p className="ph-error" role="alert">
                {error}
              </p>
            )}
            <button type="button" className="btn primary ph-btn" disabled={busy} onClick={() => void register()}>
              {busy ? "登録しています…" : "Face ID を登録する"}
            </button>
          </>
        )}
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

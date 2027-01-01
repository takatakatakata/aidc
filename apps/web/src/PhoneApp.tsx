import type { CeoRequest, Device, OpConfirm, Org } from "@aidc/shared";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { AdvisorRoom, useThreads } from "./Advisor.tsx";
import { useLive } from "./api.ts";
import { AppContext, type AppData, type MessageTarget, type SettingsTab, type SheetState, useApp } from "./context.tsx";
import { isOpen, when } from "./labels.ts";
import { Room as MsgRoom } from "./MessagePanel.tsx";
import { CeoNotices } from "./Notices.tsx";
import { isOpenOp, OpConfirmCard } from "./OpConfirmCard.tsx";
import { standalone } from "./Push.tsx";
import { type PhoneSize, phoneSize, setPhoneSize, setSwitchGuard } from "./phone.ts";
import { OfflineBar, type OpenLink, PC_ONLY_LIST, PC_ONLY_NOTE, ThisDevice, useOpenLinks } from "./RemoteParts.tsx";
import { RequestCard } from "./RequestCard.tsx";
import { phoneSettings } from "./Settings.tsx";
import { TopSheet, useSheetStack } from "./Sheets.tsx";
import { shownThreads } from "./threads.ts";
import { Icon, Notice, PhoneRow, RadioList, TabBar, TabPanel, WithMore } from "./ui.tsx";
import { useProjectTitles, useShownOpen } from "./useShown.ts";
import { VerifyDialog } from "./Verify.tsx";

// スマホの画面（要件「スマホ・タブレットからの操作」、スマホ版の画面モック）。
// オフィスは出さず、受信箱を最初に開く。下のタブで受信箱・Message・プロジェクト・人事・設定を切り替える。
// 登録と接続の待ちは Remote.tsx（タブレットと共通）。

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

/** 通知の案内を閉じたことを、この端末に残す */
const HINT_KEY = "aidc.push-hint-closed";

export function PhoneMain({ device }: { device: Device }) {
  const [tab, setTab] = useState<PhoneTab>("inbox");
  const [room, setRoom] = useState<Room | null>(null);
  const [hint, setHint] = useState(() => !standalone() && localStorage.getItem(HINT_KEY) !== "1");
  const org = useLive<Org>("/api/org", ["org"]);
  const inbox = useLive<CeoRequest[]>("/api/inbox", ["inbox"]);
  const ops = useLive<OpConfirm[]>("/api/op-confirms", ["inbox"]);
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
  // 通知を押したとき：依頼なら受信箱のその依頼、部署ならその部屋を開く
  const openLink = useCallback(
    (link: OpenLink) => {
      setStack([]);
      setRoot([]);
      if ("inbox" in link) {
        setTab("inbox");
        setFocus(link.inbox);
      } else {
        setTab("message");
        setRoom({ departmentId: link.room });
      }
    },
    [setStack],
  );
  useOpenLinks(openLink);
  // 幅が広くなってPCと同じ構成に切り替える前に、作成の途中の入力を守る
  useEffect(() => {
    setSwitchGuard(leave);
    return () => setSwitchGuard(null);
  }, [leave]);
  const go = (k: PhoneTab, r: SheetState[] = ROOTS[k]) =>
    leave(() => {
      setTab(k);
      setRoot(r);
      setStack(r);
      if (k === "message" && tab === "message") setRoom(null);
      // 前の画面で送った位置を残さず、上の操作から見せる（要件 Q132 (1)）
      window.scrollTo(0, 0);
    });
  const open = [...(inbox.data ?? []).filter(isOpen), ...(ops.data ?? []).filter(isOpenOp)];
  const data: AppData = {
    org: org.data,
    inbox: inbox.data,
    reloadInbox: () => void inbox.reload(),
    ops: ops.data,
    reloadOps: () => void ops.reload(),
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
              <TabBar
                id="people"
                label="人事"
                tabs={PEOPLE.map(([k, label]) => [k, label] as const)}
                value={peopleKey}
                onChange={(k) => {
                  const st = PEOPLE.find(([p]) => p === k)?.[2];
                  if (st) go("people", [st]);
                }}
              />
            )}
          </header>
        )}
        <main className={tab === "message" && room ? "ph-main ph-room-main" : "ph-main"} hidden={overlay}>
          {hint && tab === "inbox" && (
            <div className="ph-hint">
              <div className="ph-hint-text">
                <WithMore more="Safari の共有ボタンから「ホーム画面に追加」し、ホーム画面のアイコンから開くと、設定で通知をオンにできます。">
                  <span>通知はホーム画面に追加すると使えます</span>
                </WithMore>
              </div>
              <button
                type="button"
                className="btn quiet icon"
                aria-label="通知の案内を閉じる"
                onClick={() => {
                  localStorage.setItem(HINT_KEY, "1");
                  setHint(false);
                }}
              >
                <Icon name="close" />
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
              {tab === "people" ? (
                <TabPanel id="people" value={peopleKey}>
                  <TopSheet stack={stack.slice(0, root.length)} />
                </TabPanel>
              ) : (
                <TopSheet stack={stack.slice(0, root.length)} />
              )}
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
  const { inbox, ops } = useApp();
  const [all, setAll] = useState(false);
  const visible = useShownOpen(inbox);
  const titles = useProjectTitles();
  const list = (inbox ?? []).filter((r) => all || visible(r) || r.id === focus);
  const opList = (ops ?? []).filter((c) => all || isOpenOp(c) || c.id === focus);
  const has = list.some((r) => r.id === focus) || opList.some((c) => c.id === focus);
  useEffect(() => {
    if (focus && has) document.getElementById(`req-${focus}`)?.scrollIntoView({ block: "start" });
  }, [focus, has]);
  return (
    <>
      <div className="ph-inbox-head">
        <section className="ph-count" aria-label="対応待ちの件数">
          <span className="ph-count-num">{loaded ? open : "–"}</span>
          <span className="ph-count-label">件の対応待ち</span>
        </section>
        {/* biome-ignore lint/a11y/useSemanticElements: 表示を絞るボタンの並び */}
        <div className="seg" role="group" aria-label="表示する依頼">
          <button type="button" className={all ? "" : "active"} aria-pressed={!all} onClick={() => setAll(false)}>
            対応待ち
          </button>
          <button type="button" className={all ? "active" : ""} aria-pressed={all} onClick={() => setAll(true)}>
            すべて
          </button>
        </div>
      </div>
      {error && (
        <p className="ph-error" role="alert">
          {error}
        </p>
      )}
      <CeoNotices />
      {loaded && list.length === 0 && opList.length === 0 && <p className="ph-empty">対応待ちの依頼はありません。</p>}
      <div className="ph-cards">
        {opList.map((c) => (
          <div key={c.id} id={`req-${c.id}`} className={c.id === focus ? "ph-card focus" : "ph-card"}>
            <OpConfirmCard confirm={c} />
          </div>
        ))}
        {list.map((r) => (
          <div key={r.id} id={`req-${r.id}`} className={r.id === focus ? "ph-card focus" : "ph-card"}>
            <RequestCard request={r} projectTitle={titles.get(r.projectId ?? "")} />
          </div>
        ))}
      </div>
    </>
  );
}

/** Message の部屋の一覧：相談役のスレッド（要件 Q134）、部署の部屋、解体した部署 */
function Rooms({ onRoom }: { onRoom(r: Room): void }) {
  const { org, inbox } = useApp();
  const threads = useThreads();
  const [all, setAll] = useState(false);
  const short = shownThreads(threads.data ?? []);
  const onThread = (threadId: string) => onRoom({ advisor: true, threadId });
  const openIn = (id: string) => (inbox ?? []).filter((r) => isOpen(r) && r.departmentId === id).length;
  const departments = (org?.departments ?? []).filter((d) => !d.dissolved);
  const dissolved = (org?.departments ?? []).filter((d) => d.dissolved);
  const row = (key: string, name: string, sub: string, n: number, onClick: () => void, gone = false) => (
    <PhoneRow
      key={key}
      title={name}
      sub={sub}
      end={n > 0 && <span className="ph-row-count">{n}</span>}
      gone={gone}
      onClick={onClick}
    />
  );
  return (
    <>
      <div className="ph-h2-row">
        <h2 className="ph-h2">相談役</h2>
        <button type="button" className="btn sm" onClick={() => void threads.create(onThread)}>
          新しい相談
        </button>
      </div>
      <Notice text={threads.failed ?? threads.error} />
      <ul className="ph-rows">
        {(all ? (threads.data ?? []) : short).map((t) =>
          row(t.id, t.title, when(t.updatedAt), t.openProposals, () => onThread(t.id)),
        )}
        {(threads.data ?? []).length > short.length && (
          <li>
            <button type="button" className="ph-row ph-more" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? "たたむ" : "さらに表示"}
            </button>
          </li>
        )}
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
  const threads = useThreads();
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
        <AdvisorRoom
          threads={threads}
          threadId={room.threadId}
          onThread={(threadId) => onRoom({ advisor: true, threadId })}
          onDeleted={() => onRoom(null)}
        />
      ) : (
        <MsgRoom departmentId={room.departmentId} />
      )}
    </div>
  );
}

/** スマホで開ける設定と確認の画面。PCでだけ変更できる項目はPCで行う */
const SETTINGS_LINKS: [string, string, SheetState][] = [
  ["使用量", "5時間ごとの枠・週の枠の使用率とリセット予定", { kind: "usage" }],
  ["全体進捗", "今動いているプロジェクトの状態", { kind: "overview" }],
  ["資料室", "成果物と参考資料", { kind: "library" }],
  ["業務履歴", "組織と設定の変更の記録", { kind: "history" }],
  ["使い方", "AIDC の動作範囲と、社員にできること", { kind: "guide" }],
];

/** 分類の名前は短い1語なので、中身を添える */
const SETTINGS_SUB: Partial<Record<SettingsTab, string>> = {
  stop: "外部送信、権限モード、サンドボックスの制限を強める",
  run: "同時実行数、制限時間、失敗・中断時の動作",
  company: "会社名、CEOの名前とID",
  look: "計画書の確認、参考料金",
  notify: "通知方法、通知を停止する時間帯",
  app: "常駐、スリープ防止、バージョン、設定の変更履歴",
};

/** この端末の表示サイズ。選ぶとすぐ変わる */
function DisplaySize() {
  const [size, setSize] = useState(phoneSize);
  return (
    <div className="ph-size">
      <span className="lab">表示サイズ</span>
      <RadioList<PhoneSize>
        label="表示サイズ"
        options={[
          { value: "normal", label: "標準" },
          { value: "large", label: "大きめ" },
        ]}
        value={size}
        onChange={(v) => {
          setPhoneSize(v);
          setSize(v);
        }}
      />
    </div>
  );
}

function PhoneSettings({ device }: { device: Device }) {
  const { nav } = useApp();
  return (
    <>
      <ul className="ph-rows">
        {SETTINGS_LINKS.map(([name, sub, st]) => (
          <PhoneRow key={name} title={name} sub={sub} onClick={() => nav.open(st)} />
        ))}
      </ul>
      <section className="ph-section">
        <h2 className="ph-h2">AIDC の設定</h2>
        <ul className="ph-rows">
          {phoneSettings().map(([tab, name]) => (
            <PhoneRow
              key={tab}
              title={name}
              sub={SETTINGS_SUB[tab]}
              onClick={() => nav.open({ kind: "settings", tab })}
            />
          ))}
        </ul>
      </section>
      <section className="ph-section">
        <h2 className="ph-h2">この端末</h2>
        <DisplaySize />
        <ThisDevice device={device} />
      </section>
      <section className="ph-section">
        <h2 className="ph-h2">PCでだけ変更できる項目</h2>
        <WithMore more={PC_ONLY_LIST}>
          <p className="ph-note">{PC_ONLY_NOTE}</p>
        </WithMore>
      </section>
    </>
  );
}

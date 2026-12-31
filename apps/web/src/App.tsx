import type { CeoRequest, Device, OpConfirm, Org, SetupResponse } from "@aidc/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLive } from "./api.ts";
import { AppContext, type AppData } from "./context.tsx";
import { isOpen } from "./labels.ts";
import { MessagePanel, type MessageTarget } from "./MessagePanel.tsx";
import { Office } from "./Office.tsx";
import { isOpenOp } from "./OpConfirmCard.tsx";
import { setSwitchGuard } from "./phone.ts";
import { OfflineBar, type OpenLink, useOpenLinks } from "./RemoteParts.tsx";
import { TopSheet, useSheetStack } from "./Sheets.tsx";
import { useHealth } from "./Status.tsx";
import { UpdateNotice } from "./Update.tsx";
import { UsageButton, useUsage } from "./Usage.tsx";
import { Icon, Notice } from "./ui.tsx";
import { VerifyDialog } from "./Verify.tsx";

/**
 * PCの画面。タブレット（PC以外で幅が744pt以上）でも同じ構成で出す（要件「タブレットからの操作」）。
 * device はタブレットのときの登録した端末。初回の案内とアップデートは出さず、「PCに接続できません」の帯・
 * 本人確認・通知を押したときの開き先を足す
 */
export function App({ device }: { device?: Device } = {}) {
  const remote = device !== undefined;
  const org = useLive<Org>("/api/org", ["org"]);
  const inbox = useLive<CeoRequest[]>("/api/inbox", ["inbox"]);
  const ops = useLive<OpConfirm[]>("/api/op-confirms", ["inbox"]);
  const health = useHealth();
  const usage = useUsage();
  // Message は一度開いたら、しまっても部屋と位置を覚えておく
  const [message, setMessageTarget] = useState<MessageTarget | null>(null);
  const [msgOpen, setMsgOpen] = useState(false);
  const setMessage = useCallback((t: MessageTarget | null) => {
    if (t) setMessageTarget(t);
    setMsgOpen(t !== null);
  }, []);
  // オフィスのレイアウトの変更中は、ツールバーの場所に変更中のバーを出す（Q133）
  const [editing, setEditing] = useState(false);
  const mainRef = useRef<HTMLElement>(null);
  // オフィスの見えている範囲（下のツールバーと右の Message に隠れる部分を除く）
  const visibleArea = useCallback(() => {
    const main = mainRef.current;
    const w = main?.clientWidth ?? window.innerWidth;
    const h = main?.clientHeight ?? window.innerHeight;
    const dock = document.querySelector(".dock:not([hidden])")?.getBoundingClientRect();
    const msg = document.querySelector(".msg")?.getBoundingClientRect();
    return {
      w: msg && msg.left > w / 3 ? Math.max(240, msg.left - 8) : w,
      h: dock ? Math.max(200, dock.top - 8) : h,
    };
  }, []);

  // 重ねて開くシートと、作成画面の入力の守り（Q106）
  const { stack, setStack, nav, setGuard, leave, dialog } = useSheetStack({ message: setMessage });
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
  const openCount = (inbox.data ?? []).filter(isOpen).length + (ops.data ?? []).filter(isOpenOp).length;
  const ceo = org.data?.employees.find((e) => e.id === org.data?.company.ceoId);
  const onBack = stack.length > 1 ? nav.back : undefined;
  const dock = useDock();
  // 初めて起動したときは初回の案内を開く（要件定義書 Q011）
  const setup = useLive<SetupResponse>(remote ? null : "/api/setup", []);
  const setupDone = setup.data?.done;
  useEffect(() => {
    if (setupDone === false) setStack((st) => (st.length ? st : [{ kind: "setup" }]));
  }, [setupDone, setStack]);
  // タブレット：通知を押したときは、依頼なら Message の受信箱のその依頼、部署ならその部屋を開く
  const openLink = useCallback(
    (link: OpenLink) => {
      setStack([]);
      setMessage("inbox" in link ? { inbox: true, requestId: link.inbox } : { departmentId: link.room });
    },
    [setStack, setMessage],
  );
  useOpenLinks(remote ? openLink : undefined);
  // タブレット：幅が狭くなってスマホの構成に切り替える前に、作成の途中の入力を守る
  useEffect(() => {
    if (!remote) return;
    setSwitchGuard(leave);
    return () => setSwitchGuard(null);
  }, [remote, leave]);
  // メニューの「アップデートを確認…」。作成の途中なら、下書きに保存するかを尋ねてから開く
  const showing = useRef(false);
  showing.current = stack.at(-1)?.kind === "update";
  useEffect(
    () =>
      window.aidc?.onCommand?.((c) => {
        if (c === "update" && !showing.current) nav.open({ kind: "update" });
        if (c === "guide") setStack([{ kind: "guide" }]);
      }),
    [nav, setStack],
  );

  return (
    <AppContext.Provider value={data}>
      <div className="app">
        {remote && <OfflineBar />}
        <header className="topbar">
          <div className="brand-chip">
            <h1>{org.data?.company.name ?? "AIDC"}</h1>
            {ceo && (
              <span>
                {ceo.name}（@{ceo.handle}）
              </span>
            )}
          </div>
          {health.state.kind === "error" && <Notice text={health.state.message} onRetry={() => void health.check()} />}
          <Notice text={org.error} />
          {!remote && <UpdateNotice />}
        </header>

        <main className="main" ref={mainRef}>
          <Office visible={visibleArea} editing={editing} onEditing={setEditing} />
        </main>

        {message && (
          <MessagePanel target={message} hidden={!msgOpen} onTarget={setMessage} onClose={() => setMsgOpen(false)} />
        )}

        <nav
          className={dock.moving ? "dock moving" : "dock"}
          aria-label="ツールバー"
          hidden={editing}
          ref={dock.ref}
          style={dock.style}
          onPointerDown={dock.onPointerDown}
        >
          <span
            className="grip"
            title="ドラッグして左右に移動（ダブルクリックで中央に戻す）"
            aria-hidden="true"
            onDoubleClick={dock.reset}
          >
            <Icon name="grip" />
          </span>
          <button type="button" className="btn primary" onClick={() => setStack([{ kind: "form" }])}>
            <Icon name="plus" />
            プロジェクトを作成
          </button>
          <span className="sep" />
          <button
            type="button"
            className={msgOpen ? "tool on" : "tool"}
            aria-pressed={msgOpen}
            title={openCount > 0 ? `CEOの対応待ち ${openCount}件` : undefined}
            onClick={() => (msgOpen ? setMsgOpen(false) : setMessage(message ?? { inbox: true }))}
          >
            <Icon name="message" />
            <span>Message</span>
            {openCount > 0 && <span className="badge">{openCount}</span>}
          </button>
          <button type="button" className="tool" onClick={() => setStack([{ kind: "projects" }])}>
            <Icon name="list" />
            <span>プロジェクト一覧</span>
          </button>
          <button type="button" className="tool" onClick={() => setStack([{ kind: "dept", chart: true }])}>
            <Icon name="building" />
            <span>部署</span>
          </button>
          <button type="button" className="tool" onClick={() => setStack([{ kind: "overview" }])}>
            <Icon name="chart" />
            <span>全体進捗</span>
          </button>
          <button type="button" className="tool" onClick={() => setStack([{ kind: "hr" }])}>
            <Icon name="people" />
            <span>人事</span>
          </button>
          <button type="button" className="tool" onClick={() => setStack([{ kind: "library" }])}>
            <Icon name="library" />
            <span>資料室</span>
          </button>
          <button type="button" className="tool" onClick={() => setStack([{ kind: "settings" }])}>
            <Icon name="settings" />
            <span>設定</span>
          </button>
          <button
            type="button"
            className="tool icon-only"
            aria-label="使い方"
            title="使い方"
            onClick={() => setStack([{ kind: "guide" }])}
          >
            <Icon name="help" />
          </button>
          <span className="sep" />
          <UsageButton usage={usage.data} error={usage.error} />
        </nav>

        <TopSheet stack={stack} onBack={onBack} />
        {dialog}
        {remote && <VerifyDialog />}
      </div>
    </AppContext.Provider>
  );
}

const DOCK_KEY = "aidc.dock.x";

/** 下のツールバー。左右にだけ動かせ、画面の幅に対する位置（中央の割合）を保つ */
function useDock() {
  const ref = useRef<HTMLElement>(null);
  const [frac, setFrac] = useState<number | null>(() => {
    const v = Number(localStorage.getItem(DOCK_KEY));
    return Number.isFinite(v) && v > 0 && v < 1 ? v : null;
  });
  const [moving, setMoving] = useState(false);
  const [, setTick] = useState(0);
  useEffect(() => {
    const onResize = () => setTick((n) => n + 1);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  // ツールバーの高さ（折り返すと2段になる）を、拡大・縮小のボタンと Message の置き場所に使う
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      // 隠している間（レイアウトの変更中）は、代わりに出しているバーの高さを使う
      if (!el.offsetHeight) return;
      document.documentElement.style.setProperty("--dock-h", `${el.offsetHeight}px`);
      setTick((n) => n + 1);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    if (frac === null) localStorage.removeItem(DOCK_KEY);
    else localStorage.setItem(DOCK_KEY, String(frac));
  }, [frac]);
  const vw = window.innerWidth;
  const w = ref.current?.offsetWidth ?? 0;
  const cx = (frac ?? 0.5) * vw;
  const left = w ? Math.min(Math.max(cx - w / 2, 8), Math.max(8, vw - w - 8)) : undefined;
  const style: React.CSSProperties = left === undefined || frac === null ? {} : { left, transform: "none" };
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    const el = ref.current;
    if (!el) return;
    const st = { x: e.clientX, cx: el.getBoundingClientRect().left + el.offsetWidth / 2 };
    setMoving(true);
    const move = (ev: PointerEvent) => {
      const half = el.offsetWidth / 2;
      const x = Math.min(Math.max(st.cx + ev.clientX - st.x, half + 8), window.innerWidth - half - 8);
      setFrac(x / window.innerWidth);
    };
    const up = () => {
      setMoving(false);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  return { ref, style, moving, onPointerDown, reset: () => setFrac(null) };
}

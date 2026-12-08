import type { CeoRequest, Org } from "@aidc/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLive } from "./api.ts";
import { AppContext, type AppData, type LeaveGuard, type Nav, type SheetState } from "./context.tsx";
import { DeptSheet, DissolveSheet } from "./Departments.tsx";
import { LeaveDialog } from "./FormDraft.tsx";
import { HistorySheet } from "./History.tsx";
import { DocumentSheet, LibrarySheet } from "./Library.tsx";
import { isOpen } from "./labels.ts";
import { MessagePanel, type MessageTarget } from "./MessagePanel.tsx";
import { Office } from "./Office.tsx";
import { OverviewSheet } from "./Overview.tsx";
import { HrSheet, PersonForm, PersonSheet } from "./Personnel.tsx";
import { PlanReview } from "./PlanReview.tsx";
import { ProjectDetailSheet, ProjectForm, ProjectList, RequestProjectTo, RequestToDepartment } from "./Projects.tsx";
import { RoleForm, RolesSheet } from "./Roles.tsx";
import { SettingsSheet } from "./Settings.tsx";
import { useHealth } from "./Status.tsx";
import { UsageButton, UsageSheet, useUsage } from "./Usage.tsx";
import { Icon, Notice } from "./ui.tsx";

export function App() {
  const org = useLive<Org>("/api/org", ["org"]);
  const inbox = useLive<CeoRequest[]>("/api/inbox", ["inbox"]);
  const health = useHealth();
  const usage = useUsage();
  const [stack, setStack] = useState<SheetState[]>([]);
  // Message は一度開いたら、しまっても部屋と位置を覚えておく
  const [message, setMessageTarget] = useState<MessageTarget | null>(null);
  const [msgOpen, setMsgOpen] = useState(false);
  const setMessage = useCallback((t: MessageTarget | null) => {
    if (t) setMessageTarget(t);
    setMsgOpen(t !== null);
  }, []);
  const mainRef = useRef<HTMLElement>(null);
  // オフィスの見えている範囲（下のツールバーと右の Message に隠れる部分を除く）
  const visibleArea = useCallback(() => {
    const main = mainRef.current;
    const w = main?.clientWidth ?? window.innerWidth;
    const h = main?.clientHeight ?? window.innerHeight;
    const dock = document.querySelector(".dock")?.getBoundingClientRect();
    const msg = document.querySelector(".msg")?.getBoundingClientRect();
    return {
      w: msg && msg.left > w / 3 ? Math.max(240, msg.left - 8) : w,
      h: dock ? Math.max(200, dock.top - 8) : h,
    };
  }, []);

  // 作成画面の入力を守る（Q106）。入力を変えたまま画面を離れるときは、下書きに保存するかを尋ねる
  const guard = useRef<LeaveGuard | null>(null);
  const [leaving, setLeaving] = useState<{ go: () => void } | null>(null);
  const setGuard = useCallback((g: LeaveGuard | null) => {
    guard.current = g;
  }, []);
  const leave = useCallback((go: () => void) => {
    if (guard.current?.dirty()) setLeaving({ go });
    else go();
  }, []);
  const nav = useMemo<Nav>(
    () => ({
      open: (s) => leave(() => setStack((st) => [...st, s])),
      replace: (s) => leave(() => setStack((st) => [...st.slice(0, -1), s])),
      back: () => leave(() => setStack((st) => st.slice(0, -1))),
      close: () => leave(() => setStack([])),
      message: (t) =>
        leave(() => {
          setStack([]);
          setMessage(t);
        }),
    }),
    [setMessage, leave],
  );
  const data: AppData = {
    org: org.data,
    inbox: inbox.data,
    reloadInbox: () => void inbox.reload(),
    nav,
    setGuard,
    leave,
  };
  const openCount = (inbox.data ?? []).filter(isOpen).length;
  const ceo = org.data?.employees.find((e) => e.id === org.data?.company.ceoId);
  const top = stack.at(-1);
  const onBack = stack.length > 1 ? nav.back : undefined;
  const dock = useDock();

  return (
    <AppContext.Provider value={data}>
      <div className="app">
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
        </header>

        <main className="main" ref={mainRef}>
          <Office visible={visibleArea} />
        </main>

        {message && (
          <MessagePanel target={message} hidden={!msgOpen} onTarget={setMessage} onClose={() => setMsgOpen(false)} />
        )}

        <nav
          className={dock.moving ? "dock moving" : "dock"}
          aria-label="ツールバー"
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
          <span className="sep" />
          <UsageButton usage={usage.data} error={usage.error} />
        </nav>

        {top?.kind === "projects" && <ProjectList key={stack.length} onBack={onBack} />}
        {top?.kind === "project" && <ProjectDetailSheet key={top.id} id={top.id} onBack={onBack} />}
        {top?.kind === "form" && <ProjectForm key={top.id ?? "new"} id={top.id} onBack={onBack} />}
        {top?.kind === "request" && <RequestToDepartment key={top.id} id={top.id} onBack={onBack} />}
        {top?.kind === "request-to" && (
          <RequestProjectTo key={top.departmentId} departmentId={top.departmentId} onBack={onBack} />
        )}
        {top?.kind === "plan" && <PlanReview key={top.requestId} requestId={top.requestId} onBack={onBack} />}
        {top?.kind === "document" && (
          <DocumentSheet key={`${top.id}-${top.version ?? ""}`} id={top.id} version={top.version} onBack={onBack} />
        )}
        {top?.kind === "library" && <LibrarySheet key={top.place ?? "lib"} place={top.place} onBack={onBack} />}
        {top?.kind === "usage" && <UsageSheet onBack={onBack} />}
        {top?.kind === "settings" && <SettingsSheet key={top.tab ?? "ai"} tab={top.tab} onBack={onBack} />}
        {top?.kind === "history" && <HistorySheet onBack={onBack} />}
        {top?.kind === "hr" && <HrSheet onBack={onBack} />}
        {top?.kind === "person" && <PersonSheet key={top.id} id={top.id} onBack={onBack} />}
        {top?.kind === "person-edit" && <PersonForm key={`e-${top.id}`} id={top.id} onBack={onBack} />}
        {top?.kind === "hire" && (
          <PersonForm
            key={`h-${stack.length}`}
            departmentId={top.departmentId}
            from={top.from}
            position={top.position}
            roleId={top.roleId}
            profile={top.profile}
            onBack={onBack}
          />
        )}
        {top?.kind === "overview" && <OverviewSheet onBack={onBack} />}
        {top?.kind === "dept" && <DeptSheet key={top.id ?? "dept"} id={top.id} chart={top.chart} onBack={onBack} />}
        {top?.kind === "dissolve" && <DissolveSheet key={top.id} id={top.id} onBack={onBack} />}
        {top?.kind === "roles" && <RolesSheet key={top.id ?? "roles"} id={top.id} onBack={onBack} />}
        {top?.kind === "role-edit" && <RoleForm key={top.id ?? "new"} id={top.id} onBack={onBack} />}
        {leaving && (
          <LeaveDialog
            onCancel={() => setLeaving(null)}
            onDiscard={() => {
              setLeaving(null);
              guard.current = null;
              leaving.go();
            }}
            onSave={async () => {
              const ok = (await guard.current?.save()) ?? true;
              if (!ok) return false;
              setLeaving(null);
              guard.current = null;
              leaving.go();
              return true;
            }}
          />
        )}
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

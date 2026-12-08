import type { CeoRequest, Org } from "@aidc/shared";
import { useCallback, useMemo, useRef, useState } from "react";
import { useLive } from "./api.ts";
import { AppContext, type AppData, type Nav, type SheetState } from "./context.tsx";
import { DeptSheet, DissolveSheet } from "./Departments.tsx";
import { HistorySheet } from "./History.tsx";
import { DocumentSheet, LibrarySheet } from "./Library.tsx";
import { isOpen } from "./labels.ts";
import { MessagePanel, type MessageTarget } from "./MessagePanel.tsx";
import { Office } from "./Office.tsx";
import { HrSheet, PersonForm, PersonSheet } from "./Personnel.tsx";
import { PlanReview } from "./PlanReview.tsx";
import { ProjectDetailSheet, ProjectForm, ProjectList, RequestToDepartment } from "./Projects.tsx";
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
  const [message, setMessage] = useState<MessageTarget | null>(null);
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

  const nav = useMemo<Nav>(
    () => ({
      open: (s) => setStack((st) => [...st, s]),
      replace: (s) => setStack((st) => [...st.slice(0, -1), s]),
      back: () => setStack((st) => st.slice(0, -1)),
      close: () => setStack([]),
      message: (t) => {
        setStack([]);
        setMessage(t);
      },
    }),
    [],
  );
  const data: AppData = { org: org.data, inbox: inbox.data, reloadInbox: () => void inbox.reload(), nav };
  const openCount = (inbox.data ?? []).filter(isOpen).length;
  const ceo = org.data?.employees.find((e) => e.id === org.data?.company.ceoId);
  const top = stack.at(-1);
  const onBack = stack.length > 1 ? nav.back : undefined;
  const firstDept = org.data?.departments.find((d) => !d.dissolved);
  const msgOn = (t: "room" | "inbox") => message !== null && ("inbox" in message ? t === "inbox" : t === "room");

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

        {message && <MessagePanel target={message} onTarget={setMessage} onClose={() => setMessage(null)} />}

        <nav className="dock" aria-label="操作">
          <button
            type="button"
            className={msgOn("room") ? "tool on" : "tool"}
            aria-pressed={msgOn("room")}
            onClick={() => (msgOn("room") ? setMessage(null) : firstDept && setMessage({ departmentId: firstDept.id }))}
          >
            <Icon name="message" />
            <span>Message</span>
          </button>
          <button
            type="button"
            className={msgOn("inbox") ? "tool on" : "tool"}
            aria-pressed={msgOn("inbox")}
            onClick={() => (msgOn("inbox") ? setMessage(null) : setMessage({ inbox: true }))}
          >
            <Icon name="inbox" />
            <span>受信箱</span>
            {openCount > 0 && <span className="badge">{openCount}</span>}
          </button>
          <span className="sep" />
          <button type="button" className="tool" onClick={() => setStack([{ kind: "projects" }])}>
            <Icon name="folder" />
            <span>プロジェクト</span>
          </button>
          <button type="button" className="tool" onClick={() => setStack([{ kind: "hr" }])}>
            <Icon name="people" />
            <span>人事</span>
          </button>
          <button type="button" className="tool" onClick={() => setStack([{ kind: "library" }])}>
            <Icon name="library" />
            <span>資料室</span>
          </button>
          <button type="button" className="tool" onClick={() => setStack([{ kind: "history" }])}>
            <Icon name="history" />
            <span>業務履歴</span>
          </button>
          <button type="button" className="tool" onClick={() => setStack([{ kind: "settings" }])}>
            <Icon name="settings" />
            <span>設定</span>
          </button>
          <UsageButton usage={usage.data} />
          <span className="sep" />
          <button type="button" className="btn primary" onClick={() => setStack([{ kind: "form" }])}>
            <Icon name="plus" />
            プロジェクトを作成
          </button>
        </nav>

        {top?.kind === "projects" && <ProjectList key={stack.length} onBack={onBack} />}
        {top?.kind === "project" && <ProjectDetailSheet key={top.id} id={top.id} onBack={onBack} />}
        {top?.kind === "form" && <ProjectForm key={top.id ?? "new"} id={top.id} onBack={onBack} />}
        {top?.kind === "request" && <RequestToDepartment key={top.id} id={top.id} onBack={onBack} />}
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
        {top?.kind === "dept" && <DeptSheet key={top.id ?? "dept"} id={top.id} onBack={onBack} />}
        {top?.kind === "dissolve" && <DissolveSheet key={top.id} id={top.id} onBack={onBack} />}
        {top?.kind === "roles" && <RolesSheet key={top.id ?? "roles"} id={top.id} onBack={onBack} />}
        {top?.kind === "role-edit" && <RoleForm key={top.id ?? "new"} id={top.id} onBack={onBack} />}
      </div>
    </AppContext.Provider>
  );
}

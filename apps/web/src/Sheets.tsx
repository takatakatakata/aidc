import { useCallback, useMemo, useRef, useState } from "react";
import type { LeaveGuard, MessageTarget, Nav, SheetState } from "./context.tsx";
import { DeptSheet, DissolveSheet } from "./Departments.tsx";
import { LeaveDialog } from "./FormDraft.tsx";
import { GuideSheet } from "./Guide.tsx";
import { HistorySheet } from "./History.tsx";
import { DocumentSheet, LibrarySheet } from "./Library.tsx";
import { OverviewSheet } from "./Overview.tsx";
import { RulesSheet } from "./PermissionRules.tsx";
import { HrSheet, PersonForm, PersonSheet } from "./Personnel.tsx";
import { PlanReview } from "./PlanReview.tsx";
import { ProjectDetailSheet } from "./ProjectDetail.tsx";
import { ProjectForm, ProjectList, RequestProjectTo, RequestToDepartment } from "./Projects.tsx";
import { forgetView } from "./project-view.ts";
import { RoleForm, RolesSheet } from "./Roles.tsx";
import { SettingsSheet } from "./Settings.tsx";
import { SetupSheet } from "./Setup.tsx";
import { UpdateSheet } from "./Update.tsx";
import { UsageSheet } from "./Usage.tsx";

// 重ねて開くシートの積み重ねと、作成画面の入力の守り（Q106）。PCとスマホの画面で共有する。
// スマホでは、プロジェクト・人事のタブの一番下のシート（root）を閉じずに残す。

export function useSheetStack({
  message,
  root = [],
}: {
  /** Message を開く（シートは閉じる） */
  message(t: MessageTarget): void;
  /** 「閉じる」で戻る先。スマホのタブの一番下のシート */
  root?: SheetState[];
}) {
  const [stack, setStack] = useState<SheetState[]>(root);
  const rootRef = useRef(root);
  rootRef.current = root;
  // 入力を変えたまま画面を離れるときは、下書きに保存するかを尋ねる
  const guard = useRef<LeaveGuard | null>(null);
  const [leaving, setLeaving] = useState<{ go: () => void } | null>(null);
  const setGuard = useCallback((g: LeaveGuard | null) => {
    guard.current = g;
  }, []);
  const leave = useCallback((go: () => void, dirty = Boolean(guard.current?.dirty())) => {
    if (dirty) setLeaving({ go });
    else go();
  }, []);
  const nav = useMemo<Nav>(
    () => ({
      open: (s) =>
        leave(() => {
          // 開き直したプロジェクトは、前に見ていたタブと位置ではなく、状態に合ったタブから見せる
          if (s.kind === "project") forgetView(s.id);
          setStack((st) => [...st, s]);
        }),
      replace: (s) => leave(() => setStack((st) => [...st.slice(0, -1), s])),
      back: () => leave(() => setStack((st) => (st.length > rootRef.current.length ? st.slice(0, -1) : st))),
      close: () => leave(() => setStack(rootRef.current)),
      message: (t) =>
        leave(() => {
          setStack(rootRef.current);
          message(t);
        }),
    }),
    [message, leave],
  );
  const dialog = leaving && (
    <LeaveDialog
      plain={guard.current?.plain}
      onCancel={() => setLeaving(null)}
      onDiscard={() => {
        setLeaving(null);
        // 設定は、分類を移るだけのときも尋ねる。画面は開いたままなので、守りを残す
        if (!guard.current?.plain) guard.current = null;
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
  );
  return { stack, setStack, nav, setGuard, leave, dialog };
}

/** いちばん上のシートを出す。onBack がなければ「戻る」を出さない */
export function TopSheet({ stack, onBack }: { stack: SheetState[]; onBack?: () => void }) {
  const top = stack.at(-1);
  if (!top) return null;
  switch (top.kind) {
    case "projects":
      return <ProjectList key={stack.length} filter={top.filter} onBack={onBack} />;
    case "project":
      return <ProjectDetailSheet key={top.id} id={top.id} onBack={onBack} />;
    case "form":
      return <ProjectForm key={top.id ?? "new"} id={top.id} onBack={onBack} />;
    case "request":
      return <RequestToDepartment key={top.id} id={top.id} onBack={onBack} />;
    case "request-to":
      return <RequestProjectTo key={top.departmentId} departmentId={top.departmentId} onBack={onBack} />;
    case "plan":
      return <PlanReview key={top.requestId} requestId={top.requestId} onBack={onBack} />;
    case "document":
      return <DocumentSheet key={`${top.id}-${top.version ?? ""}`} id={top.id} version={top.version} onBack={onBack} />;
    case "library":
      return <LibrarySheet key={top.place ?? "lib"} place={top.place} onBack={onBack} />;
    case "usage":
      return <UsageSheet onBack={onBack} />;
    case "settings":
      return (
        <SettingsSheet key={`${top.tab ?? "ai"}-${top.tool ?? ""}`} tab={top.tab} tool={top.tool} onBack={onBack} />
      );
    case "setup":
      return <SetupSheet />;
    case "update":
      return <UpdateSheet onBack={onBack} />;
    case "guide":
      return <GuideSheet key="guide" page={top.page} onBack={onBack} />;
    case "history":
      return <HistorySheet onBack={onBack} />;
    case "hr":
      return <HrSheet onBack={onBack} />;
    case "person":
      return <PersonSheet key={top.id} id={top.id} onBack={onBack} />;
    case "person-edit":
      return <PersonForm key={`e-${top.id}`} id={top.id} onBack={onBack} />;
    case "hire":
      return (
        <PersonForm
          key={`h-${stack.length}`}
          departmentId={top.departmentId}
          from={top.from}
          position={top.position}
          roleId={top.roleId}
          profile={top.profile}
          onBack={onBack}
        />
      );
    case "overview":
      return <OverviewSheet onBack={onBack} />;
    case "dept":
      return <DeptSheet key={top.id ?? "dept"} id={top.id} chart={top.chart} caps={top.caps} onBack={onBack} />;
    case "dissolve":
      return <DissolveSheet key={top.id} id={top.id} onBack={onBack} />;
    case "roles":
      return <RolesSheet key={top.id ?? "roles"} id={top.id} onBack={onBack} />;
    case "rules":
      return (
        <RulesSheet key={`${top.scope}-${top.id ?? ""}`} scope={top.scope} id={top.id} mcp={top.mcp} onBack={onBack} />
      );
    case "role-edit":
      return <RoleForm key={top.id ?? "new"} id={top.id} onBack={onBack} />;
  }
}

import { type ReactNode, useEffect } from "react";
import { useApp } from "./context.tsx";
import { currentLayout } from "./phone.ts";
import { TabBar } from "./ui.tsx";

// 人事（社員・部署・役割）の3つの画面に共通する題名とタブ。スマホでは「人事」のタブの上にあるので出さない

type PeopleTab = "hr" | "dept" | "roles";
const TABS: readonly (readonly [PeopleTab, string])[] = [
  ["hr", "社員"],
  ["dept", "部署"],
  ["roles", "役割"],
];

/** 矢印のキーで切り替えたあと、開き直した画面のタブに位置を戻す */
let refocus = false;

function PeopleTabs({ at }: { at: PeopleTab }) {
  const { nav } = useApp();
  useEffect(() => {
    if (!refocus) return;
    refocus = false;
    // 画面を開いたときの位置決め（Sheet）のあとに動かす
    const t = setTimeout(() => document.getElementById(`people-${at}`)?.focus());
    return () => clearTimeout(t);
  }, [at]);
  return (
    <TabBar
      id="people"
      label="人事"
      tabs={TABS}
      value={at}
      onChange={(k) => {
        if (k === at) return;
        refocus = true;
        nav.replace(k === "dept" ? { kind: "dept", chart: true } : { kind: k });
      }}
    />
  );
}

/** 3つの画面に渡す題名とタブ */
export function peopleHead(at: PeopleTab): { title: string; tabs?: ReactNode } {
  if (currentLayout() === "phone") return { title: TABS.find(([k]) => k === at)?.[1] ?? "人事" };
  return { title: "人事", tabs: <PeopleTabs at={at} /> };
}

/** 左に止める一覧（部署、役割）。人数を右に添える。まとまりの間には線だけを引く */
export function SideList({ label, children }: { label: string; children: ReactNode }) {
  return (
    <nav className="side-list" aria-label={label}>
      {children}
    </nav>
  );
}

export function SideItem({
  name,
  count,
  unit = "名",
  on,
  icon,
  onClick,
}: {
  name: string;
  count?: number;
  unit?: string;
  on?: boolean;
  icon?: ReactNode;
  onClick(): void;
}) {
  return (
    <button
      type="button"
      className={on ? "nav-item active" : "nav-item"}
      aria-current={on ? "true" : undefined}
      onClick={onClick}
    >
      {icon}
      <span>{name}</span>
      {count !== undefined && (
        <span className="nav-n">
          {count}
          {unit}
        </span>
      )}
    </button>
  );
}

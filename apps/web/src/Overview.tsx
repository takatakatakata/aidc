import type { CeoRequest, OpConfirm, ProjectSummary } from "@aidc/shared";
import { type ReactNode, useState } from "react";
import { useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { ceoItems, isOpen, projectRank, projectState, REQUEST_KIND, when } from "./labels.ts";
import { isOpenOp } from "./OpConfirmCard.tsx";
import { currentLayout } from "./phone.ts";
import { Sheet, TabBar, TabPanel } from "./ui.tsx";

// 全体進捗：プロジェクトを札にして、状態の列に並べる（要件「CEO業務 › 全体進捗」）。札は仕事が進むと自動で移る。
// 探すとき・前のものを見るときはプロジェクト一覧を使うので、終わったものは1日で外す

type Lane = "draft" | "active" | "ceo" | "done";
const LANES: { key: Lane; label: string; empty: string; list: string }[] = [
  { key: "draft", label: "未依頼", empty: "未依頼はありません", list: "draft" },
  { key: "active", label: "依頼中", empty: "進めているものはありません", list: "active" },
  { key: "ceo", label: "対応待ち", empty: "対応待ちはありません", list: "active" },
  { key: "done", label: "完了・中止", empty: "この1日で終わったものはありません", list: "completed" },
];
/** 終わった札を残す時間 */
const KEEP_MS = 24 * 60 * 60 * 1000;
/** 1つの列に出す札の数。残りは一覧で見る */
const LANE_MAX = 8;

const laneOf = (p: ProjectSummary, ops: OpConfirm[] | undefined): Lane => {
  const rank = projectRank(p, ops);
  return rank === 0 ? "ceo" : rank === 4 ? "draft" : rank === 5 ? "done" : "active";
};

/** 待っている中身（計画書の確認、質問など）と、いつからか */
function waitText(p: ProjectSummary, inbox: CeoRequest[] | undefined, ops: OpConfirm[] | undefined) {
  const items = [
    ...(inbox ?? [])
      .filter((r) => r.projectId === p.id && isOpen(r))
      .map((r) => ({ at: r.createdAt, name: REQUEST_KIND[r.kind] })),
    ...(ops ?? [])
      .filter((o) => o.projectId === p.id && isOpenOp(o))
      .map((o) => ({ at: o.createdAt, name: "権限プロンプト" })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  const first = items[0];
  if (!first) return { what: projectState(p), since: p.updatedAt };
  return { what: `${first.name}${items.length > 1 ? ` ほか${items.length - 1}件` : ""}`, since: first.at };
}

function Steps({ p }: { p: ProjectSummary }) {
  if (!p.stepsTotal) return null;
  const pct = Math.round((p.stepsDone / p.stepsTotal) * 100);
  return (
    <span className="progress">
      <span className="bar" aria-hidden="true">
        <i style={{ width: `${pct}%` }} />
      </span>
      <span className="num">
        {p.stepsDone}/{p.stepsTotal}
      </span>
    </span>
  );
}

export function OverviewSheet({ onBack }: { onBack?: () => void }) {
  const { org, inbox, ops, nav } = useApp();
  const projects = useLive<ProjectSummary[]>("/api/projects", ["projects"]);
  const [picked, setPicked] = useState<Lane>();
  const asks = (inbox ?? []).filter(isOpen).length + (ops ?? []).filter(isOpenOp).length;
  const depts = (org?.departments ?? []).filter((d) => !d.dissolved);
  const idle = depts.filter((d) => !d.activeProjectId);
  const phone = currentLayout() === "phone";
  const lanes = LANES.map((lane) => {
    const items = (projects.data ?? []).filter(
      (p) =>
        laneOf(p, ops) === lane.key &&
        (lane.key !== "done" || Date.now() - Date.parse(p.endedAt ?? p.updatedAt) < KEEP_MS),
    );
    // 対応待ちは待たせている順、依頼中は中断・進行中・次の回待ちの順
    if (lane.key === "ceo")
      items.sort((a, b) => waitText(a, inbox, ops).since.localeCompare(waitText(b, inbox, ops).since));
    if (lane.key === "active") items.sort((a, b) => projectRank(a, ops) - projectRank(b, ops));
    return { ...lane, items };
  });

  const card = (p: ProjectSummary, lane: Lane): ReactNode => {
    const dept = org?.departments.find((d) => d.id === p.departmentId)?.name;
    const wait = lane === "ceo" ? waitText(p, inbox, ops) : undefined;
    return (
      <li key={p.id}>
        <button type="button" className="bd-card" onClick={() => nav.open({ kind: "project", id: p.id })}>
          <b>{p.title}</b>
          {wait && <span className="bd-ask">{wait.what}</span>}
          {lane === "active" && <span>{projectState(p)}</span>}
          {lane === "done" && p.status === "cancelled" && <span>中止</span>}
          {(lane === "active" || lane === "ceo") && <Steps p={p} />}
          <span className="bd-sub">
            {[
              dept,
              p.recurring,
              wait ? `${when(wait.since)}から` : lane === "done" ? when(p.endedAt ?? p.updatedAt) : undefined,
              lane === "active" && ceoItems(p, ops) > 0 && `対応 ${ceoItems(p, ops)}件`,
            ]
              .filter(Boolean)
              .join("・") || `作成 ${when(p.createdAt)}`}
          </span>
        </button>
      </li>
    );
  };
  const body = (lane: (typeof lanes)[number]) => (
    <>
      {projects.data && lane.items.length === 0 && <p className="bd-empty">{lane.empty}</p>}
      <ul className="bd-list">{lane.items.slice(0, LANE_MAX).map((p) => card(p, lane.key))}</ul>
      {(lane.items.length > LANE_MAX || lane.key === "done") && (
        <button type="button" className="link bd-all" onClick={() => nav.open({ kind: "projects", filter: lane.list })}>
          {lane.items.length > LANE_MAX ? `ほか${lane.items.length - LANE_MAX}件を一覧で見る` : "前のものを一覧で見る"}
        </button>
      )}
    </>
  );
  const now = picked ?? (lanes.find((l) => l.key === "ceo")?.items.length ? "ceo" : "active");
  const shown = lanes.find((l) => l.key === now);

  return (
    <Sheet
      title="全体進捗"
      sub={`${when(new Date().toISOString())} 時点。終わったものは1日で外れます`}
      onClose={nav.close}
      onBack={onBack}
      wide
      className="board-sheet"
      tabs={
        phone ? (
          <TabBar<Lane>
            id="lane"
            label="状態"
            tabs={lanes.map((l) => [l.key, `${l.key === "done" ? "完了" : l.label} ${l.items.length}`] as const)}
            value={now}
            onChange={setPicked}
          />
        ) : undefined
      }
      footer={
        <>
          <button type="button" className="btn" onClick={() => nav.open({ kind: "history" })}>
            業務履歴を見る
          </button>
          {asks > 0 && (
            <button type="button" className="btn primary" onClick={() => nav.message({ inbox: true })}>
              受信箱を開く（{asks}件）
            </button>
          )}
        </>
      }
    >
      {phone && shown && (
        <TabPanel id="lane" value={now}>
          {body(shown)}
        </TabPanel>
      )}
      {!phone && (
        <div className="board">
          {lanes.map((l) => (
            <section key={l.key} className={l.key === "ceo" ? "lane ceo" : "lane"} aria-label={l.label}>
              <h3>
                {l.label}
                <span className="num">{l.items.length}</span>
              </h3>
              {body(l)}
            </section>
          ))}
        </div>
      )}
      {idle.length > 0 && (
        <p className="ov-idle">
          <b>待機中の部署</b>
          {idle.map((d) => (
            <span key={d.id} className="nowrap">
              <button type="button" className="link" onClick={() => nav.open({ kind: "dept", id: d.id })}>
                {d.name}
              </button>
              {!d.managerId && "（部長が必要）"}
            </span>
          ))}
        </p>
      )}
    </Sheet>
  );
}

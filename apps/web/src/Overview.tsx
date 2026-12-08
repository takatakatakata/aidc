import type { ProjectSummary } from "@aidc/shared";
import { useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { isOpen, personName, projectState, waitsForCeo, when } from "./labels.ts";
import { Sheet } from "./ui.tsx";

// 全体進捗：部署別・プロジェクト別の進み具合と、CEOの対応を待っている件数（要件「CEO業務 › 全体進捗」）

/** 次に必要なこと（誰の番か） */
function nextOf(p: ProjectSummary | undefined, deptHasManager: boolean): { text: string; ceo: boolean } {
  if (!p) return { text: deptHasManager ? "新しいプロジェクトの依頼" : "部長の配属", ceo: false };
  if (p.cancelling) return { text: "部長の中止時点の実績書", ceo: false };
  if (p.paused) return { text: "CEOの再開", ceo: true };
  if (p.openRequests > 0 || waitsForCeo(p.phase)) return { text: "CEOの対応（受信箱）", ceo: true };
  if (!p.phase || p.phase === "planning") return { text: "部長の計画書", ceo: false };
  return { text: "部長・メンバーの作業", ceo: false };
}

function Steps({ p }: { p: ProjectSummary }) {
  if (!p.stepsTotal) return <span className="muted">—</span>;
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
  const { org, inbox, nav } = useApp();
  const projects = useLive<ProjectSummary[]>("/api/projects", ["projects"]);
  const list = projects.data ?? [];
  const depts = (org?.departments ?? []).filter((d) => !d.dissolved);
  const asks = (inbox ?? []).filter(isOpen).length;
  const running = list.filter((p) => p.status === "requested");
  const others = running.filter((p) => !depts.some((d) => d.activeProjectId === p.id));
  const openProject = (id: string) => nav.open({ kind: "project", id });

  return (
    <Sheet
      title="全体進捗"
      sub={`${when(new Date().toISOString())} 時点`}
      onClose={nav.close}
      onBack={onBack}
      wide
      footer={
        <button type="button" className="btn" onClick={() => nav.open({ kind: "history" })}>
          業務履歴を見る
        </button>
      }
    >
      <div className="ov-head">
        <div className="ov-main">
          <span className="ov-label">CEOの対応を待っている件数</span>
          <span className="ov-num">{asks}</span>
          <span className="ov-unit">件</span>
        </div>
        {asks > 0 && (
          <button type="button" className="btn primary" onClick={() => nav.message({ inbox: true })}>
            受信箱を開く
          </button>
        )}
        <dl className="ov-sub">
          <dt>進行中のプロジェクト</dt>
          <dd>{running.length}件</dd>
          <dt>部署</dt>
          <dd>{depts.length}部署</dd>
        </dl>
      </div>

      <div className="section">
        <h3>部署別</h3>
        <table className="t">
          <thead>
            <tr>
              <th>部署</th>
              <th>部長</th>
              <th>プロジェクト</th>
              <th>進み具合</th>
              <th>状態</th>
              <th>次に必要なこと</th>
            </tr>
          </thead>
          <tbody>
            {depts.map((d) => {
              const p = list.find((x) => x.id === d.activeProjectId);
              const next = nextOf(p, Boolean(d.managerId));
              return (
                <tr key={d.id}>
                  <td className="nowrap">
                    <button type="button" className="link" onClick={() => nav.open({ kind: "dept", id: d.id })}>
                      {d.name}
                    </button>
                  </td>
                  <td className="nowrap">
                    {d.managerId ? personName(org, d.managerId) : <span className="muted">なし</span>}
                  </td>
                  <td>
                    {p ? (
                      <button type="button" className="link" onClick={() => openProject(p.id)}>
                        {p.title}
                      </button>
                    ) : (
                      <span className="muted">なし</span>
                    )}
                    {d.waitingProjectIds.length > 0 && (
                      <span className="muted">（ほかに待機中 {d.waitingProjectIds.length}件）</span>
                    )}
                  </td>
                  <td>{p ? <Steps p={p} /> : <span className="muted">—</span>}</td>
                  <td className="nowrap">{p ? projectState(p) : "待機中"}</td>
                  <td className={next.ceo ? "ov-ceo" : undefined}>{next.text}</td>
                </tr>
              );
            })}
            {depts.length === 0 && (
              <tr>
                <td colSpan={6} className="muted">
                  部署がありません。
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {others.length > 0 && (
        <div className="section">
          <h3>そのほかの進行中のプロジェクト</h3>
          <table className="t">
            <thead>
              <tr>
                <th>プロジェクト</th>
                <th>部署</th>
                <th>進み具合</th>
                <th>状態</th>
              </tr>
            </thead>
            <tbody>
              {others.map((p) => (
                <tr key={p.id}>
                  <td>
                    <button type="button" className="link" onClick={() => openProject(p.id)}>
                      {p.title}
                    </button>
                  </td>
                  <td className="nowrap">{org?.departments.find((d) => d.id === p.departmentId)?.name ?? "—"}</td>
                  <td>
                    <Steps p={p} />
                  </td>
                  <td className="nowrap">{projectState(p)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Sheet>
  );
}

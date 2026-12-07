import type { Employee, ProjectSummary } from "@aidc/shared";
import { useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { capabilityLabel, POSITION, projectState, waitsForCeo } from "./labels.ts";
import { Notice } from "./ui.tsx";

const BUSY = new Set(["作業中", "レビュー待ち"]);
const WAIT = new Set(["承認待ち", "対応待ち"]);

/** 仮のオフィス：部署ごとに社員の状態を並べる。ピクセルアートのオフィスに置き換えるまでの表示 */
export function Office() {
  const { org, nav } = useApp();
  const projects = useLive<ProjectSummary[]>("/api/projects", ["projects"]);
  if (!org) return null;
  const top = org.employees.filter((e) => (e.position === "ceo" || e.position === "advisor") && !e.dismissed);
  const departments = org.departments.filter((d) => !d.dissolved);

  return (
    <div className="office-list">
      <Notice text={projects.error} />
      <section className="dept" aria-label="経営">
        <div className="dept-head">
          <h2>経営</h2>
        </div>
        <People people={top} />
      </section>
      {departments.map((d) => {
        const people = org.employees.filter((e) => e.departmentId === d.id && !e.dismissed);
        people.sort((a, b) => (a.position === "manager" ? -1 : b.position === "manager" ? 1 : 0));
        const project = projects.data?.find((p) => p.id === d.activeProjectId);
        return (
          <section key={d.id} className="dept" aria-label={d.name}>
            <div className="dept-head">
              <h2>{d.name}</h2>
              <span className="muted">{d.domain}</span>
              <button type="button" className="btn sm" onClick={() => nav.message({ departmentId: d.id })}>
                部屋を開く
              </button>
            </div>
            <p className="dept-project">
              {project ? (
                <>
                  <span className="muted">進行中のプロジェクト</span>
                  <button type="button" className="link" onClick={() => nav.open({ kind: "project", id: project.id })}>
                    {project.title}
                  </button>
                  <span className={waitsForCeo(project.phase) ? "state wait" : "state"}>{projectState(project)}</span>
                  {project.stepsTotal > 0 && (
                    <span className="muted num">
                      ステップ {project.stepsDone} / {project.stepsTotal}
                    </span>
                  )}
                </>
              ) : (
                <span className="muted">進行中のプロジェクトはありません</span>
              )}
            </p>
            <p className="dept-scope">
              <span>
                <span className="scope-name">許可範囲</span>
                {d.allowed.length ? d.allowed.map(capabilityLabel).join("、") : "なし"}
              </span>
              <span>
                <span className="scope-name">部長の決裁範囲</span>
                {d.decisionRange.length ? d.decisionRange.map(capabilityLabel).join("、") : "なし"}
              </span>
            </p>
            <People people={people} />
          </section>
        );
      })}
    </div>
  );
}

function People({ people }: { people: Employee[] }) {
  return (
    <table className="t people">
      <thead>
        <tr>
          <th>名前</th>
          <th>役職・役割</th>
          <th>状態</th>
          <th>いまのこと</th>
        </tr>
      </thead>
      <tbody>
        {people.map((e) => (
          <tr key={e.id}>
            <td className="nowrap">
              {e.name} <span className="handle">@{e.handle}</span>
            </td>
            <td className="nowrap">
              {POSITION[e.position]}
              {e.position !== "ceo" && e.position !== "advisor" && <span className="muted">・{e.roleName}</span>}
            </td>
            <td className="nowrap">
              <span
                className={
                  BUSY.has(e.state)
                    ? "state busy"
                    : WAIT.has(e.state)
                      ? "state wait"
                      : e.state === "確認待ち"
                        ? "state check"
                        : "state"
                }
              >
                {e.state}
              </span>
            </td>
            <td className="muted">{e.stateDetail ?? ""}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

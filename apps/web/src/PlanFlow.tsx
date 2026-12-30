import { afterLabel, type Plan, stepColumns, type Task } from "@aidc/shared";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Avatar } from "./Avatar.tsx";
import { useApp } from "./context.tsx";
import { capabilityLabel, personHandle, personName, TASK, when } from "./labels.ts";
import { MessageText } from "./Markdown.tsx";
import { type FlowState, type StepView, stepView } from "./plan-flow-state.ts";
import { Icon } from "./ui.tsx";

// 計画書のステップを、依存関係をつないだフロー図で示す（要件 Q078・Q045、docs/proposals/parallel-development.md 4-8）。
// 列は依存の深さ（packages/shared の stepColumns）。同じ列のステップは同時に進められる。
// 札は HTML、矢印は札の位置から計算した SVG。外部の図のライブラリは使わない。
// PC は左から右、スマホとタブレットの縦向きは上から下に流す。

/** 「いま作業中」の1行に並べる状態 */
const SUMMARY: { label: string; states: FlowState[] }[] = [
  { label: "作業中", states: ["working", "queued"] },
  { label: "依頼待ち", states: ["ready"] },
  { label: "部長が確認中", states: ["reviewing"] },
  { label: "部長の確認待ち", states: ["review"] },
  { label: "CEOの承認待ち", states: ["approval"] },
];

/** 流れの向き。スマホと、タブレットの縦向きは上から下 */
const readVertical = () => {
  const root = document.documentElement.classList;
  return root.contains("phone") || (root.contains("tablet") && window.innerHeight > window.innerWidth);
};
function useVertical() {
  const [vertical, setVertical] = useState(readVertical);
  useEffect(() => {
    const on = () => setVertical(readVertical());
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return vertical;
}

/** 1分ごとに進む時刻（作業中の時間の表示） */
function useMinute() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(t);
  }, []);
  return now;
}

type Edge = { from: number; to: number; done: boolean; d: string };

export function PlanFlow({
  plan,
  tasks,
  stopped,
  departmentId,
  label = "ステップの流れ",
}: {
  plan: Plan;
  /** なければ計画だけ（状態なし）の表示 */
  tasks?: Task[];
  /** 中断中・中止なら、その言葉 */
  stopped?: string;
  /** 部署の部屋を開く入口（選んだステップの詳細に置く） */
  departmentId?: string;
  label?: string;
}) {
  const { org, nav } = useApp();
  const now = useMinute();
  const vertical = useVertical();
  const [selected, setSelected] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState<Edge[]>([]);
  const [size, setSize] = useState({ w: 0, h: 0 });

  const steps = plan.steps;
  const views = steps.map((s) => stepView(s, steps, tasks, { stopped, now }));
  const cols = stepColumns(steps);
  const columns: StepView[][] = [];
  for (const v of views) {
    const c = cols.get(v.step.seq) ?? 0;
    columns[c] = [...(columns[c] ?? []), v];
  }
  const byId = new Map(views.map((v) => [v.step.id, v]));
  const current = selected ? byId.get(selected) : undefined;
  const layoutKey = `${vertical}|${steps.map((s) => `${s.id}:${s.after.join(",")}`).join(";")}|${views.map((v) => v.state).join(",")}`;

  // 札の位置から矢印を描く。大きさが変わったら描き直す
  // biome-ignore lint/correctness/useExhaustiveDependencies: 並びと状態（layoutKey）が変わったときに描き直す
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const draw = () => {
      const base = el.getBoundingClientRect();
      const at = (seq: number) => {
        const card = el.querySelector<HTMLElement>(`[data-seq="${seq}"]`);
        if (!card) return null;
        const r = card.getBoundingClientRect();
        return {
          x: r.left - base.left + el.scrollLeft,
          y: r.top - base.top + el.scrollTop,
          w: r.width,
          h: r.height,
        };
      };
      const next: Edge[] = [];
      // 上から下に流すときは矢印を描かず、段の間に下向きの印を置き、札に「ステップNのあと」を書く
      // （折り返した札の間を矢印が横切って読みにくくなるため）
      for (const s of vertical ? [] : steps) {
        const to = at(s.seq);
        if (!to) continue;
        for (const a of s.after) {
          const from = at(a);
          if (!from) continue;
          const done = steps.find((x) => x.seq === a)?.status === "done";
          const x1 = from.x + from.w;
          const y1 = from.y + from.h / 2;
          const x2 = to.x - 6;
          const y2 = to.y + to.h / 2;
          // 列を飛ばす矢印は、元の札の高さのまま横に進み、行き先の列の手前で曲げる（間の札の裏を通さない）
          const bend = Math.max(x1 + 16, (cols.get(s.seq) ?? 0) - (cols.get(a) ?? 0) > 1 ? to.x - 40 : x1);
          const m = (bend + x2) / 2;
          const d = `M${x1},${y1} L${bend},${y1} C${m},${y1} ${m},${y2} ${x2},${y2}`;
          next.push({ from: a, to: s.seq, done, d });
        }
      }
      setEdges(next);
      setSize({ w: el.scrollWidth, h: el.scrollHeight });
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(el);
    return () => ro.disconnect();
  }, [layoutKey]);

  // 開いたときに、作業中のステップが見える位置まで送る（横に長いとき）
  const opened = useRef(false);
  useEffect(() => {
    const el = box.current;
    if (!el || opened.current || !tasks) return;
    opened.current = true;
    const card = el.querySelector<HTMLElement>(
      '[data-state="working"], [data-state="reviewing"], [data-state="review"], [data-state="ready"]',
    );
    if (card && el.scrollWidth > el.clientWidth) {
      el.scrollLeft = Math.max(0, card.offsetLeft - el.clientWidth / 2 + card.offsetWidth / 2);
    }
  }, [tasks]);

  const choose = (id: string) => {
    setSelected((s) => (s === id ? null : id));
  };
  const jump = (id: string) => {
    setSelected(id);
    box.current?.querySelector<HTMLElement>(`[data-id="${id}"]`)?.focus();
  };

  return (
    <div className="pflow">
      {tasks && (
        <ul className="pflow-sum" aria-label="実行中のステップ">
          {SUMMARY.map((g) => {
            const list = views.filter((v) => g.states.includes(v.state));
            return (
              <li key={g.label}>
                <span className={list.length ? "pflow-sum-k strong" : "pflow-sum-k"}>
                  {g.label} {list.length}件
                </span>
                {list.map((v) => (
                  <button key={v.step.id} type="button" className="link" onClick={() => jump(v.step.id)}>
                    {v.step.seq} {personHandle(org, v.step.assigneeId) || "人員待ち"}
                  </button>
                ))}
              </li>
            );
          })}
        </ul>
      )}
      {/* biome-ignore lint/a11y/useSemanticElements: 札（ボタン）の並び。fieldset は入力の集まりに使う */}
      <div ref={box} className={vertical ? "pflow-box v" : "pflow-box"} role="group" aria-label={label}>
        <svg className="pflow-lines" width={size.w} height={size.h} aria-hidden="true">
          <defs>
            <marker
              id="pflow-a-done"
              viewBox="0 0 8 8"
              refX="2"
              refY="4"
              markerUnits="userSpaceOnUse"
              markerWidth="8"
              markerHeight="8"
              orient="auto"
            >
              <path d="M0,0 L8,4 L0,8 z" className="pflow-head done" />
            </marker>
            <marker
              id="pflow-a"
              markerUnits="userSpaceOnUse"
              viewBox="0 0 8 8"
              refX="2"
              refY="4"
              markerWidth="8"
              markerHeight="8"
              orient="auto"
            >
              <path d="M0,0 L8,4 L0,8 z" className="pflow-head" />
            </marker>
          </defs>
          {edges.map((e) => (
            <path
              key={`${e.from}-${e.to}`}
              d={e.d}
              className={e.done ? "pflow-edge done" : "pflow-edge"}
              markerEnd={`url(#${e.done ? "pflow-a-done" : "pflow-a"})`}
            />
          ))}
        </svg>
        {columns.map((col, i) => [
          vertical && i > 0 && <span key={`down-${col[0]?.step.id ?? i}`} className="pflow-down" aria-hidden="true" />,
          <div key={col[0]?.step.id ?? i} className={vertical && col.length > 1 ? "pflow-col multi" : "pflow-col"}>
            {vertical && col.length > 1 && <div className="pflow-par">同時に進む（{col.length}件）</div>}
            {col.map((v) => (
              <button
                key={v.step.id}
                type="button"
                data-seq={v.step.seq}
                data-id={v.step.id}
                data-state={v.state}
                className={`pflow-card ${v.state}${selected === v.step.id ? " sel" : ""}`}
                aria-pressed={selected === v.step.id}
                aria-label={`ステップ${v.step.seq}「${v.step.title}」、担当 ${personName(org, v.step.assigneeId)}、${v.label}${v.note ? `（${v.note}）` : ""}、${afterLabel(v.step.after)}`}
                onClick={() => choose(v.step.id)}
              >
                <span className="pflow-head-row">
                  <span className="pflow-no">{v.step.seq}</span>
                  <span className="pflow-title">{v.step.title}</span>
                  {v.state === "done" && <Icon name="check" />}
                </span>
                <span className="pflow-who">
                  {v.step.assigneeId ? (
                    <>
                      <Avatar
                        look={org?.employees.find((e) => e.id === v.step.assigneeId)?.appearance ?? null}
                        position="member"
                        size={20}
                      />
                      {personHandle(org, v.step.assigneeId)}
                    </>
                  ) : (
                    "人員待ち"
                  )}
                </span>
                <span className="pflow-st">
                  <span className="pflow-badge">{v.label}</span>
                  {v.note && <span className="pflow-note">{v.note}</span>}
                </span>
                {vertical && v.state !== "waiting" && v.state !== "planned" && v.step.after.length > 0 && (
                  <span className="pflow-after">{afterLabel(v.step.after)}</span>
                )}
                {(v.step.needsApproval || v.step.returnCount > 0) && (
                  <span className="pflow-marks">
                    {v.step.needsApproval && <span className="mark">CEOの承認</span>}
                    {v.step.returnCount > 0 && <span className="mark">差し戻し{v.step.returnCount}回</span>}
                  </span>
                )}
              </button>
            ))}
          </div>,
        ])}
      </div>
      {current && (
        <StepDetail
          view={current}
          tasks={tasks?.filter((t) => t.stepId === current.step.id) ?? []}
          onRoom={departmentId ? () => nav.message({ departmentId }) : undefined}
        />
      )}
    </div>
  );
}

/** 選んだステップの内容・成果物・確認方法・書いてよい場所・作業用ブランチ・止めた書き込み・依頼の履歴 */
function StepDetail({ view, tasks, onRoom }: { view: StepView; tasks: Task[]; onRoom?: () => void }) {
  const { org } = useApp();
  const s = view.step;
  return (
    <section className="pflow-detail" aria-label={`ステップ${s.seq}の詳細`}>
      <h4>
        ステップ{s.seq}「{s.title}」<span className="muted">{view.label}</span>
      </h4>
      <dl className="kv">
        <dt>担当</dt>
        <dd>{s.assigneeId ? `${personName(org, s.assigneeId)}（${personHandle(org, s.assigneeId)}）` : "人員待ち"}</dd>
        <dt>先に完了するステップ</dt>
        <dd>{afterLabel(s.after)}</dd>
        <dt>やること</dt>
        <dd>
          <MessageText text={s.detail} />
        </dd>
        <dt>成果物</dt>
        <dd className="pre">{s.deliverable}</dd>
        <dt>確認方法</dt>
        <dd className="pre">{s.checkMethod}</dd>
        <dt>書いてよい場所</dt>
        <dd>{s.area ? <span className="path">{s.area}</span> : <span className="muted">指定なし</span>}</dd>
        {s.branch && (
          <>
            <dt>作業用ブランチ</dt>
            <dd>
              <span className="path">{s.branch}</span>
              <div className="sub muted">
                {s.workdir && s.status !== "done"
                  ? `ほかのステップと同時に進むため、専用フォルダのコピー（${s.workdir}）で作業しています`
                  : "変更は専用フォルダのこのブランチに残っています。あとのステップで取り込みます"}
              </div>
            </dd>
          </>
        )}
        {s.deniedWrites.length > 0 && (
          <>
            <dt>止めた書き込み</dt>
            <dd>
              <ul className="pflow-denied" aria-label="書いてよい場所の外への書き込みを止めたファイル">
                {s.deniedWrites.map((f) => (
                  <li key={f}>
                    <span className="path">{f}</span>
                  </li>
                ))}
              </ul>
              <div className="sub muted">書いてよい場所の外のため、AIDC が止めました</div>
            </dd>
          </>
        )}
        {view.note && (
          <>
            <dt>現在の状況</dt>
            <dd>{view.note}</dd>
          </>
        )}
      </dl>
      {tasks.length > 0 && (
        <ol className="pflow-hist" aria-label="依頼の履歴">
          {tasks.map((t) => (
            <li key={t.id}>
              <span className="nowrap">
                {t.attempt}回目・{t.blocker ? "手詰まり" : TASK[t.status]}・{when(t.createdAt)}
              </span>
              {t.grants.length > 0 && <div className="sub">権限：{t.grants.map(capabilityLabel).join("、")}</div>}
              {t.report && <div className="sub pre">報告：{t.report}</div>}
              {t.review && <div className="sub pre">確認：{t.review}</div>}
              {t.blocker && <div className="sub pre">手詰まり：{t.blocker}</div>}
            </li>
          ))}
        </ol>
      )}
      {onRoom && (
        <button type="button" className="btn" onClick={onRoom}>
          <Icon name="message" />
          部署の部屋でやり取りを見る
        </button>
      )}
    </section>
  );
}

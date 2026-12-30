import {
  afterLabel,
  type DocumentInfo,
  formatRun,
  type Placement,
  type ProjectDetail,
  type ProjectRun,
  type RunPhase,
  type Schedule,
  type TrashCheck,
} from "@aidc/shared";
import { useEffect, useId, useRef, useState } from "react";
import { ApiError, call, errorText, useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { ExpoSection } from "./ExpoGo.tsx";
import { DocButtons, FileBrowser, restOf } from "./FileBrowser.tsx";
import { IphoneSection } from "./IphoneApp.tsx";
import {
  capabilityLabel,
  deptName,
  isOpen,
  personHandle,
  personName,
  projectState,
  REQUEST_KIND,
  REQUEST_STATUS,
  STEP,
  subagentText,
  TASK,
  when,
} from "./labels.ts";
import { MessageText } from "./Markdown.tsx";
import { doneText, isOpenOp, OpConfirmCard } from "./OpConfirmCard.tsx";
import { ProjectSettings } from "./OpRecords.tsx";
import { PlanFlow } from "./PlanFlow.tsx";
import { CancelConfirm, controllable, PauseButton } from "./ProjectControls.tsx";
import { currentLayout, isPhone } from "./phone.ts";
import { keepView, type ProjectTab, projectView } from "./project-view.ts";
import { RequestCard } from "./RequestCard.tsx";
import { TrySection } from "./TryApp.tsx";
import { Icon, type MenuItem, MoreMenu, Notice, Sheet, TabBar } from "./ui.tsx";

// プロジェクトの詳細（要件 Q078。v0.131）。上から、題名と操作（固定）、全体の段階、CEOの対応、タブの順に置き、
// CEOの対応の操作は一番下に固定する。CEOの対応はタブに入れない（隠れると見落とすため）

function phaseSteps(completionApproval: boolean) {
  const steps: { label: string; phases: RunPhase[] }[] = [
    { label: "計画書の作成", phases: ["planning"] },
    { label: "計画書の確認", phases: ["plan_review"] },
    { label: "実行", phases: ["running", "awaiting_approval"] },
  ];
  if (completionApproval) steps.push({ label: "完了承認", phases: ["completion_review"] });
  steps.push({ label: "完了", phases: ["completed"] });
  return steps;
}

/** 状態に合った、最初に開くタブ。終わったもの・完了承認待ちは成果から見る */
const firstTab = (p: ProjectDetail): ProjectTab =>
  p.run
    ? ["completion_review", "completed", "cancelled"].includes(p.run.phase)
      ? "out"
      : "plan"
    : p.schedule
      ? "rounds"
      : "plan";

export function ProjectDetailSheet({ id, onBack }: { id: string; onBack?: () => void }) {
  const { org, nav } = useApp();
  const res = useLive<ProjectDetail>(`/api/projects/${id}`, ["projects", "inbox", "runs"]);
  const p = res.data;
  const run = p?.run;
  const finished = p?.status === "completed" || p?.status === "cancelled";
  const [asking, setAsking] = useState<"cancel" | "delete">();
  const [error, setError] = useState<string>();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const desk = useDesk(p);

  // 開いている間に段階が進んでも、見ているタブは替えない
  const [tab, setTab] = useState(() => projectView(id).tab);
  const start = useRef<ProjectTab>(undefined);
  if (p && p.status !== "draft") start.current ??= firstTab(p);
  const now = tab ?? start.current ?? "plan";
  const choose = (t: ProjectTab) => {
    setTab(t);
    keepView(id, { tab: t });
  };

  // 資料や計画書を開いて戻ったときに、同じ位置から見せる
  const content = useRef<HTMLDivElement>(null);
  const ready = Boolean(p);
  useEffect(() => {
    const el = content.current;
    if (!el || !ready) return;
    el.scrollTop = projectView(id).scroll ?? 0;
    const keep = () => keepView(id, { scroll: el.scrollTop });
    el.addEventListener("scroll", keep, { passive: true });
    return () => el.removeEventListener("scroll", keep);
  }, [id, ready]);

  const remove = async (trashDocs: boolean) => {
    if (!p) return;
    await call("DELETE", `/api/projects/${p.id}`, { version: p.version, trashDocs });
    if (onBack) onBack();
    else nav.close();
  };

  const room = run ? () => nav.message({ departmentId: run.departmentId }) : undefined;
  const menu: MenuItem[] = [];
  // PC・タブレットでは題名の横にボタンがある
  if (room && currentLayout() === "phone") menu.push({ label: "部署の部屋を開く", onSelect: room });
  if (controllable(p)) menu.push({ label: "プロジェクトを中止", danger: true, onSelect: () => setAsking("cancel") });
  if (finished && !isPhone())
    menu.push({ label: "プロジェクトを削除", danger: true, onSelect: () => setAsking("delete") });

  const actions = p && p.status !== "draft" && (
    <>
      {room && (
        <button type="button" className="btn pd-room" onClick={room}>
          <Icon name="message" />
          部署の部屋
        </button>
      )}
      {controllable(p) && <PauseButton project={p} onDone={() => void res.reload()} onError={setError} />}
      <MoreMenu items={menu} />
    </>
  );

  const banner = (error || (p && asking)) && (
    <>
      <Notice text={error} />
      {p && asking === "cancel" && (
        <CancelConfirm project={p} onDone={() => void res.reload()} onClose={() => setAsking(undefined)} />
      )}
      {p && asking === "delete" && (
        <DeleteConfirm id={p.id} onDelete={remove} onStale={res.reload} onClose={() => setAsking(undefined)} />
      )}
    </>
  );

  return (
    <Sheet
      title={p?.title ?? "プロジェクト"}
      sub={p ? `${projectState(p)}${p.departmentId ? `・${deptName(org, p.departmentId)}` : ""}` : undefined}
      onClose={nav.close}
      onBack={onBack}
      wide
      fixed
      actions={actions}
      banner={banner}
      contentRef={content}
      footer={
        p?.status === "draft" ? (
          <DraftFooter id={p.id} onDelete={remove} onStale={res.reload} />
        ) : desk.item ? (
          // biome-ignore lint/a11y/useSemanticElements: 対応の操作のまとまり。中身は依頼の枠（RequestCard）が出す
          <div className="act-slot" ref={setSlot} role="group" aria-label="CEOの対応の操作" />
        ) : undefined
      }
    >
      <Notice text={res.error} />
      {!p && !res.error && <p className="muted">読み込み中…</p>}
      {p?.status === "draft" && (
        <div className="pd">
          <Body project={p} />
          <section className="pd-sec">
            <h3>設定</h3>
            <ProjectSettings project={p} />
          </section>
        </div>
      )}
      {p && p.status !== "draft" && (
        <div className="pd">
          <Progress project={p} />
          <Desk desk={desk} project={p} slot={slot} />
          <Tabs project={p} tab={now} onTab={choose} asked={desk.item?.request?.kind === "plan_review"} />
        </div>
      )}
    </Sheet>
  );
}

/** 全体の段階と、完了したステップ数 */
function Progress({ project: p }: { project: ProjectDetail }) {
  const { run } = p;
  if (!run) return null;
  const steps = phaseSteps(p.completionApproval);
  const nowIndex = steps.findIndex((s) => s.phases.includes(run.phase));
  return (
    <div className="pd-top">
      {run.phase !== "cancelled" && (
        <ol className="phases" aria-label="進み具合">
          {steps.map((s, i) => {
            const cls = run.phase === "completed" || i < nowIndex ? "done" : i === nowIndex ? "now" : "";
            return (
              <li key={s.label} className={cls} aria-current={i === nowIndex ? "step" : undefined}>
                <span className="dot">{cls === "done" && <Icon name="check" />}</span>
                {s.label}
              </li>
            );
          })}
        </ol>
      )}
      {p.stepsTotal > 0 && (
        <p className="pd-count">
          <strong>
            {p.stepsDone} / {p.stepsTotal}
          </strong>
          ステップ完了
        </p>
      )}
    </div>
  );
}

// ── CEOの対応 ─────────────────────────────

/** このプロジェクトの対応待ち（依頼と権限プロンプト）を古い順に並べ、1件ずつ示す */
function useDesk(p: ProjectDetail | undefined) {
  const { ops } = useApp();
  const id = p?.id ?? "";
  const all = [
    ...(p?.requests ?? []).map((request) => ({
      key: request.id,
      at: request.createdAt,
      open: isOpen(request),
      request,
      op: undefined,
    })),
    ...(ops ?? [])
      .filter((o) => o.projectId === id)
      .map((op) => ({ key: op.id, at: op.createdAt, open: isOpenOp(op), request: undefined, op })),
  ];
  const list = all.filter((x) => x.open).sort((a, b) => a.at.localeCompare(b.at));
  const [picked, setPicked] = useState<string>();
  const want = picked ?? projectView(id).item;
  const at = Math.max(
    0,
    list.findIndex((x) => x.key === want),
  );
  const item = list[at];
  // 出していたものが対応済みになったら、同じ場所に結果を示す（ほかの端末で対応されたときも）
  const shown = useRef<string>(undefined);
  const [done, setDone] = useState<string>();
  const key = item?.key;
  const gone = shown.current !== undefined && !list.some((x) => x.key === shown.current) ? shown.current : undefined;
  useEffect(() => {
    if (gone) setDone(gone);
    shown.current = key;
  }, [gone, key]);
  const last = all.find((x) => x.key === done && !x.open);
  const move = (n: number) => {
    const next = list[at + n];
    if (!next) return;
    setPicked(next.key);
    keepView(id, { item: next.key });
  };
  return { list, at, item, last, move };
}

function Desk({
  desk,
  project: p,
  slot,
}: {
  desk: ReturnType<typeof useDesk>;
  project: ProjectDetail;
  slot: HTMLElement | null;
}) {
  const { list, at, item, last, move } = desk;
  const result = useRef<HTMLParagraphElement>(null);
  const lastKey = last?.key;
  // 押したボタンは消えるので、キーボードの位置を結果に移す
  useEffect(() => {
    if (lastKey && (document.activeElement === document.body || !document.activeElement)) result.current?.focus();
  }, [lastKey]);
  if (!item && !last) return null;
  const r = last?.request;
  return (
    <section className="pd-desk" aria-label="CEOの対応">
      {last && (
        <p className="desk-done" role="status" tabIndex={-1} ref={result}>
          <Icon name="check" />
          {r
            ? `${r.title.startsWith(REQUEST_KIND[r.kind]) ? r.title : `${REQUEST_KIND[r.kind]}「${r.title}」`}：${REQUEST_STATUS[r.status]}${r.decidedAt ? `（${when(r.decidedAt)}）` : ""}`
            : last.op && `権限プロンプト「${last.op.label}」：${doneText(last.op)}`}
        </p>
      )}
      {list.length > 1 && (
        <div className="desk-nav">
          <span>
            対応待ち {list.length}件（{at + 1}件目）
          </span>
          <button type="button" className="btn sm" disabled={at === 0} onClick={() => move(-1)}>
            前へ
          </button>
          <button type="button" className="btn sm" disabled={at === list.length - 1} onClick={() => move(1)}>
            次へ
          </button>
        </div>
      )}
      {item?.request && <RequestCard key={item.key} request={item.request} project={p} slot={slot} />}
      {item?.op && <OpConfirmCard key={item.key} confirm={item.op} slot={slot} />}
    </section>
  );
}

// ── タブ ─────────────────────────────

const TABS: [ProjectTab, string][] = [
  ["plan", "計画"],
  ["out", "成果"],
  ["body", "依頼内容"],
  ["set", "設定"],
];

/** asked：計画書の確認を上に出している（概要は同じ文なので、計画のタブでは省く） */
function Tabs({
  project: p,
  tab,
  onTab,
  asked,
}: {
  project: ProjectDetail;
  tab: ProjectTab;
  onTab(t: ProjectTab): void;
  asked: boolean;
}) {
  const id = useId();
  const tabs: [ProjectTab, string][] = p.schedule ? [...TABS, ["rounds", "定期実行"]] : TABS;
  const now = tabs.some(([k]) => k === tab) ? tab : "plan";
  return (
    <>
      <TabBar id={id} label="プロジェクトの内容" tabs={tabs} value={now} onChange={onTab} />
      <div className="pd-panel" role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${now}`}>
        {now === "plan" && <PlanTab project={p} asked={asked} />}
        {now === "out" && <Results project={p} />}
        {now === "body" && <Body project={p} />}
        {now === "set" && <ProjectSettings project={p} />}
        {now === "rounds" && <Rounds project={p} />}
      </div>
    </>
  );
}

const STEPS_KEY = "aidc.planView";

/** 計画書とステップ、使用量 */
function PlanTab({ project: p, asked }: { project: ProjectDetail; asked: boolean }) {
  const { org, nav } = useApp();
  const [stepsAs, setStepsAs] = useState<"flow" | "list">(localStorage.getItem(STEPS_KEY) === "list" ? "list" : "flow");
  const pick = (v: "flow" | "list") => {
    setStepsAs(v);
    localStorage.setItem(STEPS_KEY, v);
  };
  const { run } = p;
  const plan = run?.plan;
  if (!run) return <p className="muted">まだ始まっていません。</p>;
  const tasks = run.tasks ?? [];
  // 承認された計画書だけ、ステップの状態（作業中・依頼待ちなど）を出す
  const stepTasks = plan?.status === "approved" ? tasks : undefined;
  const stopped =
    run.phase === "cancelled" ? "中止" : p.cancelling ? "中止の手続き中" : p.paused ? "中断中" : undefined;
  // 承認した計画書の、確認したときの画面（承認が必要なステップの印や確認方法を見返す）
  const review = plan && p.requests.find((r) => r.kind === "plan_review" && r.planId === plan.id && !isOpen(r));
  return (
    <>
      {plan ? (
        <section className="pd-sec">
          <h3>
            計画書
            <span className="muted">
              第{plan.revision}版・
              {run.phase === "plan_review" ? "確認待ち" : plan.status === "approved" ? "承認済み" : "作成中"}
            </span>
            {review && (
              <button
                type="button"
                className="link pd-open"
                onClick={() => nav.open({ kind: "plan", requestId: review.id })}
              >
                計画書を開く
              </button>
            )}
          </h3>
          {plan.summary && !asked && <MessageText className="lead" text={plan.summary} />}
          {/* biome-ignore lint/a11y/useSemanticElements: 切り替えボタンの並び（見た目は他の画面の切り替えと同じ） */}
          <div className="seg pflow-toggle" role="group" aria-label="ステップの表示">
            <button
              type="button"
              className={stepsAs === "flow" ? "active" : ""}
              aria-pressed={stepsAs === "flow"}
              onClick={() => pick("flow")}
            >
              フロー
            </button>
            <button
              type="button"
              className={stepsAs === "list" ? "active" : ""}
              aria-pressed={stepsAs === "list"}
              onClick={() => pick("list")}
            >
              一覧
            </button>
          </div>
          {stepsAs === "flow" ? (
            <PlanFlow plan={plan} tasks={stepTasks} stopped={stopped} departmentId={run.departmentId} />
          ) : (
            <table className="t">
              <thead>
                <tr>
                  <th>No.</th>
                  <th>ステップ</th>
                  <th>先に完了するステップ</th>
                  <th>担当</th>
                  <th>状態</th>
                  <th>最新の依頼</th>
                </tr>
              </thead>
              <tbody>
                {plan.steps.map((s) => {
                  const t = tasks.filter((x) => x.stepId === s.id).at(-1);
                  return (
                    <tr key={s.id}>
                      <td className="num">{s.seq}</td>
                      <td>
                        {s.title}
                        {s.needsApproval && <span className="mark">CEOの承認</span>}
                        <div className="sub">成果物：{s.deliverable}</div>
                        {s.area && <div className="sub">書いてよい場所：{s.area}</div>}
                      </td>
                      <td className="nowrap">{afterLabel(s.after)}</td>
                      <td className="nowrap">
                        {s.assigneeId ? personName(org, s.assigneeId) : <span className="state wait">人員待ち</span>}
                        <div className="handle">{personHandle(org, s.assigneeId)}</div>
                      </td>
                      <td className="nowrap">
                        {STEP[s.status]}
                        {s.returnCount > 0 && <div className="sub">差し戻し{s.returnCount}回</div>}
                      </td>
                      <td>
                        {t ? (
                          <>
                            <span className="nowrap">{`${t.blocker ? "手詰まり" : TASK[t.status]}（${t.attempt}回目）`}</span>
                            {t.grants.length > 0 && (
                              <div className="sub">権限：{t.grants.map(capabilityLabel).join("、")}</div>
                            )}
                            {(t.state === "確認待ち" || t.state === "失敗" || t.tries > 0) && t.stateReason && (
                              <div className="sub">
                                {t.state}
                                {t.stateOwner ? `（${t.stateOwner}）` : ""}：
                                {t.reviewingSince ? "部長が成果を確認しています" : t.stateReason}
                              </div>
                            )}
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </section>
      ) : (
        <p className="muted">計画書はまだありません。部長が作成すると、ここに表示します。</p>
      )}
      <Usage run={run} />
    </>
  );
}

/** 分を「X時間Y分」に */
function minutesText(m: number): string {
  const h = Math.floor(m / 60);
  return h ? `${h}時間${m % 60 ? `${m % 60}分` : ""}` : `${m}分`;
}

/** 使用量：判断に使わない数字は控えめに並べる */
function Usage({ run }: { run: ProjectRun }) {
  const u = run.usage;
  return (
    <section className="pd-sec">
      <h3>使用量</h3>
      <dl className="usage-line">
        <div>
          <dt>計画書の差し戻し</dt>
          <dd>{run.planRevisions}回</dd>
        </div>
        <div>
          <dt>AIの実行</dt>
          <dd>
            {u.runs}回{u.subagentTokens ? `（${subagentText(u.subagentTokens)}）` : ""}
          </dd>
        </div>
        <div>
          <dt>使用制限で停止</dt>
          <dd>
            {u.limitStops}回{u.limitStops > 0 && `（合わせて約${minutesText(u.limitMinutes)}）`}
          </dd>
        </div>
        <div>
          <dt>週の枠（{run.endedAt ? "始め → 終わり" : "始め → 今"}）</dt>
          <dd>{u.week ? `${u.week.first}% → ${u.week.last}%` : "—"}</dd>
        </div>
      </dl>
      <p className="muted small">週の枠は、同じ期間のほかの利用も含みます。</p>
    </section>
  );
}

/** 成果：アプリを試す、最初に見るもの（完成版と実績書）、この回の資料 */
function Results({ project: p }: { project: ProjectDetail }) {
  const { run } = p;
  if (!run) return <p className="muted">成果はまだありません。</p>;
  const docs = run.documents;
  // 完成版は、部長が「CEO向け」の印を付けた資料。印がなく少なければ成果物をすべて出す
  const marked = docs.filter((d) => d.forCeo && d.kind !== "record");
  const made = docs.filter((d) => d.kind === "deliverable");
  const main = [...(marked.length ? marked : made.length <= 3 ? made : []), ...docs.filter((d) => d.kind === "record")];
  return (
    <>
      <div className="pd-try">
        <TrySection projectId={p.id} />
        <ExpoSection projectId={p.id} />
        <IphoneSection projectId={p.id} />
      </div>
      {main.length > 0 && docs.length > main.length && (
        <section className="pd-sec">
          <h3>最初に見るもの</h3>
          <DocButtons docs={main} label="最初に見るもの" />
        </section>
      )}
      <section className="pd-sec">
        <h3>資料</h3>
        {docs.length > 0 ? (
          <FileBrowser docs={docs} place={runPlace} rootLabel="この回の資料" />
        ) : (
          <p className="muted">資料はまだありません。</p>
        )}
      </section>
    </>
  );
}

/** 依頼内容：プロジェクトの記載項目 */
function Body({ project: p }: { project: ProjectDetail }) {
  const { nav } = useApp();
  return (
    <dl className="kv">
      <dt>内容</dt>
      <dd className="pre">{p.body}</dd>
      <dt>目標・合格条件</dt>
      <dd className="pre">{p.goal}</dd>
      <dt>完了承認</dt>
      <dd>{p.completionApproval ? "必須" : "不要"}</dd>
      <dt>作業場所</dt>
      <dd>{p.folder ? <span className="path">{p.folder}</span> : "回ごとの作業フォルダ"}</dd>
      <dt>定期実行</dt>
      <dd>
        {p.schedule ? (
          <>
            {p.recurring}
            <div className="sub">
              Cron式 <span className="sc-code">{p.schedule.cron}</span>・{p.schedule.tz}・{scheduleEnd(p.schedule)}
              ・予定を逃したら
              {p.schedule.missed === "skip" ? "スキップ" : "復帰後に1回だけ実行"}
            </div>
          </>
        ) : (
          <span className="muted">なし</span>
        )}
      </dd>
      {p.refDocs.length > 0 && (
        <>
          <dt>参考資料（資料室）</dt>
          <dd>
            {p.refDocs.map((r, i) => (
              <span key={r.id}>
                {i > 0 && "、"}
                <button
                  type="button"
                  className="link"
                  onClick={() => nav.open({ kind: "document", id: r.id, version: r.version })}
                >
                  {r.title}
                </button>
                （{r.place}・第{r.version}版）
              </span>
            ))}
          </dd>
        </>
      )}
      {p.refs && (
        <>
          <dt>参考資料</dt>
          <dd className="pre">{p.refs}</dd>
        </>
      )}
      {p.notes && (
        <>
          <dt>補足</dt>
          <dd className="pre">{p.notes}</dd>
        </>
      )}
    </dl>
  );
}

// ── 削除 ─────────────────────────────

type Remove = (trashDocs: boolean) => Promise<void>;

/** 未依頼のプロジェクトの下の操作 */
function DraftFooter({ id, onDelete, onStale }: { id: string; onDelete: Remove; onStale(): Promise<void> }) {
  const { nav } = useApp();
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string>();
  const remove = async () => {
    try {
      await onDelete(false);
    } catch (e) {
      setError(errorText(e));
      setConfirm(false);
      if (e instanceof ApiError && e.stale) void onStale();
    }
  };
  if (confirm)
    return (
      <>
        <span className="note-left">このプロジェクトを削除します。元に戻せません。</span>
        <button type="button" className="btn" onClick={() => setConfirm(false)}>
          キャンセル
        </button>
        <button type="button" className="btn danger" onClick={() => void remove()}>
          削除する
        </button>
      </>
    );
  return (
    <>
      <Notice text={error} />
      <button type="button" className="btn danger quiet note-left-btn" onClick={() => setConfirm(true)}>
        削除
      </button>
      <button type="button" className="btn" onClick={() => nav.open({ kind: "form", id })}>
        編集
      </button>
      <button type="button" className="btn primary" onClick={() => nav.open({ kind: "request", id })}>
        部署に依頼
      </button>
    </>
  );
}

/** 完了・中止したプロジェクトの削除の確認。資料もゴミ箱に移すかを、ボタンのすぐ上で選ぶ */
function DeleteConfirm({
  id,
  onDelete,
  onStale,
  onClose,
}: {
  id: string;
  onDelete: Remove;
  onStale(): Promise<void>;
  onClose(): void;
}) {
  const docs = useLive<{ count: number } & TrashCheck>(`/api/projects/${id}/documents`, ["library"]);
  const [trashDocs, setTrashDocs] = useState(false);
  const [error, setError] = useState<string>();
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    cancel.current?.focus();
  }, []);
  const remove = async () => {
    setError(undefined);
    try {
      await onDelete(trashDocs);
    } catch (e) {
      setError(errorText(e));
      if (e instanceof ApiError && e.stale) void onStale();
    }
  };
  return (
    <section className="ask-first del-confirm" aria-label="削除の確認">
      <p className="confirm-text">
        プロジェクトを削除します。一覧と詳細から取り除きます。実行記録・承認・実績書の記録は業務履歴に残ります。
      </p>
      {docs.data &&
        (docs.data.count > 0 ? (
          <>
            <label className="inline-check">
              <input
                type="checkbox"
                className="chk"
                checked={trashDocs}
                onChange={(e) => setTrashDocs(e.target.checked)}
              />
              このプロジェクトの資料（{docs.data.count}件）もゴミ箱に移す
            </label>
            <p className="muted small">
              オフのままなら、資料は資料室に残ります。ゴミ箱に移した資料は30日間は元に戻せます。
            </p>
          </>
        ) : (
          <p className="muted">このプロジェクトの資料はありません。</p>
        ))}
      {trashDocs && docs.data && docs.data.blocked.length > 0 && (
        <>
          <p>次の資料は移せないため、資料室に残します。</p>
          <ul className="del-list">
            {docs.data.blocked.map((b) => (
              <li key={b.id}>
                「{b.title}」：{b.reason}
              </li>
            ))}
          </ul>
        </>
      )}
      <Notice text={error ?? docs.error} />
      <div className="btns">
        <button type="button" className="btn" ref={cancel} onClick={onClose}>
          キャンセル
        </button>
        <button type="button" className="btn danger" onClick={() => void remove()}>
          削除する
        </button>
      </div>
    </section>
  );
}

// ── 定期実行 ─────────────────────────────

const scheduleEnd = (s: Schedule) =>
  s.end === "date" ? `${s.until}まで` : s.end === "count" ? `${s.count}回で終了` : "終了なし";

const ROUND_RESULT: Partial<Record<RunPhase, string>> = { completed: "完了", cancelled: "中止" };

/** 定期プロジェクトの次回予定と各回（期間・結果・実績書）、スキップ・待機した予定回 */
function Rounds({ project: p }: { project: ProjectDetail }) {
  const { nav } = useApp();
  const skipped = p.slots.filter((s) => s.outcome === "skipped");
  const tz = p.schedule?.tz ?? "Asia/Tokyo";
  return (
    <section className="pd-sec">
      <h3>
        次回の予定
        <span className="muted">
          {p.nextRunAt
            ? `次回 ${formatRun(Date.parse(p.nextRunAt), tz)}`
            : p.status === "draft"
              ? "依頼すると初回が始まります"
              : "予定はありません"}
        </span>
      </h3>
      {p.waitingRound && (
        <p className="lead">
          {p.waitingRound.slotAt
            ? `${formatRun(Date.parse(p.waitingRound.slotAt), tz)}の回が待機しています。`
            : "初回が待機しています。"}
          {p.run && !["completed", "cancelled"].includes(p.run.phase)
            ? "現在の回が終わると始まります。"
            : "部署で進行中のプロジェクトが終わると始まります。"}
        </p>
      )}
      {p.rounds.length > 0 && (
        <table className="t">
          <thead>
            <tr>
              <th scope="col">回</th>
              <th scope="col">予定</th>
              <th scope="col">期間</th>
              <th scope="col">結果</th>
              <th scope="col">実績書</th>
            </tr>
          </thead>
          <tbody>
            {p.rounds.map((r) => (
              <tr key={r.id}>
                <td className="num nowrap">第{r.seq}回</td>
                <td className="nowrap">{r.slotAt ? formatRun(Date.parse(r.slotAt), tz) : "依頼したとき"}</td>
                <td className="nowrap">
                  {when(r.startedAt)}〜{r.endedAt ? when(r.endedAt) : ""}
                </td>
                <td className="nowrap">
                  {ROUND_RESULT[r.phase] ?? projectState({ status: "requested", phase: r.phase })}
                </td>
                <td>
                  {r.recordId ? (
                    <button
                      type="button"
                      className="link"
                      onClick={() => nav.open({ kind: "document", id: r.recordId ?? "" })}
                    >
                      開く
                    </button>
                  ) : (
                    <span className="muted">—</span>
                  )}
                  {r.documents > 0 && <span className="muted">・資料{r.documents}件</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {p.status === "requested" && <RecurringApprovals project={p} />}
      {skipped.length > 0 && (
        <details className="skips">
          <summary className="skips-sum">スキップした予定回（{skipped.length}件）</summary>
          <ul className="plain">
            {skipped.map((s) => (
              <li key={s.slotAt}>
                {formatRun(Date.parse(s.slotAt), tz)}：{s.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

/** 定期プロジェクトの承認段階と完了承認の変更（安定してきたら承認なしで続けられる） */
function RecurringApprovals({ project: p }: { project: ProjectDetail }) {
  const steps = p.run?.plan?.status === "approved" ? p.run.plan.steps : [];
  const current = p.approvalSteps ?? steps.filter((s) => s.needsApproval).map((s) => s.seq);
  const [open, setOpen] = useState(false);
  const [stages, setStages] = useState<number[]>(current);
  const [completion, setCompletion] = useState(p.completionApproval);
  const [error, setError] = useState<string>();
  const save = async () => {
    setError(undefined);
    try {
      await call("POST", `/api/projects/${p.id}/approvals`, {
        version: p.version,
        completionApproval: completion,
        ...(steps.length ? { approvalSteps: stages } : {}),
      });
      setOpen(false);
    } catch (e) {
      setError(errorText(e));
    }
  };
  if (!open) {
    return (
      <div className="row-end">
        <span className="note-left">
          CEOが承認するステップ：
          {current.length ? current.map((n) => `ステップ${n}`).join("、") : "なし"}・完了承認：
          {p.completionApproval ? "必須" : "不要"}
        </span>
        <button
          type="button"
          className="btn"
          onClick={() => {
            setStages(current);
            setCompletion(p.completionApproval);
            setOpen(true);
          }}
        >
          承認を変更
        </button>
      </div>
    );
  }
  return (
    <fieldset className="approvals">
      <legend>承認の変更</legend>
      {steps.length > 0 ? (
        <div className="stack">
          <span className="muted small">CEOが承認するステップ（次の回から）</span>
          {steps.map((s) => (
            <label key={s.id} className="inline-check">
              <input
                type="checkbox"
                className="chk"
                checked={stages.includes(s.seq)}
                onChange={(e) => setStages(e.target.checked ? [...stages, s.seq] : stages.filter((x) => x !== s.seq))}
              />
              ステップ{s.seq}「{s.title}」
            </label>
          ))}
        </div>
      ) : (
        <p className="muted small">承認段階は、計画書が承認されると変えられます。</p>
      )}
      <label className="switch">
        <input type="checkbox" checked={completion} onChange={(e) => setCompletion(e.target.checked)} />
        完了前にCEO承認を必須にする（現在の回から）
      </label>
      <Notice text={error} />
      <div className="btns">
        <button type="button" className="btn" onClick={() => setOpen(false)}>
          キャンセル
        </button>
        <button type="button" className="btn primary" onClick={() => void save()}>
          保存
        </button>
      </div>
    </fieldset>
  );
}

/** プロジェクトの詳細の資料のフォルダ：作業フォルダの中の場所（要件 Q129） */
const runPlace = (d: DocumentInfo): Placement => ({ base: [], rest: restOf(d) });

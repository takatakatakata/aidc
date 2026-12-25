import {
  type AssetShelf,
  afterLabel,
  checkSchedule,
  type DocumentInfo,
  defaultSchedule,
  formatRun,
  type ProjectDetail,
  type ProjectInput,
  type ProjectSummary,
  type RunPhase,
  type Schedule,
  type SettingsResponse,
  type TrashCheck,
} from "@aidc/shared";
import { useEffect, useState } from "react";
import { AssetPicker, ProjectAssets } from "./Assets.tsx";
import { ApiError, call, errorText, useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { ExpoSection } from "./ExpoGo.tsx";
import { DraftList, DraftSaveButton, savedText, useFormDraft } from "./FormDraft.tsx";
import { IphoneSection } from "./IphoneApp.tsx";
import { type PickedRef, RefPicker } from "./Library.tsx";
import {
  capabilityLabel,
  DOCUMENT_KIND,
  deptName,
  isOpen,
  personHandle,
  personName,
  projectState,
  STEP,
  subagentText,
  TASK,
  waitsForCeo,
  when,
} from "./labels.ts";
import { ProjectPermission } from "./OpRecords.tsx";
import { PlanFlow } from "./PlanFlow.tsx";
import { controllable, ProjectControls } from "./ProjectControls.tsx";
import { isPhone } from "./phone.ts";
import { stepView } from "./plan-flow-state.ts";
import { RequestCard } from "./RequestCard.tsx";
import { ScheduleEditor } from "./Schedule.tsx";
import { TrySection } from "./TryApp.tsx";
import { Icon, Notice, Sheet } from "./ui.tsx";

type Back = { onBack?: () => void };

// ── 一覧 ─────────────────────────────

const FILTERS = [
  { key: "all", label: "すべて", test: () => true },
  { key: "draft", label: "未依頼", test: (p: ProjectSummary) => p.status === "draft" },
  { key: "active", label: "依頼済み", test: (p: ProjectSummary) => p.status === "requested" },
  {
    key: "done",
    label: "完了・中止",
    test: (p: ProjectSummary) => p.status === "completed" || p.status === "cancelled",
  },
] as const;

export function ProjectList({ onBack }: Back) {
  const { org, nav } = useApp();
  const list = useLive<ProjectSummary[]>("/api/projects", ["projects"]);
  const settings = useLive<SettingsResponse>("/api/settings", []);
  const [chosen, setFilter] = useState<(typeof FILTERS)[number]["key"]>();
  // 選ぶまでは、設定 › オフィス表示の既定の絞り込み
  const initial = FILTERS.find((f) => f.key === settings.data?.values["office.listFilter"])?.key ?? "all";
  const filter = chosen ?? initial;
  const rows = (list.data ?? []).filter(FILTERS.find((f) => f.key === filter)?.test ?? (() => true));

  return (
    <Sheet
      title="プロジェクト"
      sub="作成したプロジェクトを部署に依頼します"
      onClose={nav.close}
      onBack={onBack}
      wide
      footer={
        <button type="button" className="btn primary" onClick={() => nav.open({ kind: "form" })}>
          <Icon name="plus" />
          プロジェクトを作成
        </button>
      }
    >
      <div className="seg">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            className={filter === f.key ? "active" : ""}
            aria-pressed={filter === f.key}
            onClick={() => setFilter(f.key)}
          >
            {f.label}
          </button>
        ))}
      </div>
      <Notice text={list.error} />
      {list.data && rows.length === 0 && (
        <p className="empty">
          {list.data.length === 0
            ? "まだプロジェクトがありません。「プロジェクトを作成」から始めます。"
            : "該当するプロジェクトはありません。"}
        </p>
      )}
      {rows.length > 0 && (
        <table className="t">
          <thead>
            <tr>
              <th>プロジェクト名</th>
              <th>状態</th>
              <th>部署</th>
              <th>定期実行</th>
              <th>ステップ</th>
              <th>CEOの対応</th>
              <th>更新</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.id}>
                <td>
                  <button type="button" className="link" onClick={() => nav.open({ kind: "project", id: p.id })}>
                    {p.title}
                  </button>
                </td>
                <td className="nowrap">
                  <span className={waitsForCeo(p.phase) ? "state wait" : "state"}>{projectState(p)}</span>
                </td>
                <td className="nowrap">{deptName(org, p.departmentId)}</td>
                <td>{p.recurring || <span className="muted">なし</span>}</td>
                <td className="num nowrap">{p.stepsTotal ? `${p.stepsDone} / ${p.stepsTotal}` : "—"}</td>
                <td className="num">{p.openRequests ? `${p.openRequests}件` : "—"}</td>
                <td className="nowrap muted">{when(p.updatedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Sheet>
  );
}

// ── 作成・編集 ─────────────────────────────

const EMPTY: ProjectInput = { title: "", body: "", goal: "", completionApproval: true, refs: "", notes: "" };

/** プロジェクトの作成の下書きに残す値 */
interface ProjectDraftData {
  form: ProjectInput;
  refDocs: PickedRef[];
  /** 使う素材（素材棚の id。Q126） */
  assets?: string[];
  recurring: boolean;
  folder: string;
  schedule: Schedule;
}

export function ProjectForm({ id, onBack }: { id?: string } & Back) {
  const { nav } = useApp();
  const [form, setForm] = useState<ProjectInput>(EMPTY);
  const [refDocs, setRefDocs] = useState<PickedRef[]>([]);
  const [assets, setAssets] = useState<string[]>([]);
  const [recurring, setRecurring] = useState(false);
  const [folder, setFolder] = useState("");
  const [schedule, setSchedule] = useState<Schedule>(() => defaultSchedule());
  const [version, setVersion] = useState<number>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!id) return;
    call<ProjectDetail>("GET", `/api/projects/${id}`).then(
      (p) => {
        setForm({
          title: p.title,
          body: p.body,
          goal: p.goal,
          completionApproval: p.completionApproval,
          refs: p.refs,
          notes: p.notes,
        });
        setRefDocs(p.refDocs);
        setAssets(p.assets.map((a) => a.id));
        setRecurring(Boolean(p.schedule));
        setFolder(p.folder);
        if (p.schedule) setSchedule(p.schedule);
        setVersion(p.version);
      },
      (e) => setError(errorText(e)),
    );
  }, [id]);

  // 作成の下書き（Q106）。新しく作るときだけ使う
  const draft = useFormDraft<ProjectDraftData>("project", {
    enabled: !id,
    title: form.title,
    empty: !(
      form.title.trim() ||
      form.body.trim() ||
      form.goal.trim() ||
      form.refs?.trim() ||
      form.notes?.trim() ||
      refDocs.length ||
      assets.length ||
      folder ||
      recurring
    ),
    data: () => ({ form, refDocs, assets, recurring, folder, schedule }),
    load: async (d) => {
      const notes: string[] = [];
      setForm({ ...EMPTY, ...d.form });
      // ゴミ箱に移された・削除された参考資料は外す
      const kept: PickedRef[] = [];
      for (const r of d.refDocs ?? []) {
        const doc = await call<DocumentInfo>("GET", `/api/documents/${r.id}`).catch(() => undefined);
        if (doc && !doc.trashedAt) kept.push(r);
        else notes.push(`参考資料「${r.title}」はゴミ箱に移されたか削除されたため、外しました。`);
      }
      setRefDocs(kept);
      // 棚から外した素材は外す
      const shelf = await call<AssetShelf>("GET", "/api/assets").catch(() => undefined);
      const ids = new Set(shelf?.assets.map((a) => a.id));
      setAssets((d.assets ?? []).filter((x) => ids.has(x)));
      setRecurring(Boolean(d.recurring));
      setFolder(window.aidc?.pickFolder ? (d.folder ?? "") : "");
      setSchedule(d.schedule ?? defaultSchedule());
      return notes;
    },
  });

  const set = (k: keyof ProjectInput) => (e: { target: { value: string } }) =>
    setForm({ ...form, [k]: e.target.value });
  const ready = form.title.trim() && form.body.trim() && form.goal.trim() && !(recurring && checkSchedule(schedule));

  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const body = {
        ...form,
        refDocs: refDocs.map((r) => r.id),
        assets,
        schedule: recurring ? schedule : null,
        // 専用フォルダはPCでだけ選ぶ。選べない画面では送らず、いまの指定のままにする
        ...(window.aidc?.pickFolder ? { folder } : {}),
      };
      const p = id
        ? await call<ProjectDetail>("PATCH", `/api/projects/${id}`, { ...body, version })
        : await call<ProjectDetail>("POST", "/api/projects", { ...body, draftId: draft.id });
      draft.finish();
      nav.replace({ kind: "project", id: p.id });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      title={id ? "プロジェクトを編集" : "プロジェクトを作成"}
      sub="作成したあと、部署に依頼します"
      onClose={nav.close}
      onBack={onBack}
      footer={
        <>
          <span className="note-left" aria-live="polite">
            {savedText(draft) || "入力欄の灰色の文字は例です。"}
          </span>
          {!id && <DraftSaveButton draft={draft} />}
          <button type="button" className="btn primary" disabled={!ready || busy} onClick={() => void save()}>
            {id ? "保存する" : "作成する"}
          </button>
        </>
      }
    >
      {!id && <DraftList draft={draft} />}
      <form
        onChangeCapture={draft.touch}
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) void save();
        }}
      >
        <Field label="プロジェクト名" required id="pf-title">
          <input
            id="pf-title"
            type="text"
            value={form.title}
            onChange={set("title")}
            placeholder="新人向けに「良い議事録の書き方」を1ページにまとめる"
          />
        </Field>
        <Field label="内容" required id="pf-body" help="何をしてほしいか、背景や読み手を書きます">
          <textarea
            id="pf-body"
            value={form.body}
            onChange={set("body")}
            placeholder="今年入った新人が、会議のあとすぐに議事録を書けるようにしたい。要点・決定事項・宿題の書き分けが分かる1ページの手引きにする。"
          />
        </Field>
        <Field label="目標・合格条件" required id="pf-goal" help="部長は、これを満たしたかで完了を判断します">
          <textarea
            id="pf-goal"
            value={form.goal}
            onChange={set("goal")}
            placeholder="A4で1ページに収まる。新人が読んで、見本と同じ形で議事録を書ける。"
          />
        </Field>
        <Field label="完了の承認" id="pf-approval">
          <label className="switch">
            <input
              id="pf-approval"
              type="checkbox"
              checked={form.completionApproval}
              onChange={(e) => setForm({ ...form, completionApproval: e.target.checked })}
            />
            {form.completionApproval ? "CEOが承認して完了にする" : "部長の報告で完了にする"}
          </label>
        </Field>
        <Field
          label="参考資料"
          id="pf-refs"
          optional
          help="資料室の資料を選ぶと、部署はその資料を読めます。他部署の資料は、選んだ時点の版を読み取りだけで参照します。会社の資料室の資料は選ばなくても参照できます"
        >
          <div className="stack">
            <RefPicker
              value={refDocs}
              onChange={(r) => {
                setRefDocs(r);
                draft.touch();
              }}
            />
            <textarea
              id="pf-refs"
              value={form.refs}
              onChange={set("refs")}
              aria-label="資料室にない参考資料"
              placeholder="資料室にないもの（Webのページなど）と、参考にしてほしい点"
            />
          </div>
        </Field>
        <Field
          label="使う素材"
          id="pf-assets"
          optional
          help="資料室の「素材」に入れた素材から、このプロジェクトで社員に使わせるものを選びます。依頼したあとも、プロジェクトの詳細から変えられます"
        >
          <AssetPicker
            id="pf-assets"
            value={assets}
            onChange={(v) => {
              setAssets(v);
              draft.touch();
            }}
          />
        </Field>
        <Field
          label="専用フォルダ"
          id="pf-folder"
          optional
          help="成果物を置く場所を決めたいときや、既存のコードなどを使うとき（コピーを入れておく）に選びます。各回はこのフォルダで作業し、AIDCによる書き込みはこのフォルダの中に限ります。選ばなければ AIDC の回ごとの作業フォルダに置きます。部署に依頼したあとは変えられません"
        >
          <FolderPicker
            value={folder}
            onChange={(f) => {
              setFolder(f);
              draft.touch();
            }}
          />
        </Field>
        <Field
          label="定期実行"
          id="pf-recurring"
          optional
          help="部署に依頼すると初回が始まり、2回目からは予定の時刻に始まります。2回目以降は前回の計画書を流用し、計画書の確認は行いません"
        >
          <div>
            <label className="switch">
              <input
                id="pf-recurring"
                type="checkbox"
                checked={recurring}
                onChange={(e) => setRecurring(e.target.checked)}
              />
              同じ内容で定期的に実行する
            </label>
            {recurring && (
              <ScheduleEditor
                value={schedule}
                onChange={(v) => {
                  setSchedule(v);
                  draft.touch();
                }}
              />
            )}
          </div>
        </Field>
        <Field label="補足" id="pf-notes" optional>
          <textarea
            id="pf-notes"
            value={form.notes}
            onChange={set("notes")}
            placeholder="専門用語は使わず、入社1か月の人が読める言葉で書く"
          />
        </Field>
      </form>
      <Notice text={error} />
    </Sheet>
  );
}

/** 依頼の前に、成果物がどこに置かれるかを示す（依頼したあとは変えられないため） */
function OutputPlace({ project }: { project: Pick<ProjectDetail, "id" | "folder"> }) {
  const { nav } = useApp();
  return (
    <section className="out-place" aria-label="成果物の置き場所">
      <h3>成果物の置き場所</h3>
      <p>
        {project.folder ? <span className="path">{project.folder}</span> : "AIDC の作業フォルダ（回ごとに用意します）"}
      </p>
      <p className="muted">
        {project.folder
          ? "社員が書き込めるのは、このフォルダの中だけです。"
          : "決めた場所に置きたいときは、依頼する前に専用フォルダを選んでください。"}
        依頼したあとは変えられません。
        {!window.aidc?.pickFolder && "専用フォルダはPCで選びます。"}
      </p>
      {window.aidc?.pickFolder && (
        <button type="button" className="btn" onClick={() => nav.open({ kind: "form", id: project.id })}>
          <Icon name="folder" />
          {project.folder ? "編集で変える" : "編集で専用フォルダを選ぶ"}
        </button>
      )}
    </section>
  );
}

/** 専用フォルダの選択（PCだけ） */
function FolderPicker({ value, onChange }: { value: string; onChange(v: string): void }) {
  const pick = window.aidc?.pickFolder;
  return (
    <div className="folder-pick" id="pf-folder">
      {value ? (
        <span className="path">{value}</span>
      ) : (
        <span className="muted">指定しない（回ごとの作業フォルダ）</span>
      )}
      {pick ? (
        <>
          <button type="button" className="btn" onClick={() => void pick().then((f) => f && onChange(f))}>
            <Icon name="folder" />
            フォルダを選ぶ
          </button>
          {value && (
            <button type="button" className="btn quiet" onClick={() => onChange("")}>
              指定をやめる
            </button>
          )}
        </>
      ) : (
        <span className="muted small">専用フォルダはPCで選びます</span>
      )}
    </div>
  );
}

export function Field({
  label,
  id,
  required,
  optional,
  help,
  children,
}: {
  label: string;
  id: string;
  required?: boolean;
  optional?: boolean;
  help?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="field">
      <label htmlFor={id}>
        {label}
        {required && <span className="req">必須</span>}
        {optional && <span className="req">任意</span>}
      </label>
      {children}
      {help && <span className="help">{help}</span>}
    </div>
  );
}

// ── 詳細 ─────────────────────────────

function phaseSteps(completionApproval: boolean) {
  const steps: { label: string; phases: RunPhase[] }[] = [
    { label: "計画書の作成", phases: ["planning"] },
    { label: "計画書の確認", phases: ["plan_review"] },
    { label: "実行", phases: ["running", "awaiting_approval"] },
  ];
  if (completionApproval) steps.push({ label: "完了の承認", phases: ["completion_review"] });
  steps.push({ label: "完了", phases: ["completed"] });
  return steps;
}

export function ProjectDetailSheet({ id, onBack }: { id: string } & Back) {
  const { org, nav } = useApp();
  const res = useLive<ProjectDetail>(`/api/projects/${id}`, ["projects", "inbox", "runs"]);
  const p = res.data;
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<{ text: string; stale: boolean }>();

  const finished = p?.status === "completed" || p?.status === "cancelled";
  const docs = useLive<{ count: number } & TrashCheck>(
    confirmDelete && finished ? `/api/projects/${id}/documents` : null,
    ["library"],
  );
  const [trashDocs, setTrashDocs] = useState(false);
  const [stepsAs, setStepsAs] = useState<"flow" | "list">("flow");
  const remove = async () => {
    if (!p) return;
    try {
      await call("DELETE", `/api/projects/${p.id}`, { version: p.version, trashDocs });
      if (onBack) onBack();
      else nav.close();
    } catch (e) {
      setError({ text: errorText(e), stale: e instanceof ApiError && e.stale });
      setConfirmDelete(false);
      void res.reload();
    }
  };

  const run = p?.run;
  const plan = run?.plan;
  const tasks = run?.tasks ?? [];
  const openRequests = (p?.requests ?? []).filter(isOpen);

  let footer: React.ReactNode;
  if (p?.status === "draft") {
    footer = confirmDelete ? (
      <>
        <span className="note-left">このプロジェクトを削除します。元に戻せません。</span>
        <button type="button" className="btn" onClick={() => setConfirmDelete(false)}>
          やめる
        </button>
        <button type="button" className="btn danger" onClick={() => void remove()}>
          削除する
        </button>
      </>
    ) : (
      <>
        <button type="button" className="btn danger quiet note-left-btn" onClick={() => setConfirmDelete(true)}>
          削除
        </button>
        <button type="button" className="btn" onClick={() => nav.open({ kind: "form", id: p.id })}>
          編集
        </button>
        <button type="button" className="btn primary" onClick={() => nav.open({ kind: "request", id: p.id })}>
          部署に依頼
        </button>
      </>
    );
  } else if (run && finished && confirmDelete) {
    footer = (
      <>
        <span className="note-left">
          一覧と詳細から取り除きます。実行記録・承認・実績書の記録は業務履歴に残ります。
        </span>
        <button type="button" className="btn" onClick={() => setConfirmDelete(false)}>
          やめる
        </button>
        <button type="button" className="btn danger" onClick={() => void remove()}>
          削除する
        </button>
      </>
    );
  } else if (run) {
    footer = (
      <>
        {finished &&
          (isPhone() ? (
            <span className="note-left">完了・中止したプロジェクトの削除はPCで行います</span>
          ) : (
            <button type="button" className="btn danger quiet note-left-btn" onClick={() => setConfirmDelete(true)}>
              削除
            </button>
          ))}
        <button type="button" className="btn" onClick={() => nav.message({ departmentId: run.departmentId })}>
          <Icon name="message" />
          部署の部屋を開く
        </button>
      </>
    );
  }

  const steps = p ? phaseSteps(p.completionApproval) : [];
  const nowIndex = run ? steps.findIndex((s) => s.phases.includes(run.phase)) : -1;
  // 承認された計画書だけ、ステップの状態（作業中・依頼待ちなど）を出す
  const stepTasks = plan?.status === "approved" ? tasks : undefined;
  const stopped =
    run?.phase === "cancelled" ? "中止" : p?.cancelling ? "中止の手続き中" : p?.paused ? "中断中" : undefined;
  const working =
    plan && stepTasks
      ? plan.steps.filter((s) => {
          const st = stepView(s, plan.steps, stepTasks, { stopped, now: 0 }).state;
          return st === "working" || st === "queued";
        }).length
      : 0;

  return (
    <Sheet
      title={p?.title ?? "プロジェクト"}
      sub={p ? `${projectState(p)}${p.departmentId ? `・${deptName(org, p.departmentId)}` : ""}` : undefined}
      onClose={nav.close}
      onBack={onBack}
      footer={footer}
      wide
    >
      <Notice text={res.error} />
      <Notice text={error?.text} />
      {finished && confirmDelete && docs.data && (
        <section className="section del-confirm" aria-label="削除の確認">
          <h3>プロジェクトを削除</h3>
          {docs.data.count > 0 ? (
            <label className="inline-check">
              <input
                type="checkbox"
                className="chk"
                checked={trashDocs}
                onChange={(e) => setTrashDocs(e.target.checked)}
              />
              このプロジェクトの資料（{docs.data.count}件）もゴミ箱に移す
            </label>
          ) : (
            <p className="muted">このプロジェクトの資料はありません。</p>
          )}
          <p className="muted small">
            オフのままなら、資料は資料室に残ります。ゴミ箱に移した資料は30日間は元に戻せます。
          </p>
          {trashDocs && docs.data.blocked.length > 0 && (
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
        </section>
      )}
      {p && (
        <div className="pd">
          {run && run.phase !== "cancelled" && (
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

          {run && (
            <dl className="figures">
              <div>
                <dt>終わったステップ</dt>
                <dd>{p.stepsTotal ? `${p.stepsDone} / ${p.stepsTotal}` : "—"}</dd>
              </div>
              <div>
                <dt>作業中のステップ</dt>
                <dd>{working}件</dd>
              </div>
              <div>
                <dt>CEOの対応待ち</dt>
                <dd>{openRequests.length}件</dd>
              </div>
              <div>
                <dt>計画書の差し戻し</dt>
                <dd>{run.planRevisions}回</dd>
              </div>
              <div>
                <dt>AIの実行</dt>
                <dd>
                  {run.usage.runs}回
                  {run.usage.subagentTokens ? <small>{subagentText(run.usage.subagentTokens)}</small> : null}
                </dd>
              </div>
              <div>
                <dt>利用枠の上限で止まった</dt>
                <dd>
                  {run.usage.limitStops}回
                  {run.usage.limitStops > 0 && <small>合わせて約{minutesText(run.usage.limitMinutes)}</small>}
                </dd>
              </div>
              <div>
                <dt>週の枠（{run.endedAt ? "始め → 終わり" : "始め → 今"}）</dt>
                <dd>
                  {run.usage.week ? `${run.usage.week.first}% → ${run.usage.week.last}%` : "—"}
                  <small>同じ期間のほかの利用も含む</small>
                </dd>
              </div>
            </dl>
          )}

          {controllable(p) && <ProjectControls project={p} onDone={() => void res.reload()} />}

          {openRequests.length > 0 && (
            <section className="pd-sec">
              <h3>CEOの対応が必要です</h3>
              {openRequests.map((r) => (
                <RequestCard key={r.id} request={r} />
              ))}
            </section>
          )}

          {run && <TrySection projectId={p.id} />}
          {run && <ExpoSection projectId={p.id} />}
          {run && <IphoneSection projectId={p.id} />}

          {plan && run && (
            <section className="pd-sec">
              <h3>
                計画書
                <span className="muted">
                  第{plan.revision}版・
                  {run.phase === "plan_review" ? "確認待ち" : plan.status === "approved" ? "承認済み" : "作成中"}
                </span>
              </h3>
              {plan.summary && <p className="pre lead">{plan.summary}</p>}
              {/* biome-ignore lint/a11y/useSemanticElements: 切り替えボタンの並び（見た目は他の画面の切り替えと同じ） */}
              <div className="seg pflow-toggle" role="group" aria-label="ステップの表示">
                <button
                  type="button"
                  className={stepsAs === "flow" ? "active" : ""}
                  aria-pressed={stepsAs === "flow"}
                  onClick={() => setStepsAs("flow")}
                >
                  フロー
                </button>
                <button
                  type="button"
                  className={stepsAs === "list" ? "active" : ""}
                  aria-pressed={stepsAs === "list"}
                  onClick={() => setStepsAs("list")}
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
                      <th>先に終えるステップ</th>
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
                            {s.assigneeId ? (
                              personName(org, s.assigneeId)
                            ) : (
                              <span className="state wait">人員待ち</span>
                            )}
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
                                    {t.reviewingSince ? "部長が成果を確かめています" : t.stateReason}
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
          )}

          {p.schedule && p.status !== "draft" && <Rounds project={p} />}

          {run && run.documents.length > 0 && (
            <section className="pd-sec">
              <h3>資料</h3>
              <DocumentList docs={run.documents} />
            </section>
          )}

          <ProjectPermission project={p} />
          <ProjectAssets project={p} />

          <section className="pd-sec">
            <h3>プロジェクトの内容</h3>
            <dl className="kv">
              <dt>内容</dt>
              <dd className="pre">{p.body}</dd>
              <dt>目標・合格条件</dt>
              <dd className="pre">{p.goal}</dd>
              <dt>完了の承認</dt>
              <dd>{p.completionApproval ? "CEOが承認して完了にする" : "部長の報告で完了にする"}</dd>
              <dt>作業場所</dt>
              <dd>{p.folder ? <span className="path">{p.folder}</span> : "回ごとの作業フォルダ"}</dd>
              <dt>定期実行</dt>
              <dd>
                {p.schedule ? (
                  <>
                    {p.recurring}
                    <div className="sub">
                      Cron式 <span className="sc-code">{p.schedule.cron}</span>・{p.schedule.tz}・
                      {scheduleEnd(p.schedule)}・予定を逃したら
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
              {run && (
                <>
                  <dt>段階</dt>
                  <dd>{projectState(p)}</dd>
                </>
              )}
            </dl>
          </section>
        </div>
      )}
    </Sheet>
  );
}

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
        定期実行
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
            ? "いまの回が終わると始まります。"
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
          {current.length ? current.map((n) => `ステップ${n}`).join("、") : "なし"}・完了の承認：
          {p.completionApproval ? "あり" : "なし"}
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
        {completion ? "CEOが承認して完了にする（いまの回から）" : "部長の報告で完了にする（いまの回から）"}
      </label>
      <Notice text={error} />
      <div className="btns">
        <button type="button" className="btn" onClick={() => setOpen(false)}>
          やめる
        </button>
        <button type="button" className="btn primary" onClick={() => void save()}>
          保存する
        </button>
      </div>
    </fieldset>
  );
}

function DocumentList({ docs }: { docs: DocumentInfo[] }) {
  const { org, nav } = useApp();
  return (
    <ul className="docs">
      {docs.map((d) => (
        <li key={d.id}>
          <button type="button" className="file" onClick={() => nav.open({ kind: "document", id: d.id })}>
            <Icon name="file" />
            {d.title}
          </button>
          <span className="muted">
            {DOCUMENT_KIND[d.kind]}・第{d.version}版・{personName(org, d.authorId)}・{when(d.updatedAt)}
          </span>
        </li>
      ))}
    </ul>
  );
}

// ── 部署に依頼 ─────────────────────────────

/** 部署の側から依頼する：部署を決めて、未依頼のプロジェクトを選ぶ */
export function RequestProjectTo({ departmentId, onBack }: { departmentId: string } & Back) {
  const { org, nav } = useApp();
  const list = useLive<ProjectSummary[]>("/api/projects", ["projects"]);
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const d = org?.departments.find((x) => x.id === departmentId);
  const busyDept = Boolean(d?.activeProjectId) || (d?.waitingProjectIds.length ?? 0) > 0;
  const drafts = (list.data ?? []).filter((p) => p.status === "draft");
  const chosen = drafts.find((p) => p.id === pick);
  const detail = useLive<ProjectDetail>(chosen ? `/api/projects/${chosen.id}` : null, ["projects"]);

  const submit = async () => {
    if (!chosen) return;
    setBusy(true);
    setError(undefined);
    try {
      await call("POST", `/api/projects/${chosen.id}/request`, { departmentId, version: chosen.version });
      nav.replace({ kind: "project", id: chosen.id });
    } catch (e) {
      setError(errorText(e));
      void list.reload();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      title="プロジェクトを依頼"
      sub={d?.name}
      onClose={nav.close}
      onBack={onBack}
      footer={
        <button type="button" className="btn primary" disabled={!chosen || busy} onClick={() => void submit()}>
          依頼する
        </button>
      }
    >
      <p className="lead">
        {d?.name ?? "部署"}の部長
        {d?.managerId ? `（${personName(org, d.managerId)}）` : ""}
        に、未依頼のプロジェクトを依頼します。部長が計画書を作り、CEOの確認を求めます。
        {busyDept &&
          "この部署には進行中のプロジェクトがあるため、依頼できるのは定期プロジェクトだけです（終わってから初回が始まります）。"}
      </p>
      {!d?.managerId ? (
        <p className="muted">この部署には部長がいません。部長を配属してから依頼してください。</p>
      ) : list.data && drafts.length === 0 ? (
        <div className="btns">
          <p className="muted">未依頼のプロジェクトはありません。</p>
          <button type="button" className="btn sm" onClick={() => nav.open({ kind: "form" })}>
            プロジェクトを作成
          </button>
        </div>
      ) : (
        <fieldset className="choices">
          <legend>依頼するプロジェクト</legend>
          {drafts.map((p) => {
            const blocked = busyDept && !p.recurring;
            return (
              <label key={p.id} className={blocked ? "choice off" : "choice"}>
                <input
                  type="radio"
                  name="project"
                  value={p.id}
                  checked={pick === p.id}
                  disabled={blocked}
                  onChange={() => setPick(p.id)}
                />
                <span>
                  <b className="strong">{p.title}</b>
                  <span className="sub">
                    {p.recurring ? `定期（${p.recurring}）` : "1回"}
                    {blocked && "・進行中のプロジェクトが終わるまで依頼できません"}
                  </span>
                </span>
              </label>
            );
          })}
        </fieldset>
      )}
      {chosen && detail.data?.id === chosen.id && <OutputPlace project={detail.data} />}
      <Notice text={list.error ?? error} />
    </Sheet>
  );
}

export function RequestToDepartment({ id, onBack }: { id: string } & Back) {
  const { org, nav } = useApp();
  const res = useLive<ProjectDetail>(`/api/projects/${id}`, ["projects"]);
  const [dept, setDept] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const departments = (org?.departments ?? []).filter((d) => !d.dissolved);
  const recurring = Boolean(res.data?.recurring);

  const submit = async () => {
    if (!res.data) return;
    setBusy(true);
    setError(undefined);
    try {
      await call("POST", `/api/projects/${id}/request`, { departmentId: dept, version: res.data.version });
      nav.replace({ kind: "project", id });
    } catch (e) {
      setError(errorText(e));
      void res.reload();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      title="部署に依頼"
      sub={res.data?.title}
      onClose={nav.close}
      onBack={onBack}
      footer={
        <button type="button" className="btn primary" disabled={!dept || busy} onClick={() => void submit()}>
          依頼する
        </button>
      }
    >
      <p className="lead">
        依頼を受けた部長が計画書を作り、CEOの確認を求めます。1つの部署が進めるプロジェクトは一度に1つです。
        {recurring && `定期プロジェクト（${res.data?.recurring}）は、2回目から予定の時刻に始まります。`}
      </p>
      <fieldset className="choices">
        <legend>依頼先の部署</legend>
        {departments.map((d) => {
          const busyDept = Boolean(d.activeProjectId) || d.waitingProjectIds.length > 0;
          const blocked = (busyDept && !recurring) || !d.managerId;
          return (
            <label key={d.id} className={blocked ? "choice off" : "choice"}>
              <input
                type="radio"
                name="dept"
                value={d.id}
                checked={dept === d.id}
                disabled={blocked}
                onChange={() => setDept(d.id)}
              />
              <span>
                <b className="strong">{d.name}</b>
                <span className="sub">
                  部長：{personName(org, d.managerId)}・メンバー{d.memberIds.length}人
                  {busyDept &&
                    (recurring
                      ? "・進行中のプロジェクトがあるため、終わってから初回が始まります"
                      : "・進行中のプロジェクトがあります（定期プロジェクトだけ依頼できます）")}
                  {!d.managerId && "・部長がいません"}
                </span>
                <span className="sub">{d.domain}</span>
              </span>
            </label>
          );
        })}
      </fieldset>
      {res.data && <OutputPlace project={res.data} />}
      <Notice text={error} />
    </Sheet>
  );
}

/** 分を「X時間Y分」に */
function minutesText(m: number): string {
  const h = Math.floor(m / 60);
  return h ? `${h}時間${m % 60 ? `${m % 60}分` : ""}` : `${m}分`;
}

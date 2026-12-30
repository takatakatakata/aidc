import {
  type AssetShelf,
  checkSchedule,
  type DocumentInfo,
  defaultSchedule,
  type ProjectDetail,
  type ProjectInput,
  type ProjectSummary,
  type Schedule,
  type SettingsResponse,
} from "@aidc/shared";
import { useEffect, useState } from "react";
import { AssetPicker } from "./Assets.tsx";
import { call, errorText, useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { DraftList, DraftSaveButton, savedText, useFormDraft } from "./FormDraft.tsx";
import { type PickedRef, RefPicker } from "./Library.tsx";
import { ceoItems, deptName, personName, projectRank, projectState, waitsForCeo, when } from "./labels.ts";
import { currentLayout } from "./phone.ts";
import { ScheduleEditor } from "./Schedule.tsx";
import { Icon, Notice, PhoneRow, Sheet, WithMore } from "./ui.tsx";

type Back = { onBack?: () => void };

// ── 一覧 ─────────────────────────────

const FILTERS = [
  { key: "active", label: "依頼中", test: (p: ProjectSummary) => p.status === "requested" },
  { key: "draft", label: "未依頼", test: (p: ProjectSummary) => p.status === "draft" },
  { key: "completed", label: "完了", test: (p: ProjectSummary) => p.status === "completed" },
  { key: "cancelled", label: "中止", test: (p: ProjectSummary) => p.status === "cancelled" },
  { key: "all", label: "すべて", test: () => true },
] as const;
type Filter = (typeof FILTERS)[number]["key"];
/** 一度に出す件数。続きは「さらに表示」で足す */
const PAGE = 30;

export function ProjectList({ filter: asked, onBack }: Back & { filter?: string }) {
  const { org, nav, ops } = useApp();
  const list = useLive<ProjectSummary[]>("/api/projects", ["projects"]);
  const settings = useLive<SettingsResponse>("/api/settings", []);
  const [chosen, setFilter] = useState<Filter | undefined>(FILTERS.find((f) => f.key === asked)?.key);
  // 選ぶまでは、設定 › オフィス表示の既定の絞り込み
  const initial = FILTERS.find((f) => f.key === settings.data?.values["office.listFilter"])?.key ?? "active";
  const filter = chosen ?? initial;
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const all = list.data ?? [];
  // CEOの対応待ちを上に集める。同じ並びの中では、届いた順（新しいものが上）のまま
  const words = query.trim().toLowerCase();
  const found = all
    .filter(FILTERS.find((f) => f.key === filter)?.test ?? (() => true))
    .filter((p) => !words || `${p.title} ${deptName(org, p.departmentId)}`.toLowerCase().includes(words))
    .map((p) => ({ p, rank: projectRank(p, ops), asks: ceoItems(p, ops) }))
    .sort((a, b) => a.rank - b.rank);
  const rows = found.slice(0, limit);
  // 終わったものに、CEOの対応はない
  const ended = filter === "completed" || filter === "cancelled";

  return (
    <Sheet
      title="プロジェクト"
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
      <div className="pl-bar">
        {/* biome-ignore lint/a11y/useSemanticElements: 表示を絞るボタンの並び */}
        <div className="seg" role="group" aria-label="状態で絞り込む">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              className={filter === f.key ? "active" : ""}
              aria-pressed={filter === f.key}
              onClick={() => {
                setFilter(f.key);
                setLimit(PAGE);
              }}
            >
              {f.label}
              <span className="seg-n">{all.filter(f.test).length}</span>
            </button>
          ))}
        </div>
        <label className="fb-search">
          <Icon name="search" />
          <input
            type="search"
            aria-label="プロジェクトを探す"
            placeholder="名前・部署で探す"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setLimit(PAGE);
            }}
          />
        </label>
      </div>
      <Notice text={list.error} />
      {list.data && rows.length === 0 && (
        <p className="empty">
          {list.data.length === 0
            ? "まだプロジェクトがありません。「プロジェクトを作成」から始めます。"
            : words || filter === "all"
              ? "該当するプロジェクトはありません。"
              : `${FILTERS.find((f) => f.key === filter)?.label}のプロジェクトはありません。`}
        </p>
      )}
      {rows.length > 0 && currentLayout() === "phone" && (
        <ul className="ph-rows">
          {rows.map(({ p, asks }) => (
            <PhoneRow
              key={p.id}
              title={p.title}
              sub={<ProjectSub p={p} asks={asks} />}
              onClick={() => nav.open({ kind: "project", id: p.id })}
            />
          ))}
        </ul>
      )}
      {rows.length > 0 && currentLayout() !== "phone" && (
        <table className="t">
          <thead>
            <tr>
              <th>プロジェクト名</th>
              <th>状態</th>
              {!ended && <th>CEOの対応</th>}
              <th>部署</th>
              <th>ステップ</th>
              <th>更新</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ p, asks }) => (
              <tr key={p.id}>
                <td>
                  <button type="button" className="link" onClick={() => nav.open({ kind: "project", id: p.id })}>
                    {p.title}
                  </button>
                  {p.recurring && <div className="sub">定期実行：{p.recurring}</div>}
                </td>
                <td className="nowrap">
                  <span className={waitsForCeo(p.phase) ? "state wait" : "state"}>{projectState(p)}</span>
                </td>
                {!ended && <td className={asks ? "num ov-ceo" : "num"}>{asks ? `${asks}件` : "—"}</td>}
                <td className="nowrap">{deptName(org, p.departmentId)}</td>
                <td className="num nowrap">{p.stepsTotal ? `${p.stepsDone} / ${p.stepsTotal}` : "—"}</td>
                <td className="nowrap muted">{when(p.updatedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {found.length > rows.length && (
        <button type="button" className="btn pl-more" onClick={() => setLimit(limit + PAGE)}>
          さらに表示（残り{found.length - rows.length}件）
        </button>
      )}
    </Sheet>
  );
}

/** スマホの一覧の補足：状態、部署、定期実行、ステップ、CEOの対応、更新。値のない項目は出さない */
function ProjectSub({ p, asks }: { p: ProjectSummary; asks: number }) {
  const { org } = useApp();
  const facts = [
    asks > 0 && `CEOの対応 ${asks}件`,
    p.departmentId && deptName(org, p.departmentId),
    p.recurring,
    p.stepsTotal > 0 && `ステップ ${p.stepsDone}/${p.stepsTotal}`,
    `更新 ${when(p.updatedAt)}`,
  ].filter(Boolean);
  return (
    <>
      <span className={waitsForCeo(p.phase) ? "state wait" : "state"}>{projectState(p)}</span>
      <span>{facts.join("・")}</span>
    </>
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
            {savedText(draft)}
          </span>
          {!id && <DraftSaveButton draft={draft} />}
          <button type="button" className="btn primary" disabled={!ready || busy} onClick={() => void save()}>
            {id ? "保存" : "作成"}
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
            placeholder="例：新人向けに「良い議事録の書き方」を1ページにまとめる"
          />
        </Field>
        <Field label="内容" required id="pf-body" help="何をしてほしいか、背景や読み手を書きます">
          <textarea
            id="pf-body"
            value={form.body}
            onChange={set("body")}
            placeholder="例：今年入った新人が、会議のあとすぐに議事録を書けるようにしたい。要点・決定事項・宿題の書き分けが分かる1ページの手引きにする。"
          />
        </Field>
        <Field label="目標・合格条件" required id="pf-goal" help="部長は、これを満たしたかで完了を判断します">
          <textarea
            id="pf-goal"
            value={form.goal}
            onChange={set("goal")}
            placeholder="例：A4で1ページに収まる。新人が読んで、見本と同じ形で議事録を書ける。"
          />
        </Field>
        <Field label="完了承認" id="pf-approval" help="オフにすると、部長の報告で完了します">
          <label className="switch">
            <input
              id="pf-approval"
              type="checkbox"
              checked={form.completionApproval}
              onChange={(e) => setForm({ ...form, completionApproval: e.target.checked })}
            />
            完了前にCEO承認を必須にする
          </label>
        </Field>
        <Field
          label="参考資料"
          id="pf-refs"
          optional
          help="選んだ資料を、部署が読めるようになります。"
          more="他部署の資料は、選んだ時点の版を読み取りだけで参照します。会社の資料室の資料は、選ばなくても参照できます。"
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
          help="このプロジェクトで社員に許可する素材を選びます。"
          more="資料室の「素材」に入れたものから選びます。依頼したあとも、プロジェクトの詳細から変えられます。"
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
          help="部署に依頼したあとは変えられません。"
          more="成果物を置く場所を決めたいときや、既存のコードなどを使うとき（コピーを入れておく）に選びます。各回はこのフォルダで作業し、AIDCによる書き込みはこのフォルダの中に限ります。選ばなければ、AIDC の回ごとの作業フォルダに置きます。"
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
          help="2回目からは、計画書の確認を行わずに始まります。"
          more="部署に依頼すると初回が始まり、2回目からは予定の時刻に始まります。2回目以降は、前回の計画書を流用します。"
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
            placeholder="例：専門用語は使わず、入社1か月の人が読める言葉で書く"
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
              指定を解除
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
  more,
  children,
}: {
  label: string;
  id: string;
  required?: boolean;
  optional?: boolean;
  /** いつも見せる説明。1文、全角40字まで */
  help?: string;
  /** 「i」で開く補足 */
  more?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="field">
      <WithMore more={more}>
        <label htmlFor={id}>
          {label}
          {required && <span className="req">必須</span>}
          {optional && <span className="req">任意</span>}
        </label>
      </WithMore>
      {children}
      {help && <span className="help">{help}</span>}
    </div>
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
          依頼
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
          依頼
        </button>
      }
    >
      <p className="lead">
        部長が計画書を作り、CEOの確認を求めます。1つの部署が一度に進めるのは1つです。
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

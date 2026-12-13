import { BASIC_CAPABILITIES, type Capability, type Department, type Employee, type ProjectSummary } from "@aidc/shared";
import { useState } from "react";
import { ApiError, call, errorText, useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { DraftList, DraftSaveButton, savedText, useFormDraft } from "./FormDraft.tsx";
import { capabilityLabel, POSITION, projectState } from "./labels.ts";
import { AddMembers, AuthorityFields, NameWithAvatar } from "./Personnel.tsx";
import { Field } from "./Projects.tsx";
import { isPhone } from "./phone.ts";
import { Icon, Notice, Sheet } from "./ui.tsx";

// 人事 › 部署の管理：作成・詳細・メンバーの追加と外す・許可範囲と部長の権限・解体（要件「部署の作成」「部署の解体」）

const CAPS: Capability[] = [...BASIC_CAPABILITIES];

export function DeptSheet({ id, chart, onBack }: { id?: string; chart?: boolean; onBack?: () => void }) {
  const { org, nav, leave } = useApp();
  const depts = (org?.departments ?? []).filter((d) => !d.dissolved);
  // ツールバーの「部署」から開いたときは組織図から
  const [sel, setSelNow] = useState<string>(id ?? (chart ? "chart" : (depts[0]?.id ?? "new")));
  // 部署の作成の入力が残っていたら、別の項目を開く前に下書きに保存するかを尋ねる
  const setSel = (v: string) => leave(() => setSelNow(v));
  const current = depts.find((d) => d.id === sel);
  const showChart = sel === "chart";
  const showNew = !showChart && (sel === "new" || !current);
  const count = (d: Department) => org?.employees.filter((e) => e.departmentId === d.id && !e.dismissed).length ?? 0;
  return (
    <Sheet title="部署の管理" sub="部署の作成と管理を行います。" onClose={nav.close} onBack={onBack} wide>
      <div className="split">
        <nav className="list" aria-label="部署">
          <button
            type="button"
            className={showChart ? "nav-item active" : "nav-item"}
            aria-current={showChart}
            onClick={() => setSel("chart")}
          >
            <span>組織図</span>
          </button>
          {depts.map((d) => (
            <button
              key={d.id}
              type="button"
              className={d.id === sel ? "nav-item active" : "nav-item"}
              aria-current={d.id === sel}
              onClick={() => setSel(d.id)}
            >
              <span>{d.name}</span>
              <span className="nav-n">{count(d)}名</span>
            </button>
          ))}
          <button
            type="button"
            className={showNew ? "nav-item active add" : "nav-item add"}
            onClick={() => setSel("new")}
          >
            <Icon name="plus" />
            <span>部署を作成</span>
          </button>
        </nav>
        <div>
          {showChart ? (
            <OrgChart onDept={setSel} />
          ) : current && !showNew ? (
            <DeptDetail key={current.id} d={current} />
          ) : (
            <DeptCreate onCreated={setSelNow} />
          )}
        </div>
      </div>
    </Sheet>
  );
}

/** 組織図：CEO（と相談役）→ 部署 → 部長・メンバー。部署を押すとその部署の詳細を開く */
function OrgChart({ onDept }: { onDept(id: string): void }) {
  const { org, nav } = useApp();
  const live = (org?.employees ?? []).filter((e) => !e.dismissed);
  const depts = (org?.departments ?? []).filter((d) => !d.dissolved);
  const ceo = live.find((e) => e.position === "ceo");
  const advisor = live.find((e) => e.position === "advisor");
  const unassigned = live.filter(
    (e) => (e.position === "manager" || e.position === "member") && !depts.some((d) => d.id === e.departmentId),
  );
  const person = (e: Employee, sub?: string) => (
    <button key={e.id} type="button" className="oc-person" onClick={() => nav.open({ kind: "person", id: e.id })}>
      <NameWithAvatar e={e} />
      {sub && <span className="oc-sub muted">{sub}</span>}
    </button>
  );
  return (
    <section className="section orgchart" aria-label="組織図">
      <div className="oc-top">
        {ceo && person(ceo, "CEO")}
        {advisor && person(advisor, "相談役")}
      </div>
      <div className="oc-depts">
        {depts.map((d) => {
          const boss = live.find((e) => e.id === d.managerId);
          const members = live.filter((e) => e.departmentId === d.id && e.position === "member");
          return (
            <div key={d.id} className="oc-dept">
              <button type="button" className="oc-name" onClick={() => onDept(d.id)}>
                {d.name}
              </button>
              <div className="oc-boss">{boss ? person(boss, "部長") : <span className="muted">部長なし</span>}</div>
              <div className="oc-members">
                {members.map((e) => person(e, e.roleName))}
                {members.length === 0 && <span className="muted">メンバーなし</span>}
              </div>
            </div>
          );
        })}
        {depts.length === 0 && <p className="muted">部署がありません。左の「部署を作成」から作れます。</p>}
      </div>
      {unassigned.length > 0 && (
        <div className="oc-unassigned">
          <h3>未配属（人事の窓口で待っている社員）</h3>
          <div className="oc-members">{unassigned.map((e) => person(e, POSITION[e.position]))}</div>
        </div>
      )}
    </section>
  );
}

/** 部署の作成の下書きに残す値 */
interface DeptDraftData {
  name: string;
  domain: string;
  policy: string;
  boss: string;
}

function DeptCreate({ onCreated }: { onCreated(id: string): void }) {
  const { org, nav } = useApp();
  const [name, setName] = useState("");
  const [domain, setDomain] = useState("");
  const [policy, setPolicy] = useState("");
  const [boss, setBoss] = useState("later");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const freeManagers = (org?.employees ?? []).filter(
    (e) =>
      !e.dismissed &&
      e.position === "manager" &&
      !org?.departments.some((d) => !d.dissolved && d.id === e.departmentId),
  );
  // 作成の下書き（Q106）
  const draft = useFormDraft<DeptDraftData>("department", {
    title: name,
    empty: !(name.trim() || domain.trim() || policy.trim() || boss !== "later"),
    data: () => ({ name, domain, policy, boss }),
    load: (d) => {
      const notes: string[] = [];
      setName(d.name ?? "");
      setDomain(d.domain ?? "");
      setPolicy(d.policy ?? "");
      let b = d.boss ?? "later";
      if (b.startsWith("emp:") && !freeManagers.some((e) => `emp:${e.id}` === b)) {
        const e = org?.employees.find((x) => `emp:${x.id}` === b);
        notes.push(
          `任命する予定だった部長${e ? `「${e.name}」` : ""}は、ほかの部署に配属されたか解雇されたため、部長を「後で設定する」に戻しました。`,
        );
        b = "later";
      }
      setBoss(b);
      return notes;
    },
  });
  const create = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const d = await call<Department>("POST", "/api/departments", {
        name,
        domain,
        policy,
        managerId: boss.startsWith("emp:") ? boss.slice(4) : null,
        draftId: draft.id,
      });
      draft.finish();
      if (boss === "hire") nav.open({ kind: "hire", departmentId: d.id, position: "manager" });
      onCreated(d.id);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="section" onChangeCapture={draft.touch}>
      <h3>部署を作成</h3>
      <DraftList draft={draft} />
      <Notice text={error} />
      <Field label="部署名" id="d-name" required>
        <input id="d-name" type="text" value={name} placeholder="海外SNS部" onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="担当領域" id="d-domain" required>
        <textarea
          id="d-domain"
          value={domain}
          placeholder="英語圏向けSNSの企画と運用"
          onChange={(e) => setDomain(e.target.value)}
        />
      </Field>
      <Field label="方針" id="d-policy" optional help="部長が計画を作るときに参照します。">
        <textarea id="d-policy" value={policy} onChange={(e) => setPolicy(e.target.value)} />
      </Field>
      <Field
        label="部長"
        id="d-boss"
        help="部長は役割「マネジメント」の共通スキルで動きます。部長ごとの違いは権限（決裁範囲）です。"
      >
        <select id="d-boss" value={boss} onChange={(e) => setBoss(e.target.value)}>
          <option value="later">後で設定する</option>
          <option value="hire">新しく雇用する（作成後に雇用の画面を開きます）</option>
          {freeManagers.map((e) => (
            <option key={e.id} value={`emp:${e.id}`}>
              未配属の部長を任命：{e.name}（@{e.handle}）
            </option>
          ))}
        </select>
      </Field>
      <p className="muted small">作成すると、Messageに部署の部屋ができます。</p>
      <div className="row-end">
        <span className="draft-saved" aria-live="polite">
          {savedText(draft)}
        </span>
        <DraftSaveButton draft={draft} />
        <button
          type="button"
          className="btn primary"
          disabled={!name.trim() || !domain.trim() || busy}
          onClick={() => void create()}
        >
          作成する
        </button>
      </div>
    </section>
  );
}

function DeptDetail({ d }: { d: Department }) {
  const { org, nav } = useApp();
  const projects = useLive<ProjectSummary[]>("/api/projects", ["projects"]);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string>();
  const [stale, setStale] = useState(false);
  const members = (org?.employees ?? []).filter((e) => e.departmentId === d.id && !e.dismissed);
  members.sort((a, b) => (a.position === "manager" ? -1 : b.position === "manager" ? 1 : 0));
  const boss = members.find((e) => e.id === d.managerId);
  const project = projects.data?.find((p) => p.id === d.activeProjectId);
  const fail = (e: unknown) => {
    setError(errorText(e));
    setStale(e instanceof ApiError && e.stale);
  };
  const remove = async (e: Employee) => {
    setError(undefined);
    try {
      await call("POST", `/api/departments/${d.id}/members/${e.id}/remove`, { version: e.version });
    } catch (err) {
      fail(err);
    }
  };

  return (
    <>
      <Notice
        text={error}
        onRetry={
          stale
            ? () => {
                setError(undefined);
                setStale(false);
              }
            : undefined
        }
      />
      <section className="section">
        <div className="room-title">
          <h3>{d.name}</h3>
          <div className="room-actions">
            <button type="button" className="btn sm" onClick={() => nav.message({ departmentId: d.id })}>
              Messageの部屋を開く
            </button>
            {!editing && d.managerId && (
              <button
                type="button"
                className="btn sm"
                onClick={() => nav.open({ kind: "request-to", departmentId: d.id })}
              >
                プロジェクトを依頼
              </button>
            )}
            {!editing && (
              <button type="button" className="btn sm" onClick={() => setEditing(true)}>
                編集
              </button>
            )}
          </div>
        </div>
        {editing ? (
          <DeptEdit d={d} onDone={() => setEditing(false)} onError={fail} />
        ) : (
          <dl className="kv">
            <dt>担当領域</dt>
            <dd className="pre">{d.domain || "—"}</dd>
            <dt>方針</dt>
            <dd className="pre">{d.policy || <span className="muted">なし</span>}</dd>
            <dt>許可範囲</dt>
            <dd>{d.allowed.length ? d.allowed.map(capabilityLabel).join("、") : "なし"}</dd>
            <dt>部長</dt>
            <dd>
              {boss ? (
                <>
                  {boss.name} <span className="handle">@{boss.handle}</span>
                </>
              ) : (
                <span className="muted">未設定</span>
              )}
            </dd>
            <dt>進行中のプロジェクト</dt>
            <dd>
              {project ? (
                <>
                  <button type="button" className="link" onClick={() => nav.open({ kind: "project", id: project.id })}>
                    {project.title}
                  </button>
                  <span className="muted">（{projectState(project)}）</span>
                </>
              ) : (
                <span className="muted">なし</span>
              )}
            </dd>
            {d.waitingProjectIds.length > 0 && (
              <>
                <dt>待機中のプロジェクト</dt>
                <dd>
                  {d.waitingProjectIds.map((pid, i) => {
                    const w = projects.data?.find((x) => x.id === pid);
                    return (
                      <span key={pid}>
                        {i > 0 && "、"}
                        <button type="button" className="link" onClick={() => nav.open({ kind: "project", id: pid })}>
                          {w?.title ?? "プロジェクト"}
                        </button>
                      </span>
                    );
                  })}
                  <span className="muted">（進行中のプロジェクトが終わると、依頼した順に始まります）</span>
                </dd>
              </>
            )}
          </dl>
        )}
      </section>

      <section className="section">
        <h3>部長と権限</h3>
        {boss ? (
          <BossAuthority boss={boss} d={d} onError={fail} />
        ) : (
          <>
            <p>部長がいません。次のどれかで用意します。</p>
            <div className="row-start">
              <button
                type="button"
                className="btn"
                disabled={Boolean(d.addBlock)}
                onClick={() => nav.open({ kind: "hire", departmentId: d.id, position: "manager" })}
              >
                部長を雇用する
              </button>
              <AddMembers dept={d} label="未配属の部長を任命" />
            </div>
            <p className="muted small">
              雇用の画面では、何をしてよいかを文章で書くか、権限の項目を直接選びます。同じ権限の部長が要るときは、既存の部長の詳細から「同じ設定で雇用」します。
            </p>
          </>
        )}
      </section>

      <section className="section">
        <div className="mhead">
          <h3>メンバー（{members.length}名）</h3>
          <AddMembers dept={d} />
        </div>
        <table className="t mid">
          <thead>
            <tr>
              <th>名前</th>
              <th>ID</th>
              <th>役職</th>
              <th>役割</th>
              <th>状態</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {members.map((e) => (
              <tr key={e.id}>
                <td className="nowrap">
                  <button type="button" className="link plain" onClick={() => nav.open({ kind: "person", id: e.id })}>
                    <NameWithAvatar e={e} />
                  </button>
                </td>
                <td className="handle">@{e.handle}</td>
                <td className="nowrap">{POSITION[e.position]}</td>
                <td className="nowrap">{e.roleName}</td>
                <td className="nowrap">{e.state}</td>
                <td className="end">
                  <button
                    type="button"
                    className="btn sm danger"
                    disabled={Boolean(d.removeBlock)}
                    title={d.removeBlock}
                    onClick={() => void remove(e)}
                  >
                    外す
                  </button>
                </td>
              </tr>
            ))}
            {members.length === 0 && (
              <tr>
                <td colSpan={6} className="muted">
                  メンバーはいません。
                </td>
              </tr>
            )}
          </tbody>
        </table>
        {d.staffingOpen && boss && (
          <div className="ask open">
            部長 {boss.name} @{boss.handle} から人員の追加を求められています。受信箱の依頼から雇用を始められます。
          </div>
        )}
        <p className="muted small">
          {d.activeProjectId
            ? "プロジェクトの進行中は、メンバーを外せません。追加と新規雇用は、部長が人員の追加を求めているときだけできます。"
            : "外した社員は未配属になり、人事の窓口で配属を待ちます。"}
        </p>
      </section>

      <section className="section dd-zone">
        <div>
          <b>部署を解体</b>
          <p className="muted">
            {d.dissolveBlock ??
              "メンバーは全員未配属に戻ります。資料室の資料は会社の資料室に「旧" +
                d.name +
                "」としてまとめて移します。"}
          </p>
        </div>
        {isPhone() ? (
          <span className="muted">部署の解体はPCで行います</span>
        ) : (
          <button
            type="button"
            className="btn danger"
            disabled={Boolean(d.dissolveBlock)}
            onClick={() => nav.open({ kind: "dissolve", id: d.id })}
          >
            部署を解体
          </button>
        )}
      </section>
    </>
  );
}

function DeptEdit({ d, onDone, onError }: { d: Department; onDone(): void; onError(e: unknown): void }) {
  const [name, setName] = useState(d.name);
  const [domain, setDomain] = useState(d.domain);
  const [policy, setPolicy] = useState(d.policy);
  const [allowed, setAllowed] = useState<Capability[]>(d.allowed);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await call("PATCH", `/api/departments/${d.id}`, { name, domain, policy, allowed, version: d.version });
      onDone();
    } catch (e) {
      onError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="edit-block">
      <Field label="部署名" id="de-name" required>
        <input id="de-name" type="text" value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="担当領域" id="de-domain" required>
        <textarea id="de-domain" value={domain} onChange={(e) => setDomain(e.target.value)} />
      </Field>
      <Field label="方針" id="de-policy" optional>
        <textarea id="de-policy" value={policy} onChange={(e) => setPolicy(e.target.value)} />
      </Field>
      <div className="field">
        <span className="lab">許可範囲</span>
        <div>
          <div className="inline">
            {CAPS.map((c) => (
              <label key={c} className="inline-check">
                <input
                  type="checkbox"
                  className="chk"
                  checked={allowed.includes(c)}
                  onChange={(e) => setAllowed(e.target.checked ? [...allowed, c] : allowed.filter((x) => x !== c))}
                />
                {capabilityLabel(c)}
              </label>
            ))}
          </div>
          <div className="help-in">部長がメンバーに任せられる上限です。越えるものはあなたの決裁になります。</div>
        </div>
      </div>
      <div className="row-end">
        <button type="button" className="btn" onClick={onDone}>
          やめる
        </button>
        <button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>
          保存する
        </button>
      </div>
    </div>
  );
}

/** 部長の権限（決裁範囲）。配属中でも変えられる */
function BossAuthority({ boss, d, onError }: { boss: Employee; d: Department; onError(e: unknown): void }) {
  const detail = useLive<{ decisionRange: Capability[]; authorityNote: string; version: number }>(
    `/api/employees/${boss.id}`,
    ["org"],
  );
  const [draft, setDraft] = useState<{ range: Capability[]; note: string }>();
  const [busy, setBusy] = useState(false);
  const cur = detail.data;
  if (!cur) return <Notice text={detail.error} />;
  if (!draft)
    return (
      <dl className="kv">
        <dt>部長</dt>
        <dd>
          {boss.name} <span className="handle">@{boss.handle}</span>
        </dd>
        <dt>決裁範囲</dt>
        <dd>
          {cur.decisionRange.length ? cur.decisionRange.map(capabilityLabel).join("、") : "なし"}
          {cur.authorityNote && <div className="muted small pre">{cur.authorityNote}</div>}
          <div>
            <button
              type="button"
              className="btn sm"
              onClick={() => setDraft({ range: cur.decisionRange, note: cur.authorityNote })}
            >
              権限を変える
            </button>
          </div>
        </dd>
      </dl>
    );
  const save = async () => {
    setBusy(true);
    try {
      await call("PATCH", `/api/employees/${boss.id}`, {
        decisionRange: draft.range,
        authorityNote: draft.note,
        version: cur.version,
      });
      setDraft(undefined);
    } catch (e) {
      onError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="edit-block">
      <AuthorityFields
        departmentId={d.id}
        allowed={d.allowed}
        value={draft.range}
        note={draft.note}
        onChange={(range, note) => setDraft({ range, note })}
      />
      <div className="row-end">
        <button type="button" className="btn" onClick={() => setDraft(undefined)}>
          やめる
        </button>
        <button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>
          保存する
        </button>
      </div>
    </div>
  );
}

export function DissolveSheet({ id, onBack }: { id: string; onBack?: () => void }) {
  const { org, nav } = useApp();
  const d = org?.departments.find((x) => x.id === id);
  const [confirm, setConfirm] = useState("");
  const [docs, setDocs] = useState<"company" | "trash">("company");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  if (!d) return null;
  const members = (org?.employees ?? []).filter((e) => e.departmentId === d.id && !e.dismissed);
  const go = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await call("POST", `/api/departments/${d.id}/dissolve`, { name: confirm, version: d.version, docs });
      nav.replace({ kind: "dept" });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      title={`${d.name}を解体`}
      sub="解体すると元に戻せません。"
      onClose={nav.close}
      onBack={onBack}
      footer={
        <>
          <button type="button" className="btn" onClick={onBack ?? nav.close}>
            やめる
          </button>
          <button
            type="button"
            className="btn danger-fill"
            disabled={confirm !== d.name || busy || Boolean(d.dissolveBlock)}
            onClick={() => void go()}
          >
            解体する
          </button>
        </>
      }
    >
      <Notice text={error ?? d.dissolveBlock} />
      <section className="section">
        <h3>解体すると</h3>
        <ul className="del-list">
          <li>
            メンバー{members.length}名（部長を含む）が未配属に戻ります。解雇はしないので、別の部署に配置できます。
          </li>
          <li>
            Messageの「{d.name}
            」の部屋は「解体した部署」の区切りに移り、やり取りを読み取り専用で残します。未対応の依頼は失効します。
          </li>
          <li>過去のプロジェクトと業務履歴では「解体した{d.name}」と表示します。</li>
        </ul>
      </section>
      <fieldset className="section choices">
        <legend>資料室の資料の行き先</legend>
        <label className="choice">
          <input type="radio" name="dd-docs" checked={docs === "company"} onChange={() => setDocs("company")} />
          <span>
            <b className="strong">会社の資料室に「旧{d.name}」として移す（推奨）</b>
            <span className="sub">すべての部署から参照できる会社の資料として残ります。</span>
          </span>
        </label>
        <label className="choice">
          <input type="radio" name="dd-docs" checked={docs === "trash"} onChange={() => setDocs("trash")} />
          <span>
            <b className="strong">ゴミ箱に移す</b>
            <span className="sub">
              30日間は元に戻せます（戻すと会社の資料室の「旧{d.name}」に入ります）。利用申請書はゴミ箱に移せないため「旧
              {d.name}」に移します。
            </span>
          </span>
        </label>
      </fieldset>
      <section className="section">
        <Field label="確認のため部署名を入力" id="dd-confirm">
          <input
            id="dd-confirm"
            type="text"
            value={confirm}
            placeholder={d.name}
            autoComplete="off"
            onChange={(e) => setConfirm(e.target.value)}
          />
        </Field>
      </section>
    </Sheet>
  );
}

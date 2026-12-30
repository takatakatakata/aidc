import type { Capability, Department, Employee, ProjectSummary } from "@aidc/shared";
import { useEffect, useRef, useState } from "react";
import { fenceText, permissionModeText } from "./AccessTab.tsx";
import { ApiError, call, errorText, useLive } from "./api.ts";
import { AssignCapabilities, DeptCapabilities } from "./Capabilities.tsx";
import { useApp } from "./context.tsx";
import { DraftList, DraftSaveButton, savedText, useFormDraft } from "./FormDraft.tsx";
import { POSITION, projectState } from "./labels.ts";
import { AddMembers, NameWithAvatar } from "./Personnel.tsx";
import { Field } from "./Projects.tsx";
import { isPhone } from "./phone.ts";
import { Icon, Notice, SectionHead, Sheet, WithMore } from "./ui.tsx";

// 人事 › 部署の管理：作成・詳細・メンバーの追加と外す・部長とメンバーの権限・解体（要件「部署の作成」「部署の解体」、Q110・Q121）

export function DeptSheet({
  id,
  chart,
  caps,
  onBack,
}: {
  id?: string;
  chart?: boolean;
  /** 権限の一覧を見せて開く（設定 › アクセス権限から） */
  caps?: boolean;
  onBack?: () => void;
}) {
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
            <DeptDetail key={current.id} d={current} caps={caps} />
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
  /** 任命する部長の権限を、この画面で変えたとき */
  bossCaps?: Capability[];
}

function DeptCreate({ onCreated }: { onCreated(id: string): void }) {
  const { org, nav } = useApp();
  const [name, setName] = useState("");
  const [domain, setDomain] = useState("");
  const [policy, setPolicy] = useState("");
  const [boss, setBossNow] = useState("later");
  const [bossCaps, setBossCaps] = useState<Capability[]>();
  const setBoss = (v: string) => {
    setBossNow(v);
    setBossCaps(undefined);
  };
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
    data: () => ({ name, domain, policy, boss, bossCaps }),
    load: (d) => {
      const notes: string[] = [];
      setName(d.name ?? "");
      setDomain(d.domain ?? "");
      setPolicy(d.policy ?? "");
      let b = d.boss ?? "later";
      if (b.startsWith("emp:") && !freeManagers.some((e) => `emp:${e.id}` === b)) {
        const e = org?.employees.find((x) => `emp:${x.id}` === b);
        notes.push(
          `任命する予定だった部長${e ? `「${e.name}」` : ""}は、ほかの部署に配属されたか解雇されたため、部長を「後で設定」に戻しました。`,
        );
        b = "later";
      }
      setBoss(b);
      if (b === d.boss) setBossCaps(d.bossCaps);
      return notes;
    },
  });
  const appointee = freeManagers.find((e) => `emp:${e.id}` === boss);
  const create = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const d = await call<Department>("POST", "/api/departments", {
        name,
        domain,
        policy,
        managerId: boss.startsWith("emp:") ? boss.slice(4) : null,
        ...(bossCaps && { managerCapabilities: bossCaps }),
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
        <input
          id="d-name"
          type="text"
          value={name}
          placeholder="例：海外SNS部"
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <Field label="担当領域" id="d-domain" required>
        <textarea
          id="d-domain"
          value={domain}
          placeholder="例：英語圏向けSNSの企画と運用"
          onChange={(e) => setDomain(e.target.value)}
        />
      </Field>
      <Field label="方針" id="d-policy" optional help="部長が計画を作るときに参照します。">
        <textarea id="d-policy" value={policy} onChange={(e) => setPolicy(e.target.value)} />
      </Field>
      <Field
        label="部長"
        id="d-boss"
        help="役割「マネジメント」の共通スキルで動きます。"
        more="部長ごとの違いは、個別スキルと社員の権限です。"
      >
        <select id="d-boss" value={boss} onChange={(e) => setBoss(e.target.value)}>
          <option value="later">後で設定</option>
          <option value="hire">新しく雇用する（作成後に雇用の画面を開きます）</option>
          {freeManagers.map((e) => (
            <option key={e.id} value={`emp:${e.id}`}>
              未配属の部長を任命：{e.name}（@{e.handle}）
            </option>
          ))}
        </select>
        {appointee && (
          <AssignCapabilities
            key={appointee.id}
            e={appointee}
            value={bossCaps ?? appointee.capabilities}
            onChange={setBossCaps}
          />
        )}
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
          作成
        </button>
      </div>
    </section>
  );
}

function DeptDetail({ d, caps }: { d: Department; caps?: boolean }) {
  const { org, nav } = useApp();
  const projects = useLive<ProjectSummary[]>("/api/projects", ["projects"]);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string>();
  const [stale, setStale] = useState(false);
  const capsRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (caps) capsRef.current?.scrollIntoView({ block: "start" });
  }, [caps]);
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
            {/* 進行中の部署に依頼できるのは定期プロジェクトだけで、それはプロジェクトの詳細から依頼する（要件 v0.128） */}
            {!editing && d.managerId && !d.activeProjectId && (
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
                  <span className="muted">
                    （{projectState(project)}・権限モード：{permissionModeText(project.permissionModeEffective)}
                    ・サンドボックス：
                    {fenceText(project.fenceEffective)}）
                  </span>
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

      {!boss && (
        <section className="section">
          <h3>部長</h3>
          <p>部長がいません。次のどれかで用意します。</p>
          <div className="row-start">
            <button
              type="button"
              className="btn"
              disabled={Boolean(d.addBlock)}
              onClick={() => nav.open({ kind: "hire", departmentId: d.id, position: "manager" })}
            >
              部長を雇用
            </button>
            <AddMembers dept={d} label="未配属の部長を任命" />
          </div>
          <WithMore more="前の部長がいた部署では、新しい部長の権限を前の部長にそろえることもできます。">
            <p className="muted small">権限は部長ごとに持ちます。</p>
          </WithMore>
        </section>
      )}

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

      <section className="section" ref={capsRef} aria-labelledby="dept-caps-h">
        <SectionHead
          id="dept-caps-h"
          title="部長とメンバーの権限"
          note="権限は社員が1人ずつ持ち、異動してもついていきます。"
          more="「全員」の行では、現在この部署にいる社員をまとめて変更します。プロジェクトの間だけの権限は、申請を承認したときに別に足されます。"
        />
        <DeptCapabilities d={d} members={members} />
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
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await call("PATCH", `/api/departments/${d.id}`, { name, domain, policy, version: d.version });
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
      <div className="row-end">
        <button type="button" className="btn" onClick={onDone}>
          キャンセル
        </button>
        <button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>
          保存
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
            キャンセル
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

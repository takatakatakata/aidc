import type { Capability, Department, Employee, ProjectSummary } from "@aidc/shared";
import { useState } from "react";
import { Avatar } from "./Avatar.tsx";
import { ApiError, call, errorText, useLive } from "./api.ts";
import { AssignCapabilities, DeptCapabilities } from "./Capabilities.tsx";
import { useApp, usePlainGuard } from "./context.tsx";
import { DraftList, DraftSaveButton, savedText, useFormDraft } from "./FormDraft.tsx";
import { POSITION, projectState } from "./labels.ts";
import { peopleHead, SideItem, SideList } from "./People.tsx";
import { AddMembers, NameWithAvatar, StateText } from "./Personnel.tsx";
import { Field } from "./Projects.tsx";
import { isPhone } from "./phone.ts";
import { ActionPlace, Icon, MoreMenu, Notice, PhoneRow, RadioList, SectionHead, Sheet } from "./ui.tsx";

// 人事 › 部署：作成・詳細・メンバーの追加と外す・部長とメンバーの権限・解体（要件「部署の作成」「部署の解体」、Q110・Q121）

export function DeptSheet({
  id,
  chart,
  caps,
  onBack,
}: {
  id?: string;
  chart?: boolean;
  /** 権限の一覧を見せて開く（設定 › ツールから） */
  caps?: boolean;
  onBack?: () => void;
}) {
  const { org, nav, leave } = useApp();
  const depts = (org?.departments ?? []).filter((d) => !d.dissolved);
  // ツールバーの「部署」から開いたときは組織図から
  const [sel, setSelNow] = useState<string>(id ?? (chart ? "chart" : (depts[0]?.id ?? "new")));
  const current = depts.find((d) => d.id === sel);
  const showChart = sel === "chart";
  const showNew = !showChart && (sel === "new" || !current);
  const count = (d: Department) => org?.employees.filter((e) => e.departmentId === d.id && !e.dismissed).length ?? 0;
  // 作成・編集・権限の変更のあいだだけ、下に操作の帯を出す
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const [mode, setMode] = useState<DeptMode>(caps ? "caps" : undefined);
  const select = (v: string) =>
    leave(() => {
      setSelNow(v);
      setMode(undefined);
    });
  return (
    <Sheet
      {...peopleHead("dept")}
      onClose={nav.close}
      onBack={onBack}
      wide
      side={
        // 権限の一覧は列が多いので、幅を全部使う
        mode === "caps"
          ? undefined
          : {
              nav: (
                <SideList label="部署">
                  <div>
                    <SideItem name="組織図" on={showChart} onClick={() => select("chart")} />
                  </div>
                  <div>
                    {depts.map((d) => (
                      <SideItem
                        key={d.id}
                        name={d.name}
                        count={count(d)}
                        on={!showChart && !showNew && d.id === sel}
                        onClick={() => select(d.id)}
                      />
                    ))}
                  </div>
                  <div>
                    <SideItem
                      name="部署を作成"
                      icon={<Icon name="plus" />}
                      on={showNew}
                      onClick={() => select("new")}
                    />
                  </div>
                </SideList>
              ),
            }
      }
      footer={(showNew || mode) && <div className="foot-slot" ref={setSlot} />}
    >
      {showChart ? (
        <OrgChart onDept={select} />
      ) : current && !showNew ? (
        <DeptDetail key={current.id} d={current} mode={mode} onMode={setMode} slot={slot} />
      ) : (
        <DeptCreate onCreated={setSelNow} slot={slot} />
      )}
    </Sheet>
  );
}

/** 部署の詳細で開いているもの：編集、権限の一覧 */
type DeptMode = "edit" | "caps" | undefined;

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
      {sub && sub !== e.name && <span className="oc-sub muted">{sub}</span>}
    </button>
  );
  return (
    <section className="orgchart" aria-label="組織図">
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
          <h3>未配属</h3>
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

function DeptCreate({ onCreated, slot }: { onCreated(id: string): void; slot: HTMLElement | null }) {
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
  const [asked, setAsked] = useState<string>();
  const press = () => {
    const lack = !name.trim()
      ? ["d-name", "部署名を入力してください"]
      : !domain.trim()
        ? ["d-domain", "担当領域を入力してください"]
        : undefined;
    setAsked(lack?.[1]);
    if (!lack) return void create();
    document.getElementById(lack[0] ?? "")?.focus();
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
        more="部長は役割「マネジメント」の共通スキルで動きます。部長ごとの違いは、個別スキルと権限です。"
      >
        <select id="d-boss" value={boss} onChange={(e) => setBoss(e.target.value)}>
          <option value="later">後で設定</option>
          <option value="hire">新しく雇用（作成後に雇用の画面を開きます）</option>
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
      <ActionPlace slot={slot}>
        <span className={asked ? "note-left foot-error" : "note-left"} aria-live="polite">
          {asked || savedText(draft) || "作成すると、Message に部署の部屋ができます"}
        </span>
        <DraftSaveButton draft={draft} />
        <button type="button" className="btn primary" disabled={busy} onClick={press}>
          作成
        </button>
      </ActionPlace>
    </section>
  );
}

function DeptDetail({
  d,
  mode,
  onMode,
  slot,
}: {
  d: Department;
  mode: DeptMode;
  onMode(m: DeptMode): void;
  slot: HTMLElement | null;
}) {
  const { org, nav, leave } = useApp();
  const projects = useLive<ProjectSummary[]>("/api/projects", ["projects"]);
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
  const notice = (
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
  );
  const openRoom = () => nav.message({ departmentId: d.id });
  if (mode === "edit")
    return (
      <>
        {notice}
        <DeptEdit d={d} onDone={() => onMode(undefined)} onError={fail} slot={slot} />
      </>
    );
  if (mode === "caps")
    return (
      <>
        <button type="button" className="link tool-back" onClick={() => leave(() => onMode(undefined))}>
          <Icon name="back" />
          {d.name}に戻る
        </button>
        <section className="section grouped" aria-labelledby="dept-caps-h">
          <SectionHead
            id="dept-caps-h"
            title={`${d.name}の権限`}
            note="権限は社員ごとに付与します。異動しても変わりません。"
            more="「全員」の行では、この部署にいる社員をまとめて変更します。プロジェクトの間だけの権限は、申請を承認したときに別に付与します。"
          />
          <DeptCapabilities d={d} members={members} slot={slot} />
        </section>
      </>
    );

  return (
    <>
      {notice}
      <section className="section">
        <div className="sec-bar">
          <h3>{d.name}</h3>
          {/* 進行中の部署に依頼できるのは定期プロジェクトだけで、それはプロジェクトの詳細から依頼する（要件 v0.128） */}
          {d.managerId && !d.activeProjectId && (
            <button
              type="button"
              className="btn sm"
              onClick={() => nav.open({ kind: "request-to", departmentId: d.id })}
            >
              プロジェクトを依頼
            </button>
          )}
          {!isPhone() && (
            <button type="button" className="btn sm" onClick={openRoom}>
              Message を開く
            </button>
          )}
          <button type="button" className="btn sm" onClick={() => onMode("edit")}>
            編集
          </button>
          <MoreMenu
            items={[
              // スマホは見出しの幅が足りないので、部屋を開く操作は「…」に入れる
              ...(isPhone() ? [{ label: "Message を開く", onSelect: openRoom }] : []),
              {
                label: "部署を解体",
                danger: true,
                block: isPhone() ? "PCで行います" : d.dissolveBlock && "進行中・待機中のプロジェクトがあります",
                onSelect: () => nav.open({ kind: "dissolve", id: d.id }),
              },
            ]}
          />
        </div>
        <dl className="kv stack">
          <dt>進行中のプロジェクト</dt>
          <dd>
            {project ? (
              <>
                <button type="button" className="link" onClick={() => nav.open({ kind: "project", id: project.id })}>
                  {project.title}
                </button>
                <div className="muted small">{projectState(project)}</div>
              </>
            ) : (
              <span className="muted">なし</span>
            )}
          </dd>
          {d.waitingProjectIds.length > 0 && (
            <>
              <dt>待機中のプロジェクト</dt>
              <dd>
                {d.waitingProjectIds.map((pid) => (
                  <div key={pid}>
                    <button type="button" className="link" onClick={() => nav.open({ kind: "project", id: pid })}>
                      {projects.data?.find((x) => x.id === pid)?.title ?? "プロジェクト"}
                    </button>
                  </div>
                ))}
                <div className="muted small">進行中のプロジェクトが終わると、依頼した順に始まります。</div>
              </dd>
            </>
          )}
          <dt>担当領域</dt>
          <dd className="pre">{d.domain || <span className="muted">なし</span>}</dd>
          <dt>方針</dt>
          <dd className="pre">{d.policy || <span className="muted">なし</span>}</dd>
        </dl>
      </section>

      {!boss && (
        <section className="section">
          <SectionHead
            title="部長"
            note="部長がいないため、プロジェクトを依頼できません。"
            more="前の部長がいた部署では、新しい部長の権限を前の部長にそろえることもできます。"
          />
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
        </section>
      )}

      <section className="section">
        <div className="mhead">
          <SectionHead
            title={
              <>
                メンバー<span className="sec-n">{members.length}名</span>
              </>
            }
            note={
              d.staffingOpen
                ? "部長が人員の追加を求めています。受信箱の依頼からも雇用できます。"
                : d.activeProjectId
                  ? "プロジェクトの進行中は、追加も外すこともできません。"
                  : undefined
            }
            more={
              d.activeProjectId
                ? "部長が人員の追加を求めているときは、追加できます。"
                : "外した社員は未配属になります。解雇はしません。"
            }
          />
          <div className="mhead-acts">
            {members.length > 0 && (
              <button type="button" className="btn sm" onClick={() => onMode("caps")}>
                権限を変更
              </button>
            )}
            <AddMembers dept={d} />
          </div>
        </div>
        {isPhone() ? (
          <ul className="ph-rows">
            {members.map((e) => (
              <PhoneRow
                key={e.id}
                title={e.name}
                sub={[...new Set([`@${e.handle}`, POSITION[e.position], e.roleName])].join("・")}
                lead={<Avatar look={e.appearance} position={e.position} />}
                end={<span className={/待ち/.test(e.state) ? "ph-st on" : "ph-st"}>{e.state}</span>}
                onClick={() => nav.open({ kind: "person", id: e.id })}
              />
            ))}
          </ul>
        ) : (
          members.length > 0 && (
            <table className="t mid">
              <thead>
                <tr>
                  <th>名前</th>
                  <th>役職</th>
                  <th>役割</th>
                  <th>状態</th>
                  {!d.removeBlock && <th />}
                </tr>
              </thead>
              <tbody>
                {members.map((e) => (
                  <tr key={e.id}>
                    <td className="nowrap">
                      <button
                        type="button"
                        className="link plain"
                        onClick={() => nav.open({ kind: "person", id: e.id })}
                      >
                        <NameWithAvatar e={e} />
                      </button>
                    </td>
                    <td className="nowrap">{POSITION[e.position]}</td>
                    <td className="nowrap">{e.roleName}</td>
                    <td className="nowrap">
                      <StateText e={e} />
                    </td>
                    {!d.removeBlock && (
                      <td className="end">
                        <button
                          type="button"
                          className="btn sm"
                          aria-label={`${e.name}を外す`}
                          onClick={() => void remove(e)}
                        >
                          外す
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          )
        )}
      </section>
    </>
  );
}

function DeptEdit({
  d,
  onDone,
  onError,
  slot,
}: {
  d: Department;
  onDone(): void;
  onError(e: unknown): void;
  slot: HTMLElement | null;
}) {
  const [name, setName] = useState(d.name);
  const [domain, setDomain] = useState(d.domain);
  const [policy, setPolicy] = useState(d.policy);
  const [busy, setBusy] = useState(false);
  usePlainGuard(name !== d.name || domain !== d.domain || policy !== d.policy);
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
    <section className="section">
      <h3>{d.name}を編集</h3>
      <Field label="部署名" id="de-name" required>
        <input id="de-name" type="text" value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="担当領域" id="de-domain" required>
        <textarea id="de-domain" value={domain} onChange={(e) => setDomain(e.target.value)} />
      </Field>
      <Field label="方針" id="de-policy" optional>
        <textarea id="de-policy" value={policy} onChange={(e) => setPolicy(e.target.value)} />
      </Field>
      <ActionPlace slot={slot}>
        <span className="note-left" />
        <button type="button" className="btn" onClick={onDone}>
          キャンセル
        </button>
        <button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>
          保存
        </button>
      </ActionPlace>
    </section>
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
      <div className="grouped">
        <section className="section">
          <h3>解体すると</h3>
          <ul className="del-list">
            {members.length > 0 && (
              <li>
                メンバー{members.length}名（部長を含む）が未配属に戻ります。解雇はしないので、別の部署に配置できます。
              </li>
            )}
            <li>
              Messageの「{d.name}
              」の部屋は「解体した部署」の区切りに移り、やり取りを読み取り専用で残します。未対応の依頼は失効します。
            </li>
            <li>過去のプロジェクトと業務履歴では「解体した{d.name}」と表示します。</li>
          </ul>
        </section>
        <section className="section">
          <h3>資料室の資料</h3>
          <div className="set-edit">
            <RadioList<"company" | "trash">
              label="資料室の資料"
              options={[
                {
                  value: "company",
                  label: "会社の資料室に移す（推奨）",
                  note: `「旧${d.name}」に入り、すべての部署から参照できます。`,
                },
                {
                  value: "trash",
                  label: "ゴミ箱に移す",
                  note: `30日間は元に戻せます。利用申請書だけは、会社の資料室の「旧${d.name}」に移します。`,
                },
              ]}
              value={docs}
              onChange={setDocs}
            />
          </div>
        </section>
        <section className="section">
          <h3>確認</h3>
          <Field label="部署名を入力" id="dd-confirm">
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
      </div>
    </Sheet>
  );
}

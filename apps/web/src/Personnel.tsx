import type {
  Appearance,
  AuthorityDraft,
  Capability,
  Department,
  EffectiveCapability,
  Employee,
  EmployeeDetail,
  EmployeeEditInput,
  HandleCheck,
  HireDraft,
  HireInput,
  LookSpec,
  Org,
  Position,
  Role,
  SettingsResponse,
} from "@aidc/shared";
import { DEFAULT_CAPABILITIES, lookSummary, MAX_MEMBERS, parseLookSpec, readAppearance } from "@aidc/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { Avatar, Figure } from "./Avatar.tsx";
import { ApiError, call, errorText, useLive } from "./api.ts";
import { AssignCapabilities, MatchPrevious } from "./Capabilities.tsx";
import { RoleToolsOff } from "./ClaudeTools.tsx";
import { useApp } from "./context.tsx";
import { DraftList, DraftSaveButton, savedText, useFormDraft } from "./FormDraft.tsx";
import { CapabilityChecks } from "./GithubSettings.tsx";
import { LookPanel, LookPicker } from "./LookPicker.tsx";
import { capabilitiesLabel, capabilityLabel, EFFORT_LABEL, MODEL_LABEL, modelText, POSITION, when } from "./labels.ts";
import { OpRecords } from "./OpRecords.tsx";
import { Field } from "./Projects.tsx";
import { currentLayout, isPhone } from "./phone.ts";
import { Icon, Notice, PhoneRow, SectionHead, Sheet, WithMore } from "./ui.tsx";

// 人事：社員台帳・社員の詳細・新規雇用・社員の編集・解雇（要件「雇用と社員の管理」「人事 › 社員台帳」）

export const useRoles = () => useLive<Role[]>("/api/roles", ["org"]);

/** 所属の表示名。解体した部署は「解体した〇〇」 */
export function deptLabel(org: Org | undefined, e: Pick<Employee, "position" | "departmentId">) {
  if (e.position === "ceo" || e.position === "advisor") return "CEO直下";
  const d = org?.departments.find((x) => x.id === e.departmentId);
  if (!d) return "未配属";
  return d.dissolved ? `解体した${d.name}` : d.name;
}

/** 名前とアイコン */
export function NameWithAvatar({ e }: { e: Employee }) {
  return (
    <span className="avname">
      <Avatar look={e.appearance} position={e.position} dimmed={e.dismissed} />
      {e.name}
    </span>
  );
}

/** スマホの一覧の補足：ID・役職・役割。役職と役割が同じ名前なら1つにする */
const personSub = (e: Employee) =>
  [...new Set([`@${e.handle}`, POSITION[e.position], e.roleName])].filter(Boolean).join("・") +
  (e.dismissedAt ? `・${when(e.dismissedAt)}` : "");

// ── 社員台帳 ─────────────────────────────

type SortKey = "name" | "handle" | "position" | "role" | "state" | "model";
const COLS: [SortKey, string][] = [
  ["name", "名前"],
  ["handle", "ID"],
  ["position", "役職"],
  ["role", "役割"],
  ["state", "状態"],
  ["model", "モデル"],
];
const POS_ORDER: Record<Position, number> = { ceo: 0, advisor: 1, manager: 2, member: 3 };
const MODEL_ORDER = ["fable", "opus", "sonnet", "haiku"];
const EFFORT_ORDER = ["max", "xhigh", "high", "medium", "low"];

function sortValue(e: Employee, k: SortKey): string | number {
  switch (k) {
    case "name":
      return e.kana || e.name;
    case "handle":
      return e.handle;
    case "position":
      return POS_ORDER[e.position];
    case "role":
      return e.roleName;
    case "state":
      return e.dismissed ? "解雇済み" : e.state;
    case "model": {
      if (!e.model) return 999;
      const m = MODEL_ORDER.indexOf(e.model);
      const f = e.effort ? EFFORT_ORDER.indexOf(e.effort) : 9;
      return (m < 0 ? 9 : m) * 10 + (f < 0 ? 9 : f);
    }
  }
}

/** 区切りの中で並べ替える。値が同じ社員は元の順を保つ */
function sorted(list: Employee[], sort: { key: SortKey; dir: 1 | -1 } | null) {
  if (!sort) return list;
  return list
    .map((e, i) => ({ e, i }))
    .sort((a, b) => {
      const x = sortValue(a.e, sort.key);
      const y = sortValue(b.e, sort.key);
      const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "ja");
      return c ? c * sort.dir : a.i - b.i;
    })
    .map((x) => x.e);
}

export function HrSheet({ onBack }: { onBack?: () => void }) {
  const { org, nav } = useApp();
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 } | null>(null);
  const [showDismissed, setShowDismissed] = useState(false);
  const [q, setQ] = useState("");
  if (!org) return null;
  const needle = q.trim().toLowerCase();
  const hit = (e: Employee) =>
    !needle || [e.name, e.kana, e.handle, e.roleName].some((v) => v.toLowerCase().includes(needle));
  const active = org.employees.filter((e) => !e.dismissed && hit(e));
  const dismissed = org.employees.filter((e) => e.dismissed);
  const groups: { key: string; title: string; dept?: Department; list: Employee[] }[] = [
    {
      key: "ceo",
      title: "CEO直下",
      list: active.filter((e) => e.position === "ceo" || e.position === "advisor"),
    },
    ...org.departments
      .filter((d) => !d.dissolved)
      .map((d) => ({
        key: d.id,
        title: d.name,
        dept: d,
        list: active.filter((e) => e.departmentId === d.id && e.position !== "ceo" && e.position !== "advisor"),
      })),
    {
      key: "none",
      title: "未配属",
      list: active.filter(
        (e) =>
          e.position !== "ceo" &&
          e.position !== "advisor" &&
          !org.departments.some((d) => !d.dissolved && d.id === e.departmentId),
      ),
    },
  ];
  if (showDismissed) groups.push({ key: "dismissed", title: "解雇済み", list: dismissed.filter(hit) });
  const none = (key: string) =>
    needle ? "当てはまる社員はいません。" : key === "none" ? "未配属の社員はいません。" : "メンバーはいません。";
  const toggle = (k: SortKey) =>
    setSort((s) => (s?.key === k ? { key: k, dir: s.dir === 1 ? -1 : 1 } : { key: k, dir: 1 }));

  return (
    <Sheet
      title="人事・社員台帳"
      sub="雇用・配置はあなたが行います。部長は雇用・配置を行いません。"
      onClose={nav.close}
      onBack={onBack}
      wide
    >
      <div className="hr-bar">
        <button type="button" className="btn primary" onClick={() => nav.open({ kind: "hire" })}>
          <Icon name="plus" />
          新規雇用
        </button>
        <button type="button" className="btn" onClick={() => nav.open({ kind: "dept" })}>
          部署の管理
        </button>
        <button type="button" className="btn" onClick={() => nav.open({ kind: "roles" })}>
          役割管理
        </button>
        <input
          type="search"
          className="search-input"
          placeholder="名前・ID・役割で絞り込む"
          aria-label="名前・ID・役割で絞り込む"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        {dismissed.length > 0 && (
          <label className="switch push">
            <input type="checkbox" checked={showDismissed} onChange={(e) => setShowDismissed(e.target.checked)} />
            <span>解雇済みを表示（{dismissed.length}名）</span>
          </label>
        )}
      </div>
      {currentLayout() === "phone" ? (
        groups.map((g) => (
          <section key={g.key} className="ph-group">
            <div className="mhead">
              <h3>
                {g.title}（{g.list.length}名）
              </h3>
              {g.dept && <AddMembers dept={g.dept} />}
            </div>
            {g.list.length > 0 ? (
              <ul className="ph-rows">
                {g.list.map((e) => (
                  <PhoneRow
                    key={e.id}
                    title={e.name}
                    sub={personSub(e)}
                    lead={<Avatar look={e.appearance} position={e.position} dimmed={e.dismissed} />}
                    end={
                      <span className={/待ち/.test(e.state) && !e.dismissed ? "ph-st on" : "ph-st"}>
                        {e.dismissed ? "解雇済み" : e.state}
                      </span>
                    }
                    gone={e.dismissed}
                    onClick={() => nav.open({ kind: "person", id: e.id })}
                  />
                ))}
              </ul>
            ) : (
              (needle || g.key !== "none") && <p className="muted small">{none(g.key)}</p>
            )}
          </section>
        ))
      ) : (
        <>
          <table className="t hrt mid">
            <thead>
              <tr>
                {COLS.map(([k, label]) => (
                  <th key={k} aria-sort={sort?.key === k ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
                    <button type="button" className={sort?.key === k ? "sorth on" : "sorth"} onClick={() => toggle(k)}>
                      {label}
                      <Icon name={sort?.key === k ? (sort.dir === 1 ? "sortUp" : "sortDown") : "sortBoth"} />
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            {groups.map((g) => (
              <tbody key={g.key}>
                <tr className="grp">
                  <td colSpan={6}>
                    <div className="mhead">
                      <h3>
                        {g.title}（{g.list.length}名）
                      </h3>
                      {g.dept && <AddMembers dept={g.dept} />}
                    </div>
                  </td>
                </tr>
                {sorted(g.list, sort).map((e) => (
                  <tr
                    key={e.id}
                    className={e.dismissed ? "rowlink fired" : "rowlink"}
                    tabIndex={0}
                    onClick={() => nav.open({ kind: "person", id: e.id })}
                    onKeyDown={(ev) => ev.key === "Enter" && nav.open({ kind: "person", id: e.id })}
                  >
                    <td className="nowrap">
                      <NameWithAvatar e={e} />
                    </td>
                    <td className="handle">@{e.handle}</td>
                    <td className="nowrap">{POSITION[e.position]}</td>
                    <td className="nowrap">{e.roleName}</td>
                    <td className="nowrap">{e.dismissed ? `解雇済み（${when(e.dismissedAt ?? "")}）` : e.state}</td>
                    <td className="nowrap muted">{modelText(e)}</td>
                  </tr>
                ))}
                {g.list.length === 0 && (
                  <tr>
                    <td colSpan={6} className="muted">
                      {none(g.key)}
                    </td>
                  </tr>
                )}
              </tbody>
            ))}
          </table>
          <p className="muted small">列の見出しを押すと並べ替え、行を押すと詳細を開きます。</p>
        </>
      )}
    </Sheet>
  );
}

// ── メンバーを追加（社員台帳・部署の管理で共通） ─────────────────────────────

export function AddMembers({ dept, label = "メンバーを追加" }: { dept: Department; label?: string }) {
  const { org, nav } = useApp();
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  // 配属と合わせて変える権限（変えた人だけ）
  const [caps, setCaps] = useState<Record<string, Capability[]>>({});
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  if (!org) return null;
  const free = org.employees.filter(
    (e) =>
      !e.dismissed &&
      (e.position === "member" || e.position === "manager") &&
      !org.departments.some((d) => !d.dissolved && d.id === e.departmentId),
  );
  const hasManager = Boolean(dept.managerId);
  const why = (e: Employee) =>
    e.position === "manager" ? (hasManager ? "部長がいるため配属できません" : undefined) : dept.addBlock;
  const room = MAX_MEMBERS - dept.memberIds.filter((id) => id !== dept.managerId).length;
  const add = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await call("POST", `/api/departments/${dept.id}/members`, {
        employeeIds: picked,
        version: dept.version,
        capabilities: Object.fromEntries(picked.flatMap((id) => (caps[id] ? [[id, caps[id]]] : []))),
      });
      setPicked([]);
      setCaps({});
      setOpen(false);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  // 部長がいない部署では、未配属の部長を任命できる。メンバーは追加の制限に従う
  const disabled = Boolean(dept.addBlock) && (hasManager || !free.some((e) => e.position === "manager"));
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Esc で閉じるための入れ物
    <div
      className="madd-wrap"
      ref={wrap}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          setOpen(false);
        }
      }}
    >
      <button
        type="button"
        className="btn sm"
        aria-expanded={open}
        disabled={disabled}
        title={disabled ? dept.addBlock : undefined}
        onClick={(e) => {
          e.stopPropagation();
          setOpen(!open);
        }}
      >
        <Icon name="plus" />
        {label}
      </button>
      {open && (
        <div className="madd" role="dialog" aria-label={`${dept.name}に追加する社員`}>
          <div className="madd-h">
            未配属の社員から選ぶ<span className="muted">{free.length}名</span>
          </div>
          {free.length > 0 ? (
            <div className="madd-list">
              {free.map((e) => {
                const block = why(e);
                return (
                  <div key={e.id} className="madd-person">
                    <label className={block ? "madd-row off" : "madd-row"} title={block}>
                      <input
                        type="checkbox"
                        disabled={Boolean(block)}
                        checked={picked.includes(e.id)}
                        onChange={(ev) =>
                          setPicked((p) => (ev.target.checked ? [...p, e.id] : p.filter((x) => x !== e.id)))
                        }
                      />
                      <Avatar look={e.appearance} position={e.position} size={28} />
                      <span>
                        {e.name} <span className="handle">@{e.handle}</span>
                        <small>
                          {POSITION[e.position]}・{e.roleName}
                          {block ? `（${block}）` : ""}
                        </small>
                      </span>
                    </label>
                    {picked.includes(e.id) && (
                      <AssignCapabilities
                        e={e}
                        value={caps[e.id] ?? e.capabilities}
                        onChange={(next) => setCaps((c) => ({ ...c, [e.id]: next }))}
                        previousId={e.position === "manager" ? dept.previousManagerId : undefined}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="muted madd-empty">未配属の社員はいません。新しく雇用して追加できます。</p>
          )}
          {error && <p className="madd-err">{error}</p>}
          <div className="madd-f">
            <button
              type="button"
              className="btn quiet sm"
              disabled={Boolean(dept.addBlock)}
              onClick={() => nav.open({ kind: "hire", departmentId: dept.id })}
            >
              新規雇用
            </button>
            {free.length > 0 && (
              <button
                type="button"
                className="btn primary sm"
                disabled={picked.length === 0 || busy}
                onClick={() => void add()}
              >
                追加
              </button>
            )}
          </div>
          {room <= 0 && <p className="muted madd-empty">メンバーは{MAX_MEMBERS}名までです。</p>}
        </div>
      )}
    </div>
  );
}

// ── 社員の詳細 ─────────────────────────────

export function PersonSheet({ id, onBack }: { id: string; onBack?: () => void }) {
  const { org, nav } = useApp();
  const p = useLive<EmployeeDetail>(`/api/employees/${id}`, ["org"]);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string>();
  const e = p.data;
  if (!e)
    return (
      <Sheet title="社員" onClose={nav.close} onBack={onBack}>
        <Notice text={p.error} />
      </Sheet>
    );
  const dept = org?.departments.find((d) => d.id === e.departmentId && !d.dissolved);
  const title = (
    <>
      {e.name} <span className="handle">@{e.handle}</span>
    </>
  );
  const sub = e.dismissed
    ? `解雇済み・${POSITION[e.position]}・${e.roleName}`
    : `${POSITION[e.position]}・${e.roleName}・${deptLabel(org, e)}`;

  if (confirm)
    return (
      <DismissConfirm
        e={e}
        onCancel={() => setConfirm(false)}
        onDone={() => {
          setConfirm(false);
          void p.reload();
        }}
      />
    );

  // 部長・メンバーは、特徴をコピーした別の社員として雇用できる（別の部署でも使いたいとき）
  const copy = (e.position === "manager" || e.position === "member") && (
    <button type="button" className="btn" onClick={() => nav.open({ kind: "hire", from: e.id })}>
      同じ設定で雇用
    </button>
  );
  const footer = e.dismissed ? (
    <>
      <span className="note-left">業務履歴と資料の作成者には「{e.name}（解雇済み）」として残ります。</span>
      <button type="button" className="btn primary" onClick={() => nav.open({ kind: "hire", from: e.id })}>
        同じ設定で雇用
      </button>
    </>
  ) : e.editable ? (
    <>
      {e.dismissable &&
        (isPhone() ? (
          <span className="note-left">解雇はPCで行います</span>
        ) : (
          <button type="button" className="btn danger note-left-btn" onClick={() => setConfirm(true)}>
            解雇
          </button>
        ))}
      {copy}
      {e.position === "ceo" && (
        <button type="button" className="btn" onClick={() => nav.open({ kind: "settings", tab: "company" })}>
          会社の設定を開く
        </button>
      )}
      <button type="button" className="btn primary" onClick={() => nav.open({ kind: "person-edit", id: e.id })}>
        編集
      </button>
    </>
  ) : (
    <>
      <span className="note-left">{e.editBlock}</span>
      {copy}
      {dept && (
        <button type="button" className="btn" onClick={() => nav.open({ kind: "dept", id: dept.id })}>
          部署の管理
        </button>
      )}
    </>
  );

  return (
    <Sheet title={title} sub={sub} onClose={nav.close} onBack={onBack} footer={footer} wide>
      <Notice text={error ?? p.error} onRetry={error ? () => setError(undefined) : undefined} />
      <div className="person">
        <Figure look={e.appearance} position={e.position} dimmed={e.dismissed} label={`${e.name}の見た目`} />
        <dl className="kv detail">
          <dt>名前</dt>
          <dd>
            {e.name}
            {e.kana && <span className="muted">（{e.kana}）</span>}
          </dd>
          <dt>ID</dt>
          <dd>@{e.handle}</dd>
          {e.dismissed && e.originalHandle && e.originalHandle !== e.handle && (
            <>
              <dt>元のID</dt>
              <dd>
                @{e.originalHandle}
                <div className="muted small">新しい社員が @{e.originalHandle} を使ったため、IDを変えました。</div>
              </dd>
            </>
          )}
          {e.dismissed && (
            <>
              <dt>解雇</dt>
              <dd>{when(e.dismissedAt ?? "")}</dd>
            </>
          )}
          <dt>役職</dt>
          <dd>{POSITION[e.position]}</dd>
          <dt>役割</dt>
          <dd>
            <button type="button" className="link" onClick={() => nav.open({ kind: "roles", id: e.roleId })}>
              {e.roleName}
            </button>
          </dd>
          {!e.dismissed && (
            <>
              <dt>所属</dt>
              <dd>{deptLabel(org, e)}</dd>
              <dt>状態</dt>
              <dd>
                {e.state}
                {e.stateDetail && <span className="muted">（{e.stateDetail}）</span>}
              </dd>
              <dt>担当中の作業</dt>
              <dd>
                {e.work.length === 0 ? (
                  <span className="muted">なし</span>
                ) : (
                  e.work.map((w) => (
                    <div key={w.projectId + w.what}>
                      <button
                        type="button"
                        className="link"
                        onClick={() => nav.open({ kind: "project", id: w.projectId })}
                      >
                        {w.projectTitle}
                      </button>
                      <span className="muted">・{w.what}</span>
                    </div>
                  ))
                )}
              </dd>
            </>
          )}
          {e.position !== "ceo" && (
            <>
              <dt>モデル</dt>
              <dd>{modelText(e)}</dd>
            </>
          )}
          <dt>見た目</dt>
          <dd>{e.appearance ? lookSummary(e.appearance) : <span className="muted">なし</span>}</dd>
          <dt>共通スキル</dt>
          <dd>
            {e.position === "ceo" ? (
              <span className="muted">なし（CEOは人が担います）</span>
            ) : (
              <button type="button" className="link" onClick={() => nav.open({ kind: "roles", id: e.roleId })}>
                役割「{e.roleName}」の共通スキル 第{e.roleSkillVersion}版
              </button>
            )}
          </dd>
          {(e.position === "manager" || e.position === "member") && <OwnCapabilities e={e} />}
          {(e.position === "manager" || e.position === "member") && <RoleTools e={e} />}
          {e.position !== "ceo" && (
            <>
              <dt>個別スキル</dt>
              <dd>
                <span className="muted small">第{e.skillVersion}版</span>
                <div className="skillbox pre">{e.skill || "（なし）"}</div>
              </dd>
            </>
          )}
          {e.profile && (
            <>
              <dt>担当業務と人材像</dt>
              <dd className="pre">{e.profile}</dd>
            </>
          )}
        </dl>
      </div>
      {e.assignments.length > 0 && (
        <section className="section">
          <h3>配置履歴</h3>
          <table className="t">
            <thead>
              <tr>
                <th>所属</th>
                <th>役職</th>
                <th>期間</th>
                <th>理由</th>
              </tr>
            </thead>
            <tbody>
              {e.assignments.map((a) => (
                <tr key={`${a.startedAt}-${a.departmentId}`}>
                  <td className="nowrap">{a.departmentName}</td>
                  <td className="nowrap">{POSITION[a.position]}</td>
                  <td className="nowrap num">
                    {when(a.startedAt)}〜{a.endedAt ? when(a.endedAt) : ""}
                  </td>
                  <td className="muted">{a.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      {(e.position === "manager" || e.position === "member") && (
        <section className="section">
          <SectionHead title="操作の記録" note="実行したコマンド、止められた操作、権限プロンプトと答えです。" />
          <OpRecords employeeId={e.id} bare />
        </section>
      )}
    </Sheet>
  );
}

function DismissConfirm({ e, onCancel, onDone }: { e: EmployeeDetail; onCancel(): void; onDone(): void }) {
  const { nav } = useApp();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      await call("POST", `/api/employees/${e.id}/dismiss`, { version: e.version });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      title={`${e.name}を解雇`}
      sub="解雇すると元に戻せません。"
      onClose={nav.close}
      onBack={onCancel}
      footer={
        <>
          <button type="button" className="btn" onClick={onCancel}>
            キャンセル
          </button>
          <button type="button" className="btn danger-fill" disabled={busy} onClick={() => void go()}>
            解雇する
          </button>
        </>
      }
    >
      <Notice text={error} />
      <section className="section">
        <h3>残るもの</h3>
        <ul className="del-list">
          <li>過去のメッセージ、作業の記録、配置履歴は残ります。表示は「{e.name}（解雇済み）」になります。</li>
          <li>社員台帳の「解雇済みを表示」で確認でき、「同じ設定で雇用」で同じ設定の社員を雇用できます。</li>
        </ul>
      </section>
      <section className="section">
        <h3>IDの扱い</h3>
        <p>
          @{e.handle}
          は、新しい社員や在籍中の社員のIDに使えるようになります。使われると、{e.name}のIDは「{e.handle}
          _1」のように付け替わります。
        </p>
      </section>
    </Sheet>
  );
}

// ── 新規雇用と社員の編集 ─────────────────────────────

interface Form {
  departmentId: string | null;
  name: string;
  kana: string;
  handle: string;
  position: "member" | "manager";
  roleId: string;
  model: string | null;
  effort: string | null;
  skill: string;
  appearance: Appearance | null;
  profile: string;
  capabilities: Capability[];
  authorityNote: string;
}

const emptyForm = (departmentId: string | null, position: "member" | "manager"): Form => ({
  departmentId,
  name: "",
  kana: "",
  handle: "",
  position,
  roleId: position === "manager" ? "role_management" : "",
  model: null,
  effort: null,
  skill: "",
  appearance: null,
  profile: "",
  capabilities: [],
  authorityNote: "",
});

/** 新規雇用の下書きに残す値（AIの案と見た目を含む） */
interface HireDraftData {
  form: Form;
  hints?: LookSpec;
  drafted?: boolean;
}

/** 雇用（新規・同じ設定で雇用）と編集の画面。左に見た目、右にそれ以外の項目 */
export function PersonForm({
  id,
  departmentId,
  from,
  position: initialPosition,
  roleId: initialRole,
  profile: initialProfile,
  onBack,
}: {
  /** 編集する社員 */
  id?: string;
  departmentId?: string | null;
  /** 同じ設定で雇用するときの元の社員 */
  from?: string;
  position?: "member" | "manager";
  roleId?: string;
  profile?: string;
  onBack?: () => void;
}) {
  const { org, nav } = useApp();
  const roles = useRoles();
  const target = useLive<EmployeeDetail>(id ? `/api/employees/${id}` : from ? `/api/employees/${from}` : null, []);
  const [form, setForm] = useState<Form>(() => ({
    ...emptyForm(departmentId ?? null, initialPosition ?? "member"),
    ...(initialRole ? { roleId: initialRole } : {}),
    profile: initialProfile ?? "",
  }));
  const [ready, setReady] = useState(!id && !from);
  // 下書きを開いたか、権限を自分で変えたか（初めから選ぶ権限で上書きしない）
  const capsTouched = useRef(false);
  // 新規雇用で初めから選んでおく権限。アプリ全体で止めているものは除く（Q121）
  const settings = useLive<SettingsResponse>(!id && !from ? "/api/settings" : null, ["settings"]);
  const appCaps = settings.data?.values["access.capabilities"];
  const [defaults, setDefaults] = useState<Capability[]>();
  useEffect(() => {
    if (id || from || appCaps === undefined || defaults) return;
    const list = DEFAULT_CAPABILITIES.filter((c) => appCaps.split(",").includes(c));
    setDefaults(list);
    if (!capsTouched.current) setForm((f) => ({ ...f, capabilities: list }));
  }, [id, from, appCaps, defaults]);
  const [hints, setHints] = useState<LookSpec>();
  // 見た目を選ぶ画面を開いているとき、その始まりの見た目
  const [picking, setPicking] = useState<Appearance>();
  const [drafting, setDrafting] = useState(false);
  const [drafted, setDrafted] = useState(false);
  const [error, setError] = useState<string>();
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  // 「この見た目にする」で、見た目だけを先に保存した
  const [lookSaved, setLookSaved] = useState(false);
  const edit = Boolean(id);
  const t = target.data;

  // 編集・同じ設定で雇用は、元の社員の値で始める
  useEffect(() => {
    if (!t || ready) return;
    const usedByActive = (h: string) => org?.employees.some((x) => !x.dismissed && x.handle === h && x.id !== t.id);
    const orig = t.originalHandle ?? t.handle;
    setForm({
      departmentId: edit ? t.departmentId : (departmentId ?? null),
      name: edit ? t.name : "",
      kana: edit ? t.kana : "",
      handle: edit ? t.handle : usedByActive(orig) ? "" : orig,
      position: t.position === "manager" ? "manager" : "member",
      roleId: t.roleId,
      model: t.model,
      effort: t.effort,
      skill: t.skill,
      appearance: t.appearance,
      profile: t.profile,
      capabilities: t.capabilities,
      authorityNote: t.authorityNote,
    });
    setReady(true);
  }, [t, ready, edit, departmentId, org]);

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));
  const roleList = roles.data ?? [];
  const pos: Position = edit && t ? t.position : form.position;
  const choices = roleList.filter((r) => r.position === (pos === "manager" ? "manager" : pos));
  const role = roleList.find((r) => r.id === form.roleId);
  const pickRole = (rid: string) => {
    const r = roleList.find((x) => x.id === rid);
    setForm((f) => ({ ...f, roleId: rid, model: r?.model ?? f.model, effort: r?.effort ?? f.effort }));
  };
  // 新規雇用では、役割が未選択なら一覧の最初を選び、最初の一度だけモデルと effort レベルに役割の推奨値を入れる
  const seeded = useRef(false);
  useEffect(() => {
    if (edit || from || !ready || !roles.data) return;
    const r = form.roleId
      ? roles.data.find((x) => x.id === form.roleId)
      : roles.data.find((x) => x.position === form.position);
    if (!r) return;
    if (!form.roleId) setForm((f) => ({ ...f, roleId: r.id, model: r.model, effort: r.effort }));
    else if (!seeded.current) setForm((f) => ({ ...f, model: r.model, effort: r.effort }));
    seeded.current = true;
  }, [edit, from, ready, form.roleId, form.position, roles.data]);

  // 作成の下書き（Q106）。新規雇用（同じ設定で雇用を含む）だけで使い、編集では使わない
  const formDraft = useFormDraft<HireDraftData>("hire", {
    enabled: !edit,
    title: form.name,
    empty: !(
      form.name.trim() ||
      form.kana.trim() ||
      form.handle.trim() ||
      form.skill.trim() ||
      form.profile.trim() ||
      form.appearance ||
      form.authorityNote.trim() ||
      (capsTouched.current && form.capabilities.join() !== (defaults ?? []).join())
    ),
    data: () => ({ form, hints, drafted }),
    load: (d) => {
      const notes: string[] = [];
      const next: Form = { ...emptyForm(null, d.form?.position ?? "member"), ...d.form };
      if (next.departmentId && !depts.some((x) => x.id === next.departmentId)) {
        notes.push(
          `所属部署「${org?.departments.find((x) => x.id === next.departmentId)?.name ?? "（不明）"}」は解体されたため、未配属にしました。`,
        );
        next.departmentId = null;
      }
      if (next.roleId && roles.data && !roles.data.some((r) => r.id === next.roleId)) {
        notes.push("選んでいた役割は削除されたため、役割を選び直してください。");
        next.roleId = "";
      }
      // 前の版で残した下書きの見た目も読めるようにする
      next.appearance = readAppearance(next.appearance);
      seeded.current = true;
      capsTouched.current = true;
      setForm(next);
      setHints(d.hints && parseLookSpec(d.hints));
      setDrafted(Boolean(d.drafted));
      setReady(true);
      return notes;
    },
  });

  const handle = useHandleCheck(form.handle, edit ? id : undefined);
  const isCeo = pos === "ceo";
  const isAdvisor = pos === "advisor";
  const dept = org?.departments.find((d) => d.id === form.departmentId);
  const depts = (org?.departments ?? []).filter((d) => !d.dissolved);
  const deptBlock = (d: Department) =>
    form.position === "manager" ? (d.managerId ? "部長がいます" : undefined) : d.addBlock;

  const missing = [
    !form.appearance && "見た目を作ってください",
    !form.name.trim() && "名前を入力してください",
    !form.handle.trim() && "IDを入力してください",
    handle?.problem,
    !isCeo && !form.roleId && "役割を選んでください",
  ].filter(Boolean) as string[];

  // 相談役に雇用の案を頼み、名前・読み・ID・個別スキルに入れる。見た目の案は「おまかせで作る」で使う
  const draft = async () => {
    setDrafting(true);
    setError(undefined);
    try {
      const d = await call<HireDraft>("POST", "/api/drafts/hire", {
        profile: form.profile,
        roleId: form.roleId,
        position: form.position,
        departmentId: form.departmentId,
      });
      setForm((f) => ({ ...f, name: d.name, kana: d.kana, handle: d.handle, skill: d.skill }));
      setHints(d.look);
      setDrafted(true);
      formDraft.touch();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setDrafting(false);
    }
  };

  const submit = async () => {
    setBusy(true);
    setError(undefined);
    setStale(false);
    try {
      if (edit && t) {
        const body: EmployeeEditInput = {
          name: form.name,
          kana: form.kana,
          handle: form.handle,
          version: t.version,
          ...(form.appearance ? { appearance: form.appearance } : {}),
        };
        if (!isCeo) {
          Object.assign(body, { model: form.model, effort: form.effort, skill: form.skill });
          if (!isAdvisor && pos === "member") body.roleId = form.roleId;
          if (pos === "manager")
            Object.assign(body, { capabilities: form.capabilities, authorityNote: form.authorityNote });
          if (pos === "member") body.capabilities = form.capabilities;
        }
        await call("PATCH", `/api/employees/${t.id}`, body);
        if (onBack) onBack();
        else nav.replace({ kind: "person", id: t.id });
      } else {
        const body: HireInput = {
          departmentId: form.departmentId,
          name: form.name,
          kana: form.kana,
          handle: form.handle,
          position: form.position,
          roleId: form.roleId,
          model: form.model,
          effort: form.effort,
          skill: form.skill,
          appearance: form.appearance,
          profile: form.profile,
          capabilities: form.capabilities,
          ...(form.position === "manager" ? { authorityNote: form.authorityNote } : {}),
        };
        const created = await call<EmployeeDetail>("POST", "/api/employees", { ...body, draftId: formDraft.id });
        formDraft.finish();
        nav.replace({ kind: "person", id: created.id });
      }
    } catch (e) {
      setError(errorText(e));
      setStale(e instanceof ApiError && e.stale);
    } finally {
      setBusy(false);
    }
  };

  const setLook = (a: Appearance) => {
    set("appearance", a);
    setLookSaved(false);
    formDraft.touch();
  };
  // ほかの端末で先に変わっていたら、最新の値で編集し直す（読み終えてから入れ直す）
  const reread = async () => {
    await target.reload();
    setError(undefined);
    setStale(false);
    setReady(false);
  };
  // 見た目を選び終えた。編集では、その場で社員に保存する（まだ保存していない名前などは入力欄に残す）。
  // 新規雇用では社員がまだいないので、入力欄に入れて下書きに残す
  const pickLook = async (a: Appearance) => {
    if (edit && t) {
      setBusy(true);
      setError(undefined);
      setStale(false);
      try {
        const body: EmployeeEditInput = { appearance: a, version: t.version };
        await call("PATCH", `/api/employees/${t.id}`, body);
        // 続けて「保存する」を押せるように、新しい版を読む
        await target.reload();
      } catch (e) {
        setError(errorText(e));
        setStale(e instanceof ApiError && e.stale);
        return;
      } finally {
        setBusy(false);
      }
    }
    setLook(a);
    setLookSaved(edit);
    setPicking(undefined);
  };

  if (picking)
    return (
      <LookPicker
        start={picking}
        name={form.name}
        position={pos}
        busy={busy}
        error={error}
        onRetry={stale ? () => void reread() : undefined}
        onCancel={() => {
          setError(undefined);
          setPicking(undefined);
        }}
        onDone={(a) => void pickLook(a)}
      />
    );

  const title = edit ? `${t?.name ?? "社員"}を編集` : from ? "同じ設定で雇用" : "新規雇用";
  const sub = edit
    ? "名前とIDは過去の表示にも反映し、ほかの変更は次の実行から使います。"
    : "担当業務と人材像を書き、名前・ID・個別スキルを確認してから登録します。";

  return (
    <Sheet
      title={title}
      sub={sub}
      onClose={nav.close}
      onBack={onBack}
      wide
      footer={
        <>
          <span className="note-left" aria-live="polite">
            {savedText(formDraft) || missing[0] || (lookSaved ? "見た目を保存しました" : "")}
          </span>
          {!edit && (
            <button type="button" className="btn quiet" onClick={() => nav.open({ kind: "roles" })}>
              役割管理を開く
            </button>
          )}
          {!edit && <DraftSaveButton draft={formDraft} />}
          <button type="button" className="btn" onClick={onBack ?? nav.close}>
            キャンセル
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!ready || missing.length > 0 || busy}
            onClick={() => void submit()}
          >
            {edit ? "保存" : "この内容で雇用"}
          </button>
        </>
      }
    >
      <Notice text={error ?? target.error ?? roles.error} onRetry={stale ? () => void reread() : undefined} />
      {!edit && <DraftList draft={formDraft} />}
      {ready && (
        <div className="pf-split" onChangeCapture={formDraft.touch}>
          <LookPanel
            value={form.appearance}
            onChange={setLook}
            onPick={setPicking}
            position={pos}
            hints={hints}
            saves={edit}
          />
          <div className="pf-main">
            {!edit && (
              <Field
                label="所属部署"
                id="h-dept"
                help="進行中の部署には、部長が人員の追加を求めているときだけ配属できます。"
              >
                <select
                  id="h-dept"
                  value={form.departmentId ?? ""}
                  onChange={(e) => set("departmentId", e.target.value || null)}
                >
                  <option value="">未配属</option>
                  {depts.map((d) => {
                    const block = deptBlock(d);
                    return (
                      <option key={d.id} value={d.id} disabled={Boolean(block)}>
                        {d.name}
                        {block ? `（${block}）` : d.staffingOpen ? "（部長から人員の追加を求められています）" : ""}
                      </option>
                    );
                  })}
                </select>
              </Field>
            )}
            {!edit && !from && (
              <Field label="役職" id="h-pos">
                <select
                  id="h-pos"
                  value={form.position}
                  onChange={(e) => {
                    const p = e.target.value as "member" | "manager";
                    const mgmt = roleList.find((r) => r.id === "role_management");
                    setForm((f) => ({
                      ...f,
                      position: p,
                      roleId: p === "manager" ? "role_management" : "",
                      // 部長は役割「マネジメント」の推奨値にする（メンバーは役割を選び直したときに入る）
                      model: p === "manager" ? (mgmt?.model ?? f.model) : f.model,
                      effort: p === "manager" ? (mgmt?.effort ?? f.effort) : f.effort,
                      departmentId:
                        f.departmentId &&
                        depts.find((d) => d.id === f.departmentId && (p === "manager" ? d.managerId : d.addBlock))
                          ? null
                          : f.departmentId,
                    }));
                  }}
                >
                  <option value="member">メンバー</option>
                  <option value="manager">部長</option>
                </select>
              </Field>
            )}
            {!edit && (
              <div className="field">
                <label htmlFor="h-profile">担当業務と人材像</label>
                <div>
                  <textarea
                    id="h-profile"
                    value={form.profile}
                    placeholder="例：社内向けツールの動作テスト。合格条件に沿ってテスト項目を作り、結果を記録する。漏れのないテスト項目を作れる人。"
                    onChange={(e) => set("profile", e.target.value)}
                  />
                  <div className="draft-row">
                    <button
                      type="button"
                      className="btn sm"
                      disabled={!form.profile.trim() || !form.roleId || drafting}
                      onClick={() => void draft()}
                    >
                      {drafting ? "案を作っています…" : drafted ? "案を作り直す" : "案を作る"}
                    </button>
                    <span className="help-in" aria-live="polite">
                      {drafting
                        ? "相談役が案を作っています。数秒〜数十秒かかります。"
                        : drafted
                          ? "案を入れました。確認してから登録してください。"
                          : "相談役が名前・読み・ID・個別スキル・見た目の案を作ります。"}
                    </span>
                  </div>
                </div>
              </div>
            )}
            <Field label="名前" id="h-name" required>
              <input id="h-name" type="text" value={form.name} onChange={(e) => set("name", e.target.value)} />
            </Field>
            <Field label="読み" id="h-kana" optional help="社員台帳で名前の順に並べるときに使います。">
              <input id="h-kana" type="text" value={form.kana} onChange={(e) => set("kana", e.target.value)} />
            </Field>
            <div className="field">
              <label htmlFor="h-id">
                ID<span className="req">必須</span>
              </label>
              <div>
                <input
                  id="h-id"
                  type="text"
                  value={form.handle}
                  autoComplete="off"
                  onChange={(e) => set("handle", e.target.value.replace(/^@/, ""))}
                />
                <WithMore more="Messageでのメンションに使います。">
                  <div className="help-in">半角の英小文字・数字・「.」「-」が使えます。</div>
                </WithMore>
                {handle?.problem && form.handle && <div className="help-in bad">{handle.problem}</div>}
                {handle?.reuse && (
                  <div className="help-in strong-note">
                    @{handle.handle} は解雇済みの{handle.reuse.name}のIDです。使うと、{handle.reuse.name}のIDは @
                    {handle.reuse.newHandle} に変わります。
                  </div>
                )}
              </div>
            </div>
            {isCeo ? (
              <div className="field">
                <span className="lab">役職・役割</span>
                <div className="field-text">
                  CEO・経営
                  <div className="help-in">
                    CEOは人が担うため、モデルやスキルは設定しません。会社名は「設定 › 会社」で変更します。
                  </div>
                </div>
              </div>
            ) : (
              <>
                <div className="field">
                  <label htmlFor="h-role">役割</label>
                  <div>
                    <select
                      id="h-role"
                      value={form.roleId}
                      disabled={pos !== "member"}
                      onChange={(e) => pickRole(e.target.value)}
                    >
                      {pos !== "member" && role && <option value={role.id}>{role.name}</option>}
                      {pos === "member" &&
                        choices.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name}
                          </option>
                        ))}
                    </select>
                    <div className="help-in">
                      {pos === "member"
                        ? "役割は役割管理で作成したものから選びます。"
                        : `役職「${POSITION[pos]}」の役割は「${role?.name ?? ""}」に決まっています。`}
                      {role && `共通スキルは役割「${role.name}」の第${role.skillVersion}版を使います。`}
                    </div>
                  </div>
                </div>
                <div className="field">
                  <span className="lab">モデル・effort レベル</span>
                  <div>
                    <div className="inline">
                      <select
                        aria-label="モデル"
                        value={form.model ?? ""}
                        onChange={(e) => set("model", e.target.value || null)}
                      >
                        <option value="">設定の初期値</option>
                        {Object.entries(MODEL_LABEL).map(([k, v]) => (
                          <option key={k} value={k}>
                            {v}
                          </option>
                        ))}
                      </select>
                      <select
                        aria-label="effort レベル"
                        value={form.effort ?? ""}
                        onChange={(e) => set("effort", e.target.value || null)}
                      >
                        <option value="">effort レベル 設定の初期値</option>
                        {Object.entries(EFFORT_LABEL).map(([k, v]) => (
                          <option key={k} value={k}>
                            effort レベル {v}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="help-in">
                      {role?.model ? `役割「${role.name}」の推奨は ${modelText(role)} です。` : ""}
                      上位のモデルや高い effort レベルほど、使用量が増えます。
                    </div>
                  </div>
                </div>
                <Field
                  label="個別スキル"
                  id="h-skill"
                  optional={pos === "manager"}
                  help="この社員だけの得意なこと・重点・注意点を書きます。"
                  more="仕事のときは、役割の共通スキルの後に渡します。"
                >
                  <textarea
                    id="h-skill"
                    className="mono"
                    value={form.skill}
                    onChange={(e) => set("skill", e.target.value)}
                  />
                </Field>
                {(pos === "manager" || pos === "member") && (
                  <AuthorityFields
                    manager={pos === "manager"}
                    departmentId={form.departmentId}
                    previousId={edit ? undefined : dept?.previousManagerId}
                    value={form.capabilities}
                    note={form.authorityNote}
                    onChange={(capabilities, authorityNote) => {
                      capsTouched.current = true;
                      setForm((f) => ({ ...f, capabilities, authorityNote }));
                    }}
                  />
                )}
              </>
            )}
          </div>
        </div>
      )}
    </Sheet>
  );
}

const SOURCE_LABEL = { role: "役割", employee: "社員", project: "プロジェクト" } as const;

/** 実際に使える権限と出どころの一覧（Q110） */
export function EffectiveList({ list }: { list: EffectiveCapability[] }) {
  if (!list.length) return <span className="muted">ファイルの読み書きだけ</span>;
  return (
    <ul className="plain">
      {list.map((c) => (
        <li key={c.capability}>
          {capabilityLabel(c.capability)}
          <span className="muted small">（{c.from.map((f) => SOURCE_LABEL[f]).join("・")}）</span>
        </li>
      ))}
    </ul>
  );
}

/** 役割から付いたスキル・プラグイン・MCP。この社員だけ外せる（Q125） */
function RoleTools({ e }: { e: EmployeeDetail }) {
  const roles = useRoles();
  const tools = roles.data?.find((r) => r.id === e.roleId)?.tools ?? [];
  return (
    <>
      <dt>役割の道具</dt>
      <dd>
        <RoleToolsOff e={e} roleTools={tools} />
      </dd>
    </>
  );
}

/** 社員の権限と、実際に使える権限。配属中でも社員の権限は変えられる（Q110） */
export function OwnCapabilities({ e }: { e: EmployeeDetail }) {
  const [draft, setDraft] = useState<{ range: Capability[]; note: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const save = async () => {
    if (!draft) return;
    setBusy(true);
    setError(undefined);
    try {
      await call("PATCH", `/api/employees/${e.id}`, {
        capabilities: draft.range,
        ...(e.position === "manager" ? { authorityNote: draft.note } : {}),
        version: e.version,
      });
      setDraft(undefined);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <dt>社員の権限</dt>
      <dd>
        {draft ? (
          <div className="edit-block">
            <AuthorityFields
              inline
              manager={e.position === "manager"}
              departmentId={e.departmentId}
              value={draft.range}
              note={draft.note}
              onChange={(range, note) => setDraft({ range, note })}
            />
            <Notice text={error} />
            <div className="row-end">
              <button type="button" className="btn" onClick={() => setDraft(undefined)}>
                キャンセル
              </button>
              <button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>
                保存
              </button>
            </div>
          </div>
        ) : (
          <>
            <div>{capabilitiesLabel(e.capabilities)}</div>
            {e.authorityNote && <div className="muted small pre">{e.authorityNote}</div>}
            {!e.dismissed && (
              <div>
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => setDraft({ range: e.capabilities, note: e.authorityNote })}
                >
                  社員の権限を変える
                </button>
              </div>
            )}
          </>
        )}
      </dd>
      <dt>実際に使える権限</dt>
      <dd>
        <EffectiveList list={e.effective} />
        <WithMore more="役割の道具、社員の権限、プロジェクトの権限（申請で足したもの）を合わせ、アプリ全体で止めているものを除いています。">
          <div className="muted small">役割・社員・プロジェクトの権限を合わせたものです。</div>
        </WithMore>
      </dd>
    </>
  );
}

/** 社員の権限：その社員だけが常に持つ権限。部長は、何をしてよいかを書いた文章からAIに案を作らせることもできる */
export function AuthorityFields({
  inline,
  manager,
  departmentId,
  previousId,
  value,
  note,
  onChange,
}: {
  /** 社員の詳細の中で直すとき（見出しは外の「社員の権限」を使う） */
  inline?: boolean;
  manager: boolean;
  departmentId?: string | null;
  /** 部長がいない部署に部長を雇用するときの、前の部長 */
  previousId?: string;
  value: Capability[];
  note: string;
  onChange(range: Capability[], note: string): void;
}) {
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState<string>();
  const [error, setError] = useState<string>();
  // 方法(1)：文章からAIが権限の案を作る。CEOが確かめて確定する
  const draft = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const d = await call<AuthorityDraft>("POST", "/api/drafts/authority", { text: note, departmentId });
      onChange(d.capabilities, note);
      setReason(d.reason);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const checks = (
    <>
      <CapabilityChecks value={value} onChange={(next) => onChange(next, note)} />
      <div className="help-in">どの部署・プロジェクトでも使えます。異動してもついていきます。</div>
      {manager && <MatchPrevious previousId={previousId} value={value} onChange={(next) => onChange(next, note)} />}
    </>
  );
  return (
    <>
      {manager && (
        <div className="field">
          <label htmlFor="h-authority">
            権限の説明<span className="req">任意</span>
          </label>
          <div>
            <textarea
              id="h-authority"
              value={note}
              placeholder="例：調べもののためのWeb検索は部長の判断で進めてよい。"
              onChange={(e) => onChange(value, e.target.value)}
            />
            <div className="draft-row">
              <button type="button" className="btn sm" disabled={!note.trim() || busy} onClick={() => void draft()}>
                {busy ? "案を作っています…" : "文章から権限の案を作る"}
              </button>
              <span className="help-in" aria-live="polite">
                {error ? (
                  <span className="bad">{error}</span>
                ) : (
                  (reason ?? "何をしてよいかを書くと、相談役が下の項目の案を作ります。")
                )}
              </span>
            </div>
          </div>
        </div>
      )}
      {inline ? (
        <div className="own-caps">{checks}</div>
      ) : (
        <div className="field">
          <span className="lab">社員の権限</span>
          <div>{checks}</div>
        </div>
      )}
    </>
  );
}

/** IDが使えるかを確かめる（解雇済みの社員のIDを使うときは付け替え先を示す） */
function useHandleCheck(handle: string, self?: string) {
  const [res, setRes] = useState<{ q: string; r: HandleCheck }>();
  const q = useMemo(() => handle.trim(), [handle]);
  useEffect(() => {
    if (!q) {
      setRes(undefined);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ handle: q, ...(self ? { self } : {}) });
      call<HandleCheck>("GET", `/api/handles/check?${params}`)
        .then((r) => live && setRes({ q, r }))
        .catch(() => undefined);
    }, 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q, self]);
  return res?.q === q ? res.r : undefined;
}

import {
  ROLE_SAMPLES,
  ROLE_SKILL_GUIDE,
  ROLE_SKILL_TEMPLATE,
  type Role,
  type RoleDetail,
  type RoleSample,
  type ToolCapability,
} from "@aidc/shared";
import { useState } from "react";
import { ApiError, call, errorText, useLive } from "./api.ts";
import { OffChecks, onlyTools, ToolChecks } from "./ClaudeTools.tsx";
import { useApp } from "./context.tsx";
import { capabilityLabel, EFFORT_LABEL, MODEL_LABEL, modelText, POSITION, when } from "./labels.ts";
import { peopleHead, SideItem, SideList } from "./People.tsx";
import { useRoles } from "./Personnel.tsx";
import { Field } from "./Projects.tsx";
import { Icon, MoreMenu, Notice, SectionHead, Sheet, WithMore } from "./ui.tsx";

// 人事 › 役割：役割ごとに共通スキル（版を管理）と推奨モデルを持つ（要件「人事 › 役割」「共通スキルと個別スキル」）
//
// 役割は流れ（仕事の進め方）から独立させる（CEOの決定 2026-12-15、docs/proposals/parallel-development.md 3-1・4-6-4）。
// 共通スキルには「その人が何をできるか」を書き、どの順番で誰に任せるかは部長が計画で決める。
// 画面の説明とひな形も、特定の進め方を前提にしない書き方を促す（文言は @aidc/shared の roles.ts。相談役の案と共有する）。

export function RolesSheet({ id, onBack }: { id?: string; onBack?: () => void }) {
  const { nav } = useApp();
  const roles = useRoles();
  const list = roles.data ?? [];
  const [sel, setSel] = useState<string | undefined>(id);
  const current = list.find((r) => r.id === sel) ?? list.find((r) => !r.fixed) ?? list[0];
  const item = (r: Role) => (
    <SideItem
      key={r.id}
      name={r.name}
      count={r.employeeIds.length}
      on={r.id === current?.id}
      onClick={() => setSel(r.id)}
    />
  );
  return (
    <Sheet
      {...peopleHead("roles")}
      onClose={nav.close}
      onBack={onBack}
      wide
      side={{
        nav: (
          <SideList label="役割">
            <div>{list.filter((r) => !r.fixed).map(item)}</div>
            <div>{list.filter((r) => r.fixed).map(item)}</div>
            <div>
              <SideItem name="役割を作成" icon={<Icon name="plus" />} onClick={() => nav.open({ kind: "role-edit" })} />
            </div>
          </SideList>
        ),
      }}
    >
      <Notice text={roles.error} />
      {current && <RoleDetailView key={current.id} id={current.id} />}
    </Sheet>
  );
}

function RoleDetailView({ id }: { id: string }) {
  const { org, nav } = useApp();
  const r = useLive<RoleDetail>(`/api/roles/${id}`, ["org"]);
  const [ask, setAsk] = useState(false);
  const [versions, setVersions] = useState(false);
  const [error, setError] = useState<string>();
  const role = r.data;
  if (!role) return <Notice text={r.error} />;
  const users = (org?.employees ?? []).filter((e) => role.employeeIds.includes(e.id));
  const del = async () => {
    try {
      await call("DELETE", `/api/roles/${role.id}`, { version: role.version });
      setAsk(false);
    } catch (e) {
      setError(errorText(e));
    }
  };
  if (versions)
    return (
      <>
        <button type="button" className="link tool-back" onClick={() => setVersions(false)}>
          <Icon name="back" />
          {role.name}に戻る
        </button>
        <section className="section">
          <h3>共通スキルの版</h3>
          <table className="t">
            <thead>
              <tr>
                <th>版</th>
                <th>日時</th>
                <th>作成</th>
              </tr>
            </thead>
            <tbody>
              {role.versions.map((v) => (
                <tr key={v.version}>
                  <td className="num">第{v.version}版</td>
                  <td className="nowrap">{when(v.createdAt)}</td>
                  <td>{v.authorName}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </>
    );
  return (
    <>
      <Notice text={error} />
      <section className="section">
        <div className="sec-bar">
          <h3>{role.name}</h3>
          {role.position !== "ceo" && (
            <button type="button" className="btn sm" onClick={() => nav.open({ kind: "role-edit", id: role.id })}>
              編集
            </button>
          )}
          {!role.fixed && (
            <MoreMenu
              items={[{ label: "削除", danger: true, block: role.deleteBlock, onSelect: () => setAsk(true) }]}
            />
          )}
        </div>
        {ask && (
          <div className="confirm-bar" role="alert">
            <span className="confirm-text">役割「{role.name}」を削除します。過去の記録の役割名は残ります。</span>
            <button type="button" className="btn sm" onClick={() => setAsk(false)}>
              キャンセル
            </button>
            <button type="button" className="btn sm danger-fill" onClick={() => void del()}>
              削除する
            </button>
          </div>
        )}
        <dl className="kv stack">
          <dt>役職</dt>
          <dd>{POSITION[role.position]}</dd>
          {role.position !== "ceo" && (
            <>
              <dt>推奨モデル</dt>
              <dd>{role.model ? modelText(role) : "会社全体の既定"}</dd>
            </>
          )}
          {(role.position === "manager" || role.position === "member") && (
            <>
              <dt>MCP</dt>
              <dd>
                {role.tools.length ? role.tools.map(capabilityLabel).join("、") : <span className="muted">なし</span>}
              </dd>
              {role.toolsOff.length > 0 && (
                <>
                  <dt>使わせないもの</dt>
                  <dd>{role.toolsOff.map(capabilityLabel).join("、")}</dd>
                </>
              )}
            </>
          )}
          <dt>社員</dt>
          <dd>
            {users.length === 0 ? (
              <span className="muted">いません</span>
            ) : (
              <span className="people-links">
                {users.map((e) => (
                  <button
                    key={e.id}
                    type="button"
                    className="link"
                    onClick={() => nav.open({ kind: "person", id: e.id })}
                  >
                    {e.name}
                  </button>
                ))}
              </span>
            )}
          </dd>
        </dl>
      </section>
      {role.position !== "ceo" && (
        <section className="section">
          <div className="mhead">
            <SectionHead
              title="共通スキル"
              note={`第${role.skillVersion}版（${when(role.updatedAt)} 更新）`}
              more="変更すると版が上がり、この役割の社員の次の仕事から使います。"
            />
            {role.versions.length > 1 && (
              <button type="button" className="btn sm" onClick={() => setVersions(true)}>
                版の一覧を開く
              </button>
            )}
          </div>
          <div className="skillbox pre">{role.skill}</div>
        </section>
      )}
    </>
  );
}

export function RoleForm({ id, onBack }: { id?: string; onBack?: () => void }) {
  const { nav } = useApp();
  const r = useLive<RoleDetail>(id ? `/api/roles/${id}` : null, []);
  const [form, setForm] = useState<{
    name: string;
    model: string;
    effort: string;
    skill: string;
    tools: ToolCapability[];
    toolsOff: ToolCapability[];
  }>();
  const [error, setError] = useState<string>();
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sample, setSample] = useState<RoleSample>();
  const role = r.data;
  const v =
    form ??
    (id
      ? role && {
          name: role.name,
          model: role.model ?? "",
          effort: role.effort ?? "",
          skill: role.skill,
          tools: role.tools,
          toolsOff: role.toolsOff,
        }
      : { name: "", model: "sonnet", effort: "medium", skill: ROLE_SKILL_TEMPLATE, tools: [], toolsOff: [] });
  const set = (k: "name" | "model" | "effort" | "skill", val: string) => v && setForm({ ...v, [k]: val });
  const save = async () => {
    if (!v) return;
    setBusy(true);
    setError(undefined);
    setStale(false);
    const body = {
      name: v.name,
      model: v.model || null,
      effort: v.effort || null,
      skill: v.skill,
      tools: v.tools,
      toolsOff: v.toolsOff,
    };
    try {
      if (role) {
        await call("PATCH", `/api/roles/${role.id}`, { ...body, version: role.version });
        nav.replace({ kind: "roles", id: role.id });
      } else {
        const created = await call<RoleDetail>("POST", "/api/roles", body);
        nav.replace({ kind: "roles", id: created.id });
      }
    } catch (e) {
      setError(errorText(e));
      setStale(e instanceof ApiError && e.stale);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      title={role ? `役割「${role.name}」を編集` : "役割を作成"}
      sub={
        role
          ? `共通スキル 第${role.skillVersion}版。共通スキルを変えて保存すると版が上がります。`
          : "作成できるのはメンバーの役割です。"
      }
      onClose={nav.close}
      onBack={onBack}
      wide
      footer={
        <>
          <button type="button" className="btn" onClick={onBack ?? nav.close}>
            キャンセル
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!v?.name.trim() || !v.skill.trim() || busy}
            onClick={() => void save()}
          >
            保存
          </button>
        </>
      }
    >
      <Notice
        text={error ?? r.error}
        onRetry={
          stale
            ? () => {
                setForm(undefined);
                setError(undefined);
                setStale(false);
                void r.reload();
              }
            : undefined
        }
      />
      <div className="grouped">
        {v && (
          <>
            {!id && (
              <Field
                label="見本"
                id="ro-sample"
                help={
                  sample
                    ? `${sample.note}。役に立つ権限は、${sample.capabilities.map(capabilityLabel).join("、")}です。`
                    : "選ぶと、役割名と共通スキルに見本の文が入ります。"
                }
                more="入った文は、保存の前に書き換えられます。権限は、社員ごとに付与します。"
              >
                <select
                  id="ro-sample"
                  value={sample?.name ?? ""}
                  onChange={(e) => {
                    const x = ROLE_SAMPLES.find((y) => y.name === e.target.value);
                    setSample(x);
                    setForm({ ...v, name: x?.name ?? "", skill: x?.skill ?? ROLE_SKILL_TEMPLATE });
                  }}
                >
                  <option value="">使わない</option>
                  {ROLE_SAMPLES.map((x) => (
                    <option key={x.name} value={x.name}>
                      {x.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <Field label="役割名" id="ro-name" required>
              <input
                id="ro-name"
                type="text"
                value={v.name}
                placeholder="例：翻訳"
                disabled={role?.fixed}
                onChange={(e) => set("name", e.target.value)}
              />
            </Field>
            <div className="field">
              <span className="lab">役職</span>
              <div className="field-text">{POSITION[role?.position ?? "member"]}</div>
            </div>
            <div className="field">
              <span className="lab">推奨モデル</span>
              <div>
                <div className="inline">
                  <select aria-label="推奨モデル" value={v.model} onChange={(e) => set("model", e.target.value)}>
                    <option value="">会社全体の既定</option>
                    {Object.entries(MODEL_LABEL).map(([k, l]) => (
                      <option key={k} value={k}>
                        {l}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="推奨の effort レベル"
                    value={v.effort}
                    onChange={(e) => set("effort", e.target.value)}
                  >
                    <option value="">effort レベル：会社全体の既定</option>
                    {Object.entries(EFFORT_LABEL).map(([k, l]) => (
                      <option key={k} value={k}>
                        effort レベル：{l}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="help-in">雇用でこの役割を選んだときに入ります。</div>
              </div>
            </div>
            {(role?.position ?? "member") !== "ceo" && role?.position !== "advisor" && (
              <>
                <div className="field">
                  <span className="lab">スキル・プラグイン</span>
                  <div>
                    <OffChecks value={v.toolsOff} onChange={(toolsOff) => setForm({ ...v, toolsOff })} />
                    <div className="help-in">初めから全員が使えます。この役割に使わせないものを外します。</div>
                  </div>
                </div>
                <div className="field">
                  <span className="lab">MCP</span>
                  <div>
                    <ul className="cap-list compact">
                      <ToolChecks
                        title="この役割の社員に付与するもの"
                        value={v.tools}
                        onChange={(next) => setForm({ ...v, tools: onlyTools(next) })}
                      />
                    </ul>
                    <WithMore more="社員ごとに外すことも、足すこともできます（社員の詳細）。">
                      <div className="help-in">この役割の社員全員が、次の仕事から使えます。</div>
                    </WithMore>
                  </div>
                </div>
              </>
            )}
            <Field
              label="共通スキル"
              id="ro-skill"
              required
              help="この役割の人が何をできるかを書きます。"
              more={ROLE_SKILL_GUIDE}
            >
              <textarea
                id="ro-skill"
                className="mono tall"
                value={v.skill}
                onChange={(e) => set("skill", e.target.value)}
              />
            </Field>
          </>
        )}
      </div>
    </Sheet>
  );
}

import {
  type CeoRequest,
  type ClaudeTool,
  type DecisionInput,
  type Org,
  type Role,
  TOOL_INSTALL_STATUS_LABEL,
  TOOL_KIND_LABEL,
  type ToolAudience,
  type ToolInstall,
  type ToolKind,
  type ToolParts,
  toolCapability,
} from "@aidc/shared";
import { type ReactNode, useState } from "react";
import { ApiError, call, errorText, useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { personName, when } from "./labels.ts";
import { useRoles } from "./Personnel.tsx";
import { isPhone } from "./phone.ts";
import { ActionButtons, ActionPlace, Icon, Notice, RadioList, SectionHead, useNeedText } from "./ui.tsx";

// 社員が作った・見つけたスキル・プラグイン・MCP（要件 Q139）：受信箱の「導入の確認」「使う人の決定」と、
// 設定 › ツールの一覧の「開く」で開く画面（使う人・削除・記録。CEO が自分で入れたものも同じ画面。Q125）

type Audience = NonNullable<DecisionInput["audience"]>;
type Decide = (input: Omit<DecisionInput, "version">) => Promise<void>;

export const useToolInstalls = () => useLive<ToolInstall[]>("/api/tool-installs", ["settings", "inbox"]);

const partsText = (p: ToolParts) => {
  const list = [
    `スキル ${p.skills}`,
    `MCP ${p.mcp}`,
    `フック ${p.hooks}`,
    ...(p.commands ? [`コマンド ${p.commands}`] : []),
    ...(p.agents ? [`サブエージェント ${p.agents}`] : []),
    ...p.others,
  ];
  return `${list.join("、")}（全${p.files}ファイル、うちプログラム ${p.programs}）`;
};

const versionText = (t: ToolInstall) => (t.version ? t.version : t.kind === "mcp" ? "提供元が管理" : "番号なし");

/** 前の版から変わったファイル */
function Changes({ t }: { t: ToolInstall }) {
  const c = t.changes;
  if (!c) return null;
  const lines = [
    ...c.changed.map((f) => `変更：${f}`),
    ...c.added.map((f) => `追加：${f}`),
    ...c.removed.map((f) => `削除：${f}`),
  ];
  return (
    <>
      <dt>{t.previousVersion ? `${t.previousVersion} からの変更` : "変わった所"}</dt>
      <dd className="pre">{lines.length ? lines.join("\n") : "ファイルの変更はありません"}</dd>
    </>
  );
}

/** AIDC が自分で調べた中身 */
function Inspected({ t }: { t: ToolInstall }) {
  return (
    <dl className="ask-fields">
      <dt>{t.kind === "skill" ? "置き場" : "入手元"}</dt>
      <dd>
        {t.source}
        {t.capability.startsWith("skill:") && "（あなたが自分で入れたスキルと同じ場所）"}
      </dd>
      <dt>版</dt>
      <dd>{versionText(t)}</dd>
      {t.kind !== "mcp" && (
        <>
          <dt>入っているもの</dt>
          <dd>{partsText(t.parts)}</dd>
        </>
      )}
      <dt>サンドボックスの外</dt>
      <dd>{t.outside.length ? `${t.outside.join("、")} が、あなたと同じ権限で動きます` : "動くものはありません"}</dd>
      {t.capability.startsWith("skill:") && (
        <>
          <dt>普段の Claude Code</dt>
          <dd>使えます（AIDC の道具の名前は含まれていません）</dd>
        </>
      )}
      <Changes t={t} />
    </dl>
  );
}

/** 社員が書いた、導入の前に調べたこと */
function Research({ t }: { t: ToolInstall }) {
  const r = t.research;
  if (!r) return null;
  return (
    <dl className="ask-fields">
      {t.kind === "skill" ? (
        r.trial && (
          <>
            <dt>下書きの確認</dt>
            <dd>{r.trial}</dd>
          </>
        )
      ) : (
        <>
          <dt>作った人</dt>
          <dd>{r.author}</dd>
        </>
      )}
      <dt>通信先</dt>
      <dd>{r.network}</dd>
      <dt>ログイン</dt>
      <dd>{r.login}</dd>
      <dt>費用</dt>
      <dd>{r.cost}</dd>
      <dt>ほかの候補</dt>
      <dd>{r.alternatives}</dd>
      <dt>読んで分かったこと</dt>
      <dd>{r.risks}</dd>
    </dl>
  );
}

/** 受信箱の「導入の確認」 */
export function InstallCard({
  request,
  t,
  compact,
  busy,
  comment,
  setComment,
  decide,
  slot,
}: {
  request: CeoRequest;
  t: ToolInstall;
  compact?: boolean;
  busy: boolean;
  comment: string;
  setComment(v: string): void;
  decide: Decide;
  slot?: HTMLElement | null;
}) {
  const { org } = useApp();
  const back = useNeedText(comment, "却下の理由を、コメントに書いてください。");
  const [asked, setAsked] = useState<"approve" | "return">();
  const open = request.status === "open";
  const pcOnly = isPhone();
  return (
    <>
      <dl className="ask-fields">
        <dt>何に使うか</dt>
        <dd>{t.research?.purpose}</dd>
      </dl>
      {(open || !compact) && (
        <>
          <h4 className="sub-h">AIDC が調べた中身</h4>
          <Inspected t={t} />
          <h4 className="sub-h">社員が調べたこと</h4>
          <Research t={t} />
        </>
      )}
      {open && (
        <>
          {t.outside.length > 0 && (
            <p className="op-warn">
              サンドボックスの外で動くものは、この Mac
              のファイルと通信に、制限なく届きます。入手元と中身を確認してから許可してください。
            </p>
          )}
          <p className="ask-note">
            許可すると、あなたの Claude Code にも入ります。社員で使えるのは、初めは確認する
            {personName(org, t.testerId)} だけです。確認の結果が届いたら、使う人を決めます。
          </p>
          {pcOnly && <p className="ask-note">導入の許可は、PC で行います。却下はここでもできます。</p>}
          <ActionPlace slot={slot}>
            <textarea
              ref={back.ref}
              className="ask-input"
              aria-label="コメント（却下するときは理由）"
              placeholder="コメント（却下するときは理由を書きます）"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
            />
            {back.note}
            <ActionButtons slot={slot}>
              <button
                type="button"
                className="btn primary"
                disabled={busy || pcOnly}
                onClick={() => {
                  setAsked("approve");
                  void decide({ decision: "approve", comment });
                }}
              >
                {busy && asked === "approve" ? "導入中…" : "導入を許可"}
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={back.press(() => {
                  setAsked("return");
                  return decide({ decision: "return", comment });
                })}
              >
                却下
              </button>
            </ActionButtons>
          </ActionPlace>
        </>
      )}
    </>
  );
}

function ReportFields({ t }: { t: ToolInstall }) {
  const { org } = useApp();
  const r = t.report;
  if (!r) return null;
  return (
    <dl className="ask-fields">
      <dt>確認した社員</dt>
      <dd>
        {personName(org, t.testerId)}
        {t.testerId === t.requestedBy ? "（導入した社員と同じ）" : "（導入した社員とは別）"}
      </dd>
      <dt>結果</dt>
      <dd>
        {r.result === "ok" ? "問題なし" : "問題あり"}
        {r.outcome && `。${r.outcome}`}
      </dd>
      <dt>試した仕事</dt>
      <dd>{r.tried}</dd>
      <dt>困った点</dt>
      <dd>{r.problems}</dd>
      {r.standalone && (
        <>
          <dt>AIDC の外での確認</dt>
          <dd>{r.standalone}</dd>
        </>
      )}
    </dl>
  );
}

type Pick = { to: Audience["to"] | "none" | ""; employees: string[]; roles: string[] };
const toAudience = (p: Pick): Audience | undefined =>
  p.to === "project" || p.to === "all"
    ? { to: p.to }
    : p.to === "pick"
      ? { to: "pick", employees: p.employees, roles: p.roles }
      : undefined;
const ready = (p: Pick) => (p.to === "pick" ? p.employees.length + p.roles.length > 0 : p.to !== "");

/** 使う人を選ぶ。問題ありの報告のときは、削除だけを選べる */
function AudiencePicker({
  value,
  onChange,
  ng,
  ended,
  remove,
}: {
  value: Pick;
  onChange(v: Pick): void;
  ng?: boolean;
  /** 導入したプロジェクトがない・終わったため、そのプロジェクトの社員を選べない */
  ended?: boolean;
  remove?: boolean;
}) {
  const { org } = useApp();
  const roles = useRoles();
  const people = (org?.employees ?? []).filter(
    (e) => !e.dismissed && (e.position === "manager" || e.position === "member"),
  );
  const flip = (list: string[], id: string, on: boolean) => (on ? [...list, id] : list.filter((x) => x !== id));
  const row = (key: "employees" | "roles", id: string, label: string) => (
    <label key={id} className="cap-row">
      <input
        type="checkbox"
        className="chk"
        checked={value[key].includes(id)}
        onChange={(e) => onChange({ ...value, [key]: flip(value[key], id, e.target.checked) })}
      />
      <span>{label}</span>
    </label>
  );
  const pick = (
    <fieldset className="audience-pick" aria-label="社員と役割">
      {(roles.data ?? [])
        .filter((r: Role) => r.position === "manager" || r.position === "member")
        .map((r) => row("roles", r.id, `役割「${r.name}」（${r.employeeIds.length}人）`))}
      {people.map((e) => row("employees", e.id, e.name))}
    </fieldset>
  );
  return (
    <div className="audience">
      <RadioList
        label="使う人"
        options={[
          ...(ended
            ? []
            : [
                {
                  value: "project" as const,
                  label: "このプロジェクトの社員",
                  note: "プロジェクトが終わると、使えなくなります",
                  disabled: ng,
                },
              ]),
          {
            value: "pick",
            label: "選んだ社員・役割",
            note: "ほかのプロジェクトでも使えます",
            disabled: ng,
            more: pick,
          },
          { value: "all", label: "全員", note: "あとから入る社員も使えます", disabled: ng },
          ...(remove
            ? [{ value: "none" as const, label: "使わずに削除", note: "この Mac から削除します。記録は残ります" }]
            : []),
        ]}
        value={value.to}
        onChange={(to) => onChange({ ...value, to })}
      />
    </div>
  );
}

/** 受信箱の「使う人の決定」 */
export function UseCard({
  request,
  t,
  busy,
  comment,
  setComment,
  decide,
  slot,
}: {
  request: CeoRequest;
  t: ToolInstall;
  busy: boolean;
  comment: string;
  setComment(v: string): void;
  decide: Decide;
  slot?: HTMLElement | null;
}) {
  const ng = t.report?.result !== "ok";
  const [pick, setPick] = useState<Pick>({ to: ng ? "" : "project", employees: [], roles: [] });
  const back = useNeedText(comment, "やり直してほしい点を、コメントに書いてください。");
  const pcOnly = isPhone();
  return (
    <>
      <ReportFields t={t} />
      {request.status === "open" && (
        <>
          {pcOnly ? (
            <p className="ask-note">使う人の決定と削除は、PC で行います。やり直しはここでも頼めます。</p>
          ) : (
            <>
              {ng && (
                <p className="ask-note">問題が見つかったため、使う人は選べません。やり直しを頼むか、削除します。</p>
              )}
              <AudiencePicker value={pick} onChange={setPick} ng={ng} remove />
            </>
          )}
          <ActionPlace slot={slot}>
            <textarea
              ref={back.ref}
              className="ask-input"
              aria-label="コメント（やり直しを頼むときは理由）"
              placeholder="コメント（やり直しを頼むときは理由を書きます）"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
            />
            {back.note}
            <ActionButtons slot={slot}>
              {!pcOnly && (
                <button
                  type="button"
                  className={pick.to === "none" ? "btn danger-fill" : "btn primary"}
                  disabled={busy || !ready(pick)}
                  onClick={() =>
                    void decide(
                      pick.to === "none"
                        ? { decision: "discard", comment }
                        : { decision: "approve", comment, audience: toAudience(pick) },
                    )
                  }
                >
                  {pick.to === "none" ? (busy ? "削除中…" : "削除") : "決定"}
                </button>
              )}
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={back.press(() => decide({ decision: "return", comment }))}
              >
                やり直しを頼む
              </button>
            </ActionButtons>
          </ActionPlace>
        </>
      )}
    </>
  );
}

// ── 設定 › ツール ─────────────────────────────────

/** 使う人を一言で。t は社員が導入したもの（CEO が自分で入れたものは undefined）、users はいまの使う人 */
export function usersText(
  t: ToolInstall | undefined,
  users: { audience: ToolAudience; except: string[] } | undefined,
  org: Org | undefined,
  roles: Role[],
): string {
  if (t && (t.status === "removed" || t.status === "held")) return "なし";
  if (t && t.status !== "using") return `${personName(org, t.testerId)} だけ`;
  const a = users?.audience ?? t?.audience;
  if (!a) return "なし";
  const who = a.all
    ? "全員"
    : [
        ...(a.runs.length ? [`「${t?.projectTitle ?? ""}」の社員`] : []),
        ...a.roles.flatMap((id) => {
          const r = roles.find((x) => x.id === id);
          return r ? [`役割「${r.name}」`] : [];
        }),
        ...a.employees.map((id) => personName(org, id)),
      ].join("、");
  if (!who) return "なし";
  return users?.except.length ? `${who}（${users.except.map((id) => personName(org, id)).join("、")} を除く）` : who;
}

/** 前の画面に戻る */
export const Back = ({ to, onClick }: { to: string; onClick(): void }) => (
  <button type="button" className="link tool-back" onClick={onClick}>
    <Icon name="back" />
    {to}に戻る
  </button>
);

/** 削除済みの記録。この Mac にはもうないもの */
export function RemovedTools({
  kind,
  list,
  onOpen,
}: {
  kind: ToolKind;
  list: ToolInstall[];
  onOpen(id: string): void;
}) {
  const { org } = useApp();
  return (
    <section className="section" aria-labelledby="removed-h">
      <SectionHead
        id="removed-h"
        title={`削除済みの${TOOL_KIND_LABEL[kind]}`}
        note="この Mac にはもうありません。だれが導入し、どう確かめたかの記録だけが残っています。"
      />
      <div className="table-scroll">
        <table className="t installs-t">
          <thead>
            <tr>
              <th>名前</th>
              <th>導入した人</th>
              <th>削除</th>
              <th aria-label="操作" />
            </tr>
          </thead>
          <tbody>
            {list.map((x) => (
              <tr key={x.id}>
                <td>
                  <b className="strong">{x.name}</b>
                  {x.version && <div className="muted small">{x.version}</div>}
                </td>
                <td>{personName(org, x.requestedBy)}</td>
                <td>
                  {when(x.removedAt)}
                  {x.note && <div className="muted small">{x.note}</div>}
                </td>
                <td>
                  <button type="button" className="btn sm" aria-label={`${x.name}を開く`} onClick={() => onOpen(x.id)}>
                    開く
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** 1件の詳細。入れた人にかかわらず同じ画面で使う人を決める。記録と削除は、社員が導入したものだけにある */
export function ToolDetail({
  t,
  tool,
  off,
  rules,
  onChanged,
  onRemoved,
}: {
  /** 社員が導入したものの記録 */
  t?: ToolInstall;
  /** 一覧にあるもの（削除済みなら undefined） */
  tool?: ClaudeTool;
  /** 会社全体で使わせていない */
  off: boolean;
  /** MCP の許可ルール */
  rules?: ReactNode;
  onChanged(): void;
  /** 削除したあと（一覧に戻る） */
  onRemoved?(): void;
}) {
  const { org } = useApp();
  const roles = useRoles().data ?? [];
  const kind = tool?.kind ?? t?.kind ?? "skill";
  const name = tool?.name ?? t?.name ?? "";
  const a = tool?.audience ?? t?.audience;
  const using = !t || t.status === "using";
  const from = (): Pick =>
    !using || !a
      ? { to: "", employees: [], roles: [] }
      : {
          to: a.all ? "all" : a.runs.length ? "project" : a.employees.length + a.roles.length ? "pick" : "",
          employees: a.employees,
          roles: a.roles,
        };
  const [pick, setPick] = useState<Pick>();
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const act = async (method: "PUT" | "POST", path: string, body: object) => {
    setBusy(true);
    setError(undefined);
    try {
      await call(method, path, body);
      setPick(undefined);
      setAsk(false);
      if (path.endsWith("/remove")) onRemoved?.();
    } catch (e) {
      setError(
        e instanceof ApiError && e.stale
          ? "ほかで変更されました。内容を確かめて、もう一度行ってください"
          : errorText(e),
      );
    } finally {
      onChanged();
      setBusy(false);
    }
  };
  const staff = (method: "PUT" | "POST", path: string, body: object = {}) =>
    void act(method, `/api/tool-installs/${t?.id}/${path}`, { ...body, revision: t?.revision });
  const save = (audience: Audience | undefined) =>
    t
      ? staff("PUT", "audience", { audience })
      : void act("PUT", "/api/claude-tools/audience", {
          capability: toolCapability(kind, name),
          audience,
          revision: tool?.audienceRevision,
        });
  const gone = t?.status === "removed";
  const who = usersText(t, tool, org, roles);
  const first = !using || who === "なし";
  const state = t && !using ? TOOL_INSTALL_STATUS_LABEL[t.status] : tool && !tool.present ? "利用不可" : undefined;
  const note = t && !t.report ? "まだ確認の結果が届いていません。結果が届いてから選べます。" : undefined;
  return (
    <>
      <section className="section" aria-labelledby="tool-h">
        <div className="sec-bar">
          <h3 id="tool-h">
            {TOOL_KIND_LABEL[kind]}「{name}」
          </h3>
          {t && !gone && (
            <button type="button" className="btn sm danger" disabled={busy || ask} onClick={() => setAsk(true)}>
              削除
            </button>
          )}
        </div>
        {ask && (
          <div className="confirm-bar" role="alert">
            <span className="confirm-text">
              この Mac の Claude Code から削除します。あなたも使えなくなります。記録は残ります。
            </span>
            <button type="button" className="btn sm" disabled={busy} onClick={() => setAsk(false)}>
              キャンセル
            </button>
            <button
              type="button"
              className="btn sm danger-fill"
              disabled={busy}
              onClick={() => staff("POST", "remove")}
            >
              {busy ? "削除中…" : "削除する"}
            </button>
          </div>
        )}
        <Notice text={error} />
        {t && (t.status === "held" || t.edited) && (
          <div className="risk-confirm">
            <p>
              {t.status === "held"
                ? "確認した版と中身が変わったため、社員に使わせるのを止めています。変わった所を見て、使うかを決めてください。"
                : "確認したあとに、~/.claude/skills の中身が書き換わりました。社員は、確認した版を使い続けています。変わった所を見て、新しい中身を使うかを決めてください。"}
            </p>
            <dl className="ask-fields">
              <Changes t={{ ...t, previousVersion: null }} />
            </dl>
            <div className="row-actions">
              <button type="button" className="btn sm primary" disabled={busy} onClick={() => staff("POST", "accept")}>
                新しい中身を使う
              </button>
            </div>
          </div>
        )}
        <dl className="kv stack">
          <dt>使い道</dt>
          <dd>{tool?.description || t?.research?.purpose || "—"}</dd>
          <dt>状態</dt>
          <dd>
            {state ?? (off ? "会社全体でオフ" : TOOL_INSTALL_STATUS_LABEL.using)}
            {t?.note && `（${t.note}）`}
          </dd>
          <dt>使う人</dt>
          <dd>{using && off ? (who === "なし" ? "なし" : `なし（オンに戻すと、${who}）`) : who}</dd>
        </dl>
        {!t && <p className="muted small own-del">削除は、Claude Code で行います。</p>}
      </section>
      {!gone && t?.status !== "held" && (!tool || tool.present) && (
        <section className="section" aria-labelledby="users-h">
          <SectionHead
            id="users-h"
            title={first ? "使う人の決定" : "使う人の変更"}
            note={
              using
                ? "次の実行から反映します。"
                : t?.report?.result === "ng"
                  ? "確認で問題が見つかったため、選べません。"
                  : (note ?? "確認で問題は見つかっていません。決めると使えるようになります。")
            }
          />
          {(!t || t.report?.result === "ok") && (
            <>
              <AudiencePicker
                value={pick ?? from()}
                onChange={setPick}
                ended={!t || (!t.audience.runs.length && using)}
              />
              <div className="row-actions">
                <button type="button" className="btn" disabled={!pick || busy} onClick={() => setPick(undefined)}>
                  元に戻す
                </button>
                <button
                  type="button"
                  className="btn primary"
                  disabled={!pick || !ready(pick) || busy}
                  onClick={() => pick && save(toAudience(pick))}
                >
                  {first ? "決定" : "保存"}
                </button>
              </div>
            </>
          )}
        </section>
      )}
      {!gone && rules}
      {t && (
        <section className="section" aria-labelledby="record-h">
          <h3 id="record-h">記録</h3>
          <dl className="kv stack">
            <dt>導入した人</dt>
            <dd>{personName(org, t.requestedBy)}</dd>
            <dt>プロジェクト</dt>
            <dd>{t.projectTitle || "—"}</dd>
            <dt>導入</dt>
            <dd>{when(t.installedAt)}</dd>
            {t.removedAt && (
              <>
                <dt>削除</dt>
                <dd>{when(t.removedAt)}</dd>
              </>
            )}
          </dl>
          <h4 className="sub-h">AIDC が調べた中身</h4>
          <Inspected t={t.status === "held" || t.edited ? { ...t, changes: null } : t} />
          <h4 className="sub-h">社員が調べたこと</h4>
          <Research t={t} />
          <h4 className="sub-h">確認の結果</h4>
          {t.report ? (
            <ReportFields t={t} />
          ) : (
            <p className="muted small">
              {gone ? "確認が終わる前に削除しました。" : `${personName(org, t.testerId)} が確認しています。`}
            </p>
          )}
        </section>
      )}
    </>
  );
}

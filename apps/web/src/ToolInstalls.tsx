import {
  type CeoRequest,
  type DecisionInput,
  type Org,
  type Role,
  TOOL_INSTALL_STATUS_LABEL,
  TOOL_KIND_LABEL,
  type ToolInstall,
  type ToolParts,
} from "@aidc/shared";
import { useState } from "react";
import { ApiError, call, errorText, useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { personName, when } from "./labels.ts";
import { useRoles } from "./Personnel.tsx";
import { isPhone } from "./phone.ts";
import { ActionButtons, ActionPlace, Icon, Notice, OpenRow, RadioList, SectionHead, useNeedText } from "./ui.tsx";

// 社員が作った・見つけたスキル・プラグイン・MCP（要件 Q139）：受信箱の「導入の確認」「使う人の決定」と、
// 設定 › ツールの「社員が導入したもの」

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
      <dt>入手元</dt>
      <dd>{t.source}</dd>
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
      <dt>作った人</dt>
      <dd>{r.author}</dd>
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

/** 使う人を一言で */
export function audienceText(t: ToolInstall, org: Org | undefined, roles: Role[]): string {
  if (t.status === "removed" || t.status === "held") return "なし";
  if (t.status !== "using") return `${personName(org, t.testerId)} だけ`;
  const a = t.audience;
  if (a.all) return "全員";
  return (
    [
      ...(a.runs.length ? [`「${t.projectTitle}」の社員`] : []),
      ...a.roles.flatMap((id) => {
        const r = roles.find((x) => x.id === id);
        return r ? [`役割「${r.name}」`] : [];
      }),
      ...a.employees.map((id) => personName(org, id)),
    ].join("、") || "なし"
  );
}

const Status = ({ t }: { t: ToolInstall }) => (
  <span className={t.status === "using" || t.status === "removed" ? "state" : "state wait"}>
    {TOOL_INSTALL_STATUS_LABEL[t.status]}
  </span>
);

/** 設定 › ツールの、「社員が導入したもの」を開く1行 */
export function InstallsRow({ onOpen }: { onOpen(): void }) {
  const list = useToolInstalls();
  const now = (list.data ?? []).filter((t) => t.status !== "removed");
  const waiting = now.filter((t) => t.status !== "using").length;
  return (
    <OpenRow
      name="社員が導入したもの"
      note={
        list.error
          ? "読み込めません"
          : list.data && (now.length ? `${now.length}件。使う人を変更できます` : "まだありません")
      }
      label="社員が導入したものを開く"
      k="installs"
      onOpen={onOpen}
    >
      {waiting > 0 && <span className="tool-tag">確認中 {waiting}件</span>}
    </OpenRow>
  );
}

export function InstalledTools({ onBack }: { onBack(): void }) {
  const { org } = useApp();
  const list = useToolInstalls();
  const roles = useRoles();
  const [id, setId] = useState<string>();
  const t = list.data?.find((x) => x.id === id);
  const back = (to: string, go: () => void) => (
    <button type="button" className="link tool-back" onClick={go}>
      <Icon name="back" />
      {to}に戻る
    </button>
  );
  if (t)
    return (
      <>
        {back("社員が導入したもの", () => setId(undefined))}
        <InstalledTool key={t.id} t={t} roles={roles.data ?? []} />
      </>
    );
  return (
    <>
      {back("ツール", onBack)}
      <section className="section" aria-labelledby="installs-h">
        <SectionHead
          id="installs-h"
          title="社員が導入したもの"
          note="使う人を決めるまでは、確認する社員だけが使えます。"
          more="導入の前に、毎回あなたに確認が届きます。導入したものは、あなたの Claude Code にも入ります。社員は、確認した版だけを使います。"
        />
        <Notice text={list.error} />
        {list.data?.length === 0 && <p className="muted small">まだありません。</p>}
        {!!list.data?.length && (
          <div className="table-scroll">
            <table className="t installs-t">
              <thead>
                <tr>
                  <th>名前</th>
                  <th>状態</th>
                  <th>使う人</th>
                  <th>導入した人</th>
                  <th aria-label="操作" />
                </tr>
              </thead>
              <tbody>
                {list.data.map((x) => (
                  <tr key={x.id}>
                    <td>
                      <b className="strong">{x.name}</b>
                      <div className="muted small">
                        {TOOL_KIND_LABEL[x.kind]}
                        {x.version && `・${x.version}`}
                      </div>
                    </td>
                    <td className="nowrap">
                      <Status t={x} />
                    </td>
                    <td>{audienceText(x, org, roles.data ?? [])}</td>
                    <td>{personName(org, x.requestedBy)}</td>
                    <td>
                      <button
                        type="button"
                        className="btn sm"
                        aria-label={`${x.name}を開く`}
                        onClick={() => setId(x.id)}
                      >
                        開く
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

function InstalledTool({ t, roles }: { t: ToolInstall; roles: Role[] }) {
  const { org } = useApp();
  const a = t.audience;
  const from = (): Pick =>
    t.status !== "using"
      ? { to: "", employees: [], roles: [] }
      : {
          to: a.all ? "all" : a.runs.length ? "project" : "pick",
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
      await call(method, `/api/tool-installs/${t.id}/${path}`, { ...body, revision: t.revision });
      setPick(undefined);
      setAsk(false);
    } catch (e) {
      setError(
        e instanceof ApiError && e.stale
          ? "ほかで変更されました。内容を確かめて、もう一度行ってください"
          : errorText(e),
      );
    } finally {
      setBusy(false);
    }
  };
  const gone = t.status === "removed";
  return (
    <>
      <section className="section">
        <div className="sec-bar">
          <h3>
            {TOOL_KIND_LABEL[t.kind]}「{t.name}」
          </h3>
          {!gone && (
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
              onClick={() => void act("POST", "remove", {})}
            >
              {busy ? "削除中…" : "削除する"}
            </button>
          </div>
        )}
        <Notice text={error} />
        {t.status === "held" && (
          <div className="risk-confirm">
            <p>
              確認した版が新しい版に替わったため、社員に使わせるのを止めています。変わった所を見て、使うかを決めてください。
            </p>
            <div className="row-actions">
              <button
                type="button"
                className="btn sm primary"
                disabled={busy}
                onClick={() => void act("POST", "accept", {})}
              >
                新しい版を使う
              </button>
            </div>
          </div>
        )}
        <dl className="kv stack">
          <dt>状態</dt>
          <dd>
            {TOOL_INSTALL_STATUS_LABEL[t.status]}
            {t.note && `（${t.note}）`}
          </dd>
          <dt>使う人</dt>
          <dd>{audienceText(t, org, roles)}</dd>
        </dl>
      </section>
      {!gone && t.status !== "held" && (
        <section className="section">
          <SectionHead
            title="使う人の変更"
            note={
              t.status === "using"
                ? "次の実行から反映します。"
                : t.report?.result === "ng"
                  ? "確認で問題が見つかったため、選べません。"
                  : t.report
                    ? "ここでも決められます。"
                    : "まだ確認の結果が届いていません。結果が届いてから選べます。"
            }
          />
          {t.report?.result === "ok" && (
            <>
              <AudiencePicker
                value={pick ?? from()}
                onChange={setPick}
                ended={!a.runs.length && t.status === "using"}
              />
              <div className="row-actions">
                <button type="button" className="btn" disabled={!pick || busy} onClick={() => setPick(undefined)}>
                  元に戻す
                </button>
                <button
                  type="button"
                  className="btn primary"
                  disabled={!pick || !ready(pick) || busy}
                  onClick={() => pick && void act("PUT", "audience", { audience: toAudience(pick) })}
                >
                  保存
                </button>
              </div>
            </>
          )}
        </section>
      )}
      <section className="section">
        <h3>記録</h3>
        <dl className="kv stack">
          <dt>プロジェクト</dt>
          <dd>{t.projectTitle || "—"}</dd>
          <dt>導入した人</dt>
          <dd>{personName(org, t.requestedBy)}</dd>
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
        <Inspected t={t} />
        <h4 className="sub-h">社員が調べたこと</h4>
        <Research t={t} />
        {t.report && (
          <>
            <h4 className="sub-h">確認の結果</h4>
            <ReportFields t={t} />
          </>
        )}
      </section>
    </>
  );
}

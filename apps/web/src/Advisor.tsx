import type {
  AdvisorThread,
  AdvisorThreadDetail,
  BackupInfo,
  EditChange,
  EditOp,
  Proposal,
  ProposalOp,
  RestoreReport,
  RightsOp,
} from "@aidc/shared";
import { type DiffLine, lineDiff, mcpServerLabel, readAppearance } from "@aidc/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { Avatar } from "./Avatar.tsx";
import { ApiError, call, errorText, useLive } from "./api.ts";
import { Composer, Sender, SenderLabel } from "./Chat.tsx";
import { useApp } from "./context.tsx";
import { keepText } from "./kept-text.ts";
import { capabilitiesLabel, modelText, personName, when } from "./labels.ts";
import { MessageText } from "./Markdown.tsx";
import { NoFenceRisk } from "./OpRecords.tsx";
import { isPhone } from "./phone.ts";
import { Notice } from "./ui.tsx";

// Message › 相談役の部屋（要件「相談役」「相談役が行える操作」「相談役のスレッドの削除」）。
// 相談はスレッドごとに続け、スレッドは部屋の一覧で選ぶ（要件 Q134）。相談役が用意した操作の案は、CEOが内容を確認して実行する

const threadKey = (id: string) => `thread.${id}`;

/** 相談役のスレッドの一覧と、新しい相談の始め方（要件 Q134） */
export function useThreads() {
  const live = useLive<AdvisorThread[]>("/api/advisor/threads", ["advisor"]);
  const [failed, setFailed] = useState<string>();
  /** まだ何も書いていないスレッドがあれば、それを使う */
  const create = async (onThread: (id: string) => void) => {
    setFailed(undefined);
    try {
      const r = await call<{ id: string }>("POST", "/api/advisor/threads");
      await live.reload();
      onThread(r.id);
    } catch (e) {
      setFailed(errorText(e));
    }
  };
  return { ...live, failed, create };
}

/** 開くスレッド。選んでいないとき、選んだものが削除されたときは、一番新しいもの */
export const threadOf = (list: AdvisorThread[] | undefined, id: string | undefined) =>
  list?.find((t) => t.id === id) ?? list?.[0];

export function AdvisorRoom({
  threads: list,
  threadId,
  onThread,
  onDeleted = onThread,
}: {
  threads: ReturnType<typeof useThreads>;
  threadId?: string;
  onThread(id: string): void;
  /** 削除した後に開くもの。ふだんは次のスレッド */
  onDeleted?(next: string): void;
}) {
  const { org } = useApp();
  const current = threadOf(list.data, threadId);
  const detail = useLive<AdvisorThreadDetail>(current ? `/api/advisor/threads/${current.id}` : null, [
    "advisor",
    "org",
  ]);
  const adv = org?.employees.find((e) => e.position === "advisor" && !e.dismissed);
  const handles = useMemo(() => new Set((org?.employees ?? []).map((e) => e.handle)), [org]);
  const ceoHandle = org?.employees.find((e) => e.id === org.company.ceoId)?.handle;
  const [ask, setAsk] = useState<AdvisorThread>();
  const [error, setError] = useState<string>();
  const end = useRef<HTMLDivElement>(null);
  const d = detail.data?.id === current?.id ? detail.data : undefined;
  const count = d?.messages.length ?? 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: 新しいメッセージが来たら下まで送る
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [count, d?.state]);

  const remove = async (t: AdvisorThread) => {
    setError(undefined);
    try {
      const r = await call<{ threadId: string }>("DELETE", `/api/advisor/threads/${t.id}`);
      setAsk(undefined);
      keepText(threadKey(t.id), "");
      await list.reload();
      onDeleted(r.threadId);
    } catch (e) {
      setError(errorText(e));
    }
  };
  const retry = async () => {
    if (!current) return;
    try {
      await call("POST", `/api/advisor/threads/${current.id}/retry`);
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <>
      <div className="room-head">
        <div className="thread-head">
          <h2 title={current?.title}>{current?.title ?? "相談役"}</h2>
          {current && (
            <button
              type="button"
              className="btn sm quiet"
              aria-label={`スレッド「${current.title}」を削除`}
              onClick={() => setAsk(current)}
            >
              削除
            </button>
          )}
        </div>
        <p>相談役は、部長やメンバーに指示しません。</p>
        {ask && ask.id === current?.id && (
          <div className="confirm-bar" role="alert">
            <span className="confirm-text">
              スレッド「{ask.title}」と、その中のやり取り（{ask.messageCount}
              件）を削除します。元に戻せません。相談役の案で実行した操作（雇用や部署の作成など）は取り消されません。
              {ask.openProposals > 0 && `確認待ちの操作の案${ask.openProposals}件は取り下げます。`}
            </span>
            <button type="button" className="btn sm" onClick={() => setAsk(undefined)}>
              キャンセル
            </button>
            <button type="button" className="btn sm danger-fill" onClick={() => void remove(ask)}>
              削除する
            </button>
          </div>
        )}
      </div>
      <div className="timeline" aria-live="polite">
        <Notice text={error ?? list.failed ?? list.error ?? detail.error} />
        {d && d.messages.length === 0 && (
          <p className="empty">
            相談したいことを下の欄に書いてください。部署の作り方やメンバーの構成、プロジェクトの内容の評価などに答えます。
          </p>
        )}
        {d?.messages.map((m) =>
          m.kind === "system" ? (
            <div key={m.id} className="sys">
              {m.body}
            </div>
          ) : (
            <article key={m.id} className="m">
              <Sender org={org} id={m.senderId} />
              <div>
                <div className="m-head">
                  <b>{personName(org, m.senderId)}</b>
                  <SenderLabel org={org} id={m.senderId} />
                  {m.kind === "proposal" && <span className="kind ceo">操作の案</span>}
                  <span>{when(m.createdAt)}</span>
                </div>
                <MessageText className="m-text" text={m.body} handles={handles} me={ceoHandle} />
                {m.proposalId &&
                  (() => {
                    const p = d.proposals.find((x) => x.id === m.proposalId);
                    return p ? (
                      <ProposalCard
                        proposal={p}
                        onStale={() => void detail.reload()}
                        onRestored={(r) => {
                          void list.reload();
                          if (r.threadId) onThread(r.threadId);
                        }}
                      />
                    ) : null;
                  })()}
              </div>
            </article>
          ),
        )}
        {d && d.state !== "idle" && d.state !== "failed" && (
          <div className="typing">
            {d.state === "answering" ? `${adv?.name ?? "相談役"}が答えています` : d.stateDetail}
          </div>
        )}
        {d?.state === "failed" && (
          <div className="typing">
            <button type="button" className="btn sm" onClick={() => void retry()}>
              再試行
            </button>
          </div>
        )}
        <div ref={end} />
      </div>
      {current && (
        <Composer
          people={adv ? [adv] : []}
          keepKey={threadKey(current.id)}
          peopleLabel="相談役の部屋にいる人"
          placeholder="相談役に相談する（例：このプロジェクトを評価して）"
          hint="操作の案は、あなたが確認してから実行します。"
          onSend={async (body) => {
            await call("POST", `/api/advisor/threads/${current.id}/messages`, { body });
          }}
        />
      )}
    </>
  );
}

const STATUS: Record<Proposal["status"], string> = { open: "確認待ち", executed: "実行済み", withdrawn: "取り下げ" };

/** 相談役が用意した操作の案。内容を確かめて「確認して実行」を押すと、上から順に実行する */
function ProposalCard({
  proposal: p,
  onStale,
  onRestored,
}: {
  proposal: Proposal;
  onStale(): void;
  onRestored(r: RestoreReport): void;
}) {
  const { nav } = useApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [confirming, setConfirming] = useState(false);
  const [checked, setChecked] = useState(false);
  const open = p.status === "open";
  /** 範囲を広げる案は、スマホ・タブレットでは確認とキャンセルだけ */
  const wait = p.pcOnly && isPhone();
  const noFence = p.ops.find((o) => o.kind === "edit_project_settings" && o.patch.fence === "none");
  const restore = p.ops.length === 1 && p.ops[0]?.kind === "restore_backup";
  const act = async (what: "execute" | "withdraw") => {
    // 復元は今のデータを置き換えるため、もう一度確かめる
    if (what === "execute" && restore && !confirming) {
      setConfirming(true);
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const r = await call<Proposal & { restore?: RestoreReport }>("POST", `/api/proposals/${p.id}/${what}`, {
        version: p.version,
        ...(noFence && { confirmed: checked }),
      });
      if (r?.restore) onRestored(r.restore);
    } catch (e) {
      setError(errorText(e));
      if (e instanceof ApiError && e.stale) onStale();
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };
  const openResult = (r: Proposal["results"][number]) => {
    if (r.kind === "allow_mcp") return nav.open({ kind: "settings", tab: "tools", tool: "mcp" });
    if (r.kind === "edit_rules")
      return nav.open({ kind: p.ops.some((o) => isEmployeeRules(o, r.id)) ? "person" : "project", id: r.id });
    if (r.kind === "hire" || r.kind === "assign" || r.kind === "edit_employee") nav.open({ kind: "person", id: r.id });
    else if (r.kind === "create_department" || r.kind === "edit_department") nav.open({ kind: "dept", id: r.id });
    else if (r.kind === "create_role" || r.kind === "edit_role") nav.open({ kind: "roles", id: r.id });
    else nav.open({ kind: "project", id: r.id });
  };
  return (
    <article className={open ? "ask open proposal" : "ask proposal"} aria-label={`操作の案：${p.title}`}>
      <div className="ask-head">
        <span className={open ? "kind ceo" : "kind"}>{STATUS[p.status]}</span>
        <b>{p.title}</b>
      </div>
      <ol className="ops">
        {p.ops.map((op, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: 案の操作は並びが変わらない
          <li key={i}>
            <OpView op={op} />
          </li>
        ))}
      </ol>
      {open && (
        <>
          {noFence && !wait && "name" in noFence && (
            <NoFenceRisk what={`プロジェクト「${noFence.name}」`} checked={checked} onCheck={setChecked} />
          )}
          <Notice text={error} />
          {confirming ? (
            <div className="confirm-bar" role="alert">
              <span className="confirm-text">
                {busy
                  ? "復元しています。終わるまで、ほかの操作は受け付けません。"
                  : "今の仕事の記録・設定・資料をバックアップの時点のものに置き換えます。よろしいですか？"}
              </span>
              <button type="button" className="btn sm" disabled={busy} onClick={() => setConfirming(false)}>
                キャンセル
              </button>
              <button type="button" className="btn sm danger-fill" disabled={busy} onClick={() => void act("execute")}>
                復元
              </button>
            </div>
          ) : (
            <div className="btns">
              <button
                type="button"
                className="btn primary"
                disabled={busy || wait || (!!noFence && !checked)}
                onClick={() => void act("execute")}
              >
                確認して実行
              </button>
              <button type="button" className="btn" disabled={busy} onClick={() => void act("withdraw")}>
                キャンセル
              </button>
            </div>
          )}
          <p className="from">
            {wait
              ? `${p.ops.some((o) => "widens" in o && o.widens) ? "権限を広げる案" : "この案"}は、PC で実行します。ここでは内容の確認とキャンセルができます。`
              : restore
                ? "置き換える前の状態は「復元の直前」のバックアップに残します。"
                : "上から順に実行します。どれかができないときは、何も実行しません。"}
          </p>
        </>
      )}
      {p.status === "executed" && (
        <div className="done">
          {when(p.decidedAt)}に実行しました：
          {p.results.map((r, i) => (
            <span key={r.id}>
              {i > 0 && "、"}
              {r.kind === "restore_backup" ? (
                r.label
              ) : (
                <button type="button" className="link" onClick={() => openResult(r)}>
                  {r.label}
                </button>
              )}
            </span>
          ))}
        </div>
      )}
      {p.status === "withdrawn" && <p className="done">{when(p.decidedAt)}に取り下げました</p>}
    </article>
  );
}

function OpView({ op }: { op: ProposalOp }) {
  switch (op.kind) {
    case "create_department":
      return (
        <>
          <b className="op-t">部署「{op.name}」を作成</b>
          <dl className="ask-fields">
            <dt>担当領域</dt>
            <dd>{op.domain}</dd>
            {op.policy && (
              <>
                <dt>方針</dt>
                <dd>{op.policy}</dd>
              </>
            )}
          </dl>
        </>
      );
    case "create_role":
      return (
        <>
          <b className="op-t">役割「{op.name}」を作成</b>
          <dl className="ask-fields">
            <dt>推奨モデル</dt>
            <dd>{modelText(op)}</dd>
          </dl>
          <details className="op-more">
            <summary>共通スキル</summary>
            <div className="skillbox pre">{op.skill}</div>
          </details>
        </>
      );
    case "hire":
      return (
        <>
          <div className="op-person">
            <Avatar look={readAppearance(op.appearance)} position={op.position} size={32} />
            <b className="op-t">
              {op.name}
              <span className="handle"> @{op.handle}</span> を雇用
            </b>
          </div>
          <dl className="ask-fields">
            <dt>役職・役割</dt>
            <dd>{op.position === "manager" ? "部長・マネジメント" : `メンバー・${op.role}`}</dd>
            <dt>所属</dt>
            <dd>{op.department ?? "未配属（人事の窓口で配属を待つ）"}</dd>
            <dt>モデル</dt>
            <dd>{modelText(op)}</dd>
            <dt>社員の権限</dt>
            <dd>{capabilitiesLabel(op.capabilities)}</dd>
            {op.profile && (
              <>
                <dt>担当業務</dt>
                <dd>{op.profile}</dd>
              </>
            )}
          </dl>
          {op.skill && (
            <details className="op-more">
              <summary>個別スキル</summary>
              <div className="skillbox pre">{op.skill}</div>
            </details>
          )}
        </>
      );
    case "assign":
      return (
        <b className="op-t">
          {op.name}
          <span className="handle"> @{op.handle}</span> を{op.department}に配属
        </b>
      );
    case "project_draft":
      return (
        <>
          <b className="op-t">プロジェクト「{op.title}」を作成（未依頼）</b>
          <dl className="ask-fields">
            <dt>内容</dt>
            <dd>{op.body}</dd>
            <dt>目標・合格条件</dt>
            <dd>{op.goal}</dd>
            <dt>完了承認</dt>
            <dd>{op.completionApproval ? "必須" : "不要"}</dd>
            <dt>成果物の保存先</dt>
            <dd>AIDC の作業フォルダ（変えるときは、作成したあと編集で専用フォルダを選びます）</dd>
          </dl>
          <p className="from">部署への依頼は、作成したプロジェクトを確認してからあなたが行います。</p>
        </>
      );
    case "restore_backup":
      return <RestoreView b={op.backup} />;
    case "edit_rules":
    case "edit_project_settings":
    case "allow_mcp":
      return <RightsView op={op} />;
    default:
      return <EditView op={op} />;
  }
}

const TARGET: Record<EditOp["kind"], string> = {
  edit_project: "プロジェクト",
  edit_department: "部署",
  edit_role: "役割",
  edit_employee: "社員",
};

/** 編集の案。変わる項目だけを、変更前と変更後で示す（要件「相談役が行える操作」） */
function EditView({ op }: { op: EditOp }) {
  const authority = op.changes.filter((c) => c.authority).map((c) => c.label);
  return (
    <>
      {op.look ? (
        <div className="op-person">
          <Avatar look={readAppearance(op.look.after)} position={op.look.position} size={32} />
          <b className="op-t">{op.name}を編集</b>
        </div>
      ) : (
        <b className="op-t">
          {op.kind === "edit_employee" ? `${op.name}を編集` : `${TARGET[op.kind]}「${op.name}」を編集`}
        </b>
      )}
      {authority.length > 0 && (
        <p className="op-authority">
          権限（{authority.join("・")}）が{op.widens ? "広がります" : "変わります"}。次の実行から新しい範囲を使います。
        </p>
      )}
      <Changes op={op} />
    </>
  );
}

function ChangeRow({ c, look }: { c: EditChange; look?: EditOp["look"] }) {
  return (
    <>
      {/* 長い文章は、行ごとの違いを横幅いっぱいに示す */}
      <dt className={c.long ? "wide" : undefined}>{c.code ? <code>{c.label}</code> : c.label}</dt>
      <dd className={c.long ? "wide" : undefined}>
        {c.label === "見た目" && look ? (
          <span className="op-look">
            <Avatar look={readAppearance(look.before)} position={look.position} size={32} />
            <span className="was">{c.before}</span>
            <span className="arrow" aria-hidden="true">
              →
            </span>
            <span className="sr-only">から</span>
            <Avatar look={readAppearance(look.after)} position={look.position} size={32} />
            <span>{c.after}</span>
          </span>
        ) : c.long ? (
          <Diff lines={lineDiff(c.before, c.after)} />
        ) : (
          <>
            <span className="was">{c.before || "（なし）"}</span>
            <span className="arrow" aria-hidden="true">
              {" → "}
            </span>
            <span className="sr-only">から</span>
            <span>{c.after || "（なし）"}</span>
          </>
        )}
      </dd>
    </>
  );
}

/** 変わらない行が続くときは、前後の2行だけを残して畳む */
const KEEP = 2;

const isEmployeeRules = (o: ProposalOp, id: string) => o.kind === "edit_rules" && o.scope === "employee" && o.id === id;

/** 権限に関わる設定の案（許可ルール、プロジェクトの設定、MCP の会社全体での許可） */
function RightsView({ op }: { op: RightsOp }) {
  const keeps = op.kind === "edit_rules" ? op.keeps : [];
  return (
    <>
      <b className="op-t">
        {op.kind === "allow_mcp"
          ? `会社全体で MCP「${mcpServerLabel(op.name)}」を許可`
          : `${op.kind === "edit_rules" && op.scope === "employee" ? op.name : `プロジェクト「${op.name}」`}の${op.kind === "edit_rules" ? "許可ルール" : "設定"}を変更`}
      </b>
      {op.widens && (
        <p className="op-authority">
          権限が広がります。{op.kind !== "allow_mcp" && "次に社員が動くときから効きます。"}
        </p>
      )}
      <Changes op={op} />
      {!op.widens && <p className="from">次に社員が動くときから効きます。</p>}
      {keeps.length > 0 && (
        <p className="from">
          変えないもの：{keeps.slice(0, KEEPS).join("、")}
          {keeps.length > KEEPS && `、ほか${keeps.length - KEEPS}件`}
        </p>
      )}
    </>
  );
}
/** 変えないルールを示す数 */
const KEEPS = 5;

function Changes({ op }: { op: EditOp | RightsOp }) {
  return (
    <>
      <dl className="ask-fields op-changes">
        {op.changes.map((c) => (
          <ChangeRow key={c.label} c={c} look={op.kind === "edit_employee" ? op.look : undefined} />
        ))}
      </dl>
      {!!op.notes?.length && (
        <ul className="op-notes">
          {op.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
    </>
  );
}

/** 長い文章の違い。消した行と足した行に印を付け、変わらない行は畳む */
function Diff({ lines }: { lines: DiffLine[] }) {
  const out: ({ kind: "fold"; n: number } | DiffLine)[] = [];
  for (let i = 0; i < lines.length; ) {
    const line = lines[i] as DiffLine;
    if (line.kind !== "same") {
      out.push(line);
      i++;
      continue;
    }
    let j = i;
    while (j < lines.length && lines[j]?.kind === "same") j++;
    const run = lines.slice(i, j);
    const head = i === 0 ? 0 : KEEP;
    const tail = j === lines.length ? 0 : KEEP;
    if (run.length > head + tail + 1) {
      out.push(...run.slice(0, head), { kind: "fold", n: run.length - head - tail }, ...run.slice(run.length - tail));
    } else out.push(...run);
    i = j;
  }
  return (
    <div className="skillbox diff">
      {out.map((l, i) =>
        l.kind === "fold" ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: 違いの行は並びが変わらない
          <div key={i} className="dl fold">
            変わらない{l.n}行
          </div>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: 違いの行は並びが変わらない
          <div key={i} className={`dl ${l.kind}`}>
            <span className="dm" aria-hidden="true">
              {l.kind === "add" ? "+" : l.kind === "del" ? "−" : ""}
            </span>
            {l.kind !== "same" && <span className="sr-only">{l.kind === "add" ? "追加した行：" : "削除した行："}</span>}
            <span className="tx">{l.text || " "}</span>
          </div>
        ),
      )}
    </div>
  );
}

const REASON: Record<BackupInfo["reason"], string> = {
  update: "自動（更新前）",
  daily: "自動（毎日）",
  manual: "手動",
  restore: "自動（復元前）",
};

export const backupSize = (n: number) =>
  n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)}MB` : `${Math.max(1, Math.ceil(n / 1024))}KB`;

export const backupReason = (r: BackupInfo["reason"]) => REASON[r];

function RestoreView({ b }: { b: BackupInfo }) {
  return (
    <>
      <b className="op-t">
        バックアップ（{when(b.createdAt)}・{REASON[b.reason]}）から復元
      </b>
      <dl className="ask-fields">
        <dt>戻す内容</dt>
        <dd>
          仕事の記録と設定（設定の版{b.settingsVersion}）、プロジェクト{b.counts.projects}件、資料{b.counts.documents}
          件、ファイル
          {b.counts.files}個（{backupSize(b.counts.bytes)}）
        </dd>
        <dt>版</dt>
        <dd>
          保存データの版{b.schemaVersion}・アプリ {b.appVersion}
          {b.claudeCodeVersion && `・Claude Code ${b.claudeCodeVersion}`}
        </dd>
        <dt>含まれないもの</dt>
        <dd>
          {b.folders.length
            ? `専用フォルダ ${b.folders.map((f) => `${f.path}（${f.title}）`).join("、")}、Claude Code のログイン`
            : "Claude Code のログイン"}
        </dd>
      </dl>
      <p className="from">
        今の仕事の記録・設定・資料室の資料・作業フォルダを、この時点のものに置き換えます。バックアップより後の仕事は残りません。
      </p>
    </>
  );
}

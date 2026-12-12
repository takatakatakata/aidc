import type {
  AdvisorThread,
  AdvisorThreadDetail,
  BackupInfo,
  EditChange,
  EditOp,
  Proposal,
  ProposalOp,
  RestoreReport,
} from "@aidc/shared";
import { type DiffLine, lineDiff, readAppearance } from "@aidc/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { Avatar } from "./Avatar.tsx";
import { ApiError, call, errorText, useLive } from "./api.ts";
import { Composer, Sender, SenderLabel } from "./Chat.tsx";
import { useApp } from "./context.tsx";
import { capabilityLabel, modelText, personName, when } from "./labels.ts";
import { Icon, Mentions, Notice } from "./ui.tsx";

// Message › 相談役の部屋（要件「相談役」「相談役が行える操作」「相談役のスレッドの削除」）。
// 相談はスレッドごとに続ける。相談役が用意した操作の案は、CEOが内容を確認して実行する

export function AdvisorRoom({ threadId, onThread }: { threadId?: string; onThread(id: string): void }) {
  const { org } = useApp();
  const list = useLive<AdvisorThread[]>("/api/advisor/threads", ["advisor"]);
  const current = list.data?.find((t) => t.id === threadId) ?? list.data?.[0];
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

  const fresh = async () => {
    setError(undefined);
    try {
      const r = await call<{ id: string }>("POST", "/api/advisor/threads");
      await list.reload();
      onThread(r.id);
    } catch (e) {
      setError(errorText(e));
    }
  };
  const remove = async (t: AdvisorThread) => {
    setError(undefined);
    try {
      const r = await call<{ threadId: string }>("DELETE", `/api/advisor/threads/${t.id}`);
      setAsk(undefined);
      await list.reload();
      onThread(r.threadId);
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
        <h2>相談役</h2>
        <p>
          {adv ? `${adv.name} @${adv.handle}（相談役）` : "相談役"}
          に何でも相談できます。部長やメンバーには指示しません。
        </p>
        <div className="threads" role="tablist" aria-label="相談のスレッド">
          {(list.data ?? []).map((t) => (
            <span key={t.id} className={t.id === current?.id ? "thread th active" : "thread th"}>
              <button
                type="button"
                role="tab"
                className="th-name"
                title={t.title}
                aria-selected={t.id === current?.id}
                onClick={() => onThread(t.id)}
              >
                {t.title}
                {t.openProposals > 0 && <span className="th-n">案{t.openProposals}</span>}
              </button>
              <button
                type="button"
                className="th-del"
                aria-label={`スレッド「${t.title}」を削除`}
                title="スレッドを削除"
                onClick={() => setAsk(t)}
              >
                <Icon name="close" />
              </button>
            </span>
          ))}
          <button type="button" className="thread th-new" onClick={() => void fresh()}>
            新しい相談
          </button>
        </div>
        {ask && (
          <div className="confirm-bar" role="alert">
            <span className="confirm-text">
              スレッド「{ask.title}」と、その中のやり取り（{ask.messageCount}
              件）を削除します。元に戻せません。相談役の案で実行した操作（雇用や部署の作成など）は取り消されません。
              {ask.openProposals > 0 && `確認待ちの操作の案${ask.openProposals}件は取り下げます。`}
            </span>
            <button type="button" className="btn sm" onClick={() => setAsk(undefined)}>
              やめる
            </button>
            <button type="button" className="btn sm danger-fill" onClick={() => void remove(ask)}>
              削除する
            </button>
          </div>
        )}
      </div>
      <div className="timeline" aria-live="polite">
        <Notice text={error ?? list.error ?? detail.error} />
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
                <div className="m-text">
                  <Mentions text={m.body} handles={handles} me={ceoHandle} />
                </div>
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
              もう一度試す
            </button>
          </div>
        )}
        <div ref={end} />
      </div>
      {current && (
        <Composer
          people={adv ? [adv] : []}
          peopleLabel="相談役の部屋にいる人"
          placeholder="相談役に相談する（例：このプロジェクトを評価して）"
          hint="雇用や部署の作成を頼むと、操作の案が出ます。実行前にあなたが確認します。「@」で宛先の候補が出ます"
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
  const open = p.status === "open";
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
          <Notice text={error} />
          {confirming ? (
            <div className="confirm-bar" role="alert">
              <span className="confirm-text">
                {busy
                  ? "復元しています。終わるまで、ほかの操作は受け付けません。"
                  : "今の仕事の記録・設定・資料をバックアップの時点のものに置き換えます。よろしいですか？"}
              </span>
              <button type="button" className="btn sm" disabled={busy} onClick={() => setConfirming(false)}>
                やめる
              </button>
              <button type="button" className="btn sm danger-fill" disabled={busy} onClick={() => void act("execute")}>
                復元する
              </button>
            </div>
          ) : (
            <div className="btns">
              <button type="button" className="btn primary" disabled={busy} onClick={() => void act("execute")}>
                確認して実行
              </button>
              <button type="button" className="btn" disabled={busy} onClick={() => void act("withdraw")}>
                やめる
              </button>
            </div>
          )}
          <p className="from">
            {restore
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

const caps = (c: string[] | null) =>
  c === null ? "既定（Web検索・閲覧、コマンド実行）" : c.map(capabilityLabel).join("、") || "なし";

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
            <dt>許可範囲</dt>
            <dd>{caps(op.allowed)}</dd>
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
            {op.position === "manager" && (
              <>
                <dt>決裁範囲</dt>
                <dd>{op.decisionRange.map(capabilityLabel).join("、") || "なし"}</dd>
              </>
            )}
            {op.profile && (
              <>
                <dt>担当業務と人材像</dt>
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
            <dd>{op.completionApproval ? "必要" : "不要"}</dd>
          </dl>
          <p className="from">部署への依頼は、作成したプロジェクトを確かめてからあなたが行います。</p>
        </>
      );
    case "restore_backup":
      return <RestoreView b={op.backup} />;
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
        <p className="op-authority">権限（{authority.join("・")}）が変わります。次の実行から新しい範囲を使います。</p>
      )}
      <dl className="ask-fields op-changes">
        {op.changes.map((c) => (
          <ChangeRow key={c.label} c={c} op={op} />
        ))}
      </dl>
    </>
  );
}

function ChangeRow({ c, op }: { c: EditChange; op: EditOp }) {
  return (
    <>
      {/* 長い文章は、行ごとの違いを横幅いっぱいに示す */}
      <dt className={c.long ? "wide" : undefined}>{c.label}</dt>
      <dd className={c.long ? "wide" : undefined}>
        {c.label === "見た目" && op.look ? (
          <span className="op-look">
            <Avatar look={readAppearance(op.look.before)} position={op.look.position} size={32} />
            <span className="was">{c.before}</span>
            <span className="arrow" aria-hidden="true">
              →
            </span>
            <span className="sr-only">から</span>
            <Avatar look={readAppearance(op.look.after)} position={op.look.position} size={32} />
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
            {l.kind !== "same" && <span className="sr-only">{l.kind === "add" ? "足した行：" : "消した行："}</span>}
            <span className="tx">{l.text || " "}</span>
          </div>
        ),
      )}
    </div>
  );
}

const REASON: Record<BackupInfo["reason"], string> = {
  update: "更新の前",
  daily: "毎日の自動",
  manual: "手動",
  restore: "復元の直前",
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

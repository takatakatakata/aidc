import { applicationType, type CeoRequest, type DecisionInput } from "@aidc/shared";
import { useState } from "react";
import { ToolApplicationActions, ToolApplicationFields } from "./ApplicationCard.tsx";
import { ApiError, call, errorText } from "./api.ts";
import { useApp } from "./context.tsx";
import { personName, REQUEST_KIND, REQUEST_STATUS, when } from "./labels.ts";
import { Icon, Notice } from "./ui.tsx";

/** CEOへの依頼を判断する。stale のときは最新の状態を読み直す */
export function useDecide(request: CeoRequest | undefined, onDone?: () => void) {
  const { reloadInbox } = useApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; stale: boolean }>();
  const decide = async (input: Omit<DecisionInput, "version">) => {
    if (!request) return;
    setBusy(true);
    setError(undefined);
    try {
      await call("POST", `/api/requests/${request.id}/decide`, { ...input, version: request.version });
      reloadInbox();
      onDone?.();
    } catch (e) {
      setError({ text: errorText(e), stale: e instanceof ApiError && e.stale });
      if (e instanceof ApiError && e.stale) reloadInbox();
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, decide, clearError: () => setError(undefined) };
}

/** メッセージと受信箱に出す、CEOへの依頼の枠。ここから承認・差し戻し・回答する */
export function RequestCard({ request, compact }: { request: CeoRequest; compact?: boolean }) {
  const { org, nav } = useApp();
  const [comment, setComment] = useState("");
  const { busy, error, decide } = useDecide(request, () => setComment(""));
  const [cancelling, setCancelling] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [choice, setChoice] = useState<number>();
  const open = request.status === "open";
  // この Mac への導入と、置き場の追加（Q118）
  const toolApp =
    request.application && applicationType(request.application) !== "service" ? request.application : null;
  const label = `${REQUEST_KIND[request.kind]}：${request.title}`;

  return (
    <article className={open ? "ask open" : "ask"} aria-label={label}>
      <div className="ask-head">
        <span className="kind ceo">{REQUEST_KIND[request.kind]}</span>
        <b>{request.title}</b>
      </div>
      {request.documents.length > 0 && (
        <ul className="ask-docs" aria-label="確認する資料">
          {request.documents.map((d) => (
            <li key={d.documentId}>
              <button
                type="button"
                className="file"
                onClick={() => nav.open({ kind: "document", id: d.documentId, version: d.version })}
              >
                <Icon name="file" />
                {d.title}（第{d.version}版）
              </button>
            </li>
          ))}
        </ul>
      )}

      {!compact && !toolApp && request.body && <p className="ask-body">{request.body}</p>}
      {open && request.kind === "plan_review" && (
        <div className="btns">
          <button
            type="button"
            className="btn primary"
            onClick={() => nav.open({ kind: "plan", requestId: request.id })}
          >
            計画書を確認する
          </button>
        </div>
      )}

      {open && (request.kind === "stage_approval" || request.kind === "completion_approval") && (
        <>
          <textarea
            className="ask-input"
            aria-label="コメント（差し戻すときは理由）"
            placeholder="コメント（差し戻すときは、直してほしい点を書きます）"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
          <div className="btns">
            <button
              type="button"
              className="btn primary"
              disabled={busy}
              onClick={() => void decide({ decision: "approve", comment })}
            >
              承認する
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy || !comment.trim()}
              onClick={() => void decide({ decision: "return", comment })}
            >
              差し戻す
            </button>
            {request.kind === "stage_approval" && !cancelling && (
              <button type="button" className="btn danger quiet" disabled={busy} onClick={() => setCancelling(true)}>
                中止する
              </button>
            )}
            {request.projectId && (
              <button
                type="button"
                className="btn quiet"
                onClick={() => request.projectId && nav.open({ kind: "project", id: request.projectId })}
              >
                プロジェクトを開く
              </button>
            )}
          </div>
        </>
      )}

      {open && request.kind === "stage_approval" && cancelling && (
        <div className="controls confirm">
          <p className="confirm-text">
            プロジェクトを中止します。依頼中の作業を取り消し、部長が中止時点の実績書を作って資料室に保管します。
            中止したプロジェクトは再開できません。コメントは中止の理由として部長に伝わります。
          </p>
          <div className="btns">
            <button type="button" className="btn" disabled={busy} onClick={() => setCancelling(false)}>
              やめる
            </button>
            <button
              type="button"
              className="btn danger"
              disabled={busy}
              onClick={() => void decide({ decision: "cancel", comment })}
            >
              中止する
            </button>
          </div>
        </div>
      )}

      {open && request.kind === "question" && (
        <>
          <textarea
            className="ask-input"
            aria-label="回答"
            placeholder="回答を書きます"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
          <div className="btns">
            <button
              type="button"
              className="btn primary"
              disabled={busy || !comment.trim()}
              onClick={() => void decide({ decision: "answer", comment })}
            >
              回答する
            </button>
          </div>
        </>
      )}

      {open && request.kind === "decision" && (
        <>
          <fieldset className="ask-options" aria-label="選択肢">
            {request.options.map((o, i) => (
              <label key={o.label} className={choice === i ? "opt on" : "opt"}>
                <input
                  type="radio"
                  name={`choice-${request.id}`}
                  checked={choice === i}
                  onChange={() => setChoice(i)}
                />
                <span>{o.label}</span>
                {o.impact && <span className="impact">{o.impact}</span>}
              </label>
            ))}
          </fieldset>
          <textarea
            className="ask-input"
            aria-label="コメント（差し戻すときは理由）"
            placeholder="コメント（差し戻すときは、見直してほしい点を書きます）"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
          <div className="btns">
            <button
              type="button"
              className="btn primary"
              disabled={busy || choice === undefined}
              onClick={() => void decide({ decision: "choose", choice, comment })}
            >
              決定する
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy || !comment.trim()}
              onClick={() => void decide({ decision: "return", comment })}
            >
              差し戻す
            </button>
          </div>
        </>
      )}

      {toolApp && <ToolApplicationFields a={toolApp} />}
      {open && toolApp && (
        <ToolApplicationActions a={toolApp} busy={busy} comment={comment} setComment={setComment} decide={decide} />
      )}

      {request.kind === "application" && request.application && !toolApp && (
        <dl className="ask-fields">
          <dt>ツール・サービス</dt>
          <dd>
            {request.application.service}
            {request.application.paid ? "（有料）" : "（無料）"}
          </dd>
          <dt>用途</dt>
          <dd>{request.application.purpose}</dd>
          <dt>利用量の見込み</dt>
          <dd>{request.application.usage}</dd>
          <dt>期間</dt>
          <dd>{request.application.period}</dd>
          {request.application.domains.length > 0 && (
            <>
              <dt>使う場所</dt>
              <dd>{request.application.domains.join("、")}</dd>
            </>
          )}
          {request.application.freeAlternative && (
            <>
              <dt>無料の代案</dt>
              <dd>{request.application.freeAlternative}</dd>
            </>
          )}
          {request.application.approvedScope && (
            <>
              <dt>承認範囲</dt>
              <dd>{request.application.approvedScope}</dd>
            </>
          )}
        </dl>
      )}

      {open && request.kind === "application" && !toolApp && !request.application?.paid && (
        <>
          <textarea
            className="ask-input"
            aria-label="承認範囲（差し戻すときは理由）"
            placeholder="承認範囲（使ってよい用途・量・期間）を書きます。差し戻すときは理由を書きます"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
          <div className="btns">
            <button
              type="button"
              className="btn primary"
              disabled={busy || !comment.trim()}
              onClick={() => void decide({ decision: "approve", comment })}
            >
              この範囲で承認する
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy || !comment.trim()}
              onClick={() => void decide({ decision: "return", comment })}
            >
              差し戻す
            </button>
          </div>
        </>
      )}

      {open && request.kind === "application" && request.application?.paid && (
        <>
          <p className="ask-body">
            初版では有料のツール・サービスは使いません。代案の採用、プロジェクトの変更、破棄から選びます。
          </p>
          <textarea
            className="ask-input"
            aria-label="コメント（プロジェクトを変えるときは、どう変えるか）"
            placeholder="コメント（プロジェクトを変えるときは、どう変えるかを書きます）"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
          {discarding ? (
            <div className="controls confirm">
              <p className="confirm-text">
                このプロジェクトを破棄（中止）します。部長が中止時点の実績書を作ります。元に戻せません。
              </p>
              <div className="btns">
                <button type="button" className="btn" disabled={busy} onClick={() => setDiscarding(false)}>
                  やめる
                </button>
                <button
                  type="button"
                  className="btn danger"
                  disabled={busy}
                  onClick={() => void decide({ decision: "discard", comment })}
                >
                  破棄する
                </button>
              </div>
            </div>
          ) : (
            <div className="btns">
              <button
                type="button"
                className="btn primary"
                disabled={busy}
                onClick={() => void decide({ decision: "adopt_alternative", comment })}
              >
                代案を採用する
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy || !comment.trim()}
                onClick={() => void decide({ decision: "change_project", comment })}
              >
                プロジェクトを変更する
              </button>
              <button type="button" className="btn danger quiet" disabled={busy} onClick={() => setDiscarding(true)}>
                破棄する
              </button>
            </div>
          )}
        </>
      )}

      {open && request.kind === "staffing" && request.staffing && (
        <>
          {request.staffing.steps.length > 0 && (
            <p className="ask-note">
              人員待ちのステップ：{request.staffing.steps.map((n) => `ステップ${n}`).join("・")}
            </p>
          )}
          <textarea
            className="ask-input"
            aria-label="部長へのコメント"
            placeholder="部長へのコメント（任意）"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
          <div className="btns">
            <button
              type="button"
              className="btn primary"
              onClick={() =>
                nav.open({
                  kind: "hire",
                  departmentId: request.departmentId,
                  roleId: request.staffing?.roleId ?? undefined,
                  profile: request.staffing?.duties,
                })
              }
            >
              雇用を始める
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => void decide({ decision: "approve", comment })}
            >
              追加を終える
            </button>
            <button
              type="button"
              className="btn quiet"
              disabled={busy}
              onClick={() => void decide({ decision: "proceed", comment })}
            >
              雇用せずに進める
            </button>
            {request.departmentId && (
              <button
                type="button"
                className="btn quiet"
                onClick={() => request.departmentId && nav.open({ kind: "dept", id: request.departmentId })}
              >
                部署の管理
              </button>
            )}
          </div>
          <p className="ask-note">
            雇用・配属（未配属の社員は部署の管理から追加）したら「追加を終える」を押すと、部長に伝わります。対応するまで、該当のステップは人員待ちです。
          </p>
        </>
      )}

      {open && request.kind === "report" && (
        <div className="btns">
          <button
            type="button"
            className="btn primary"
            disabled={busy}
            onClick={() => void decide({ decision: "acknowledge" })}
          >
            確認しました
          </button>
          {request.projectId && (
            <button
              type="button"
              className="btn quiet"
              onClick={() => request.projectId && nav.open({ kind: "project", id: request.projectId })}
            >
              プロジェクトを開く
            </button>
          )}
        </div>
      )}

      {!open && (
        <p className="done">
          {REQUEST_STATUS[request.status]}
          {request.choice !== null &&
            request.options[request.choice] &&
            `「${request.options[request.choice]?.label}」`}
          {request.decidedAt &&
            `（${request.decidedDevice ? `${request.decidedDevice}で・` : ""}${when(request.decidedAt)}）`}
          {request.comment && `：${request.comment}`}
        </p>
      )}
      {open && <p className="from">{personName(org, request.fromId)}から</p>}
      <Notice text={error?.text} />
    </article>
  );
}

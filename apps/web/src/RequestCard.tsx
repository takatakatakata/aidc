import type { CeoRequest, DecisionInput } from "@aidc/shared";
import { useState } from "react";
import { ApiError, call, errorText } from "./api.ts";
import { useApp } from "./context.tsx";
import { personName, REQUEST_KIND, REQUEST_STATUS, when } from "./labels.ts";
import { Notice } from "./ui.tsx";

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
  const open = request.status === "open";
  const label = `${REQUEST_KIND[request.kind]}：${request.title}`;

  return (
    <article className={open ? "ask open" : "ask"} aria-label={label}>
      <div className="ask-head">
        <span className="kind ceo">{REQUEST_KIND[request.kind]}</span>
        <b>{request.title}</b>
      </div>
      {!compact && request.body && <p className="ask-body">{request.body}</p>}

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
          {request.decidedAt && `（${when(request.decidedAt)}）`}
          {request.comment && `：${request.comment}`}
        </p>
      )}
      {open && <p className="from">{personName(org, request.fromId)}から</p>}
      <Notice text={error?.text} />
    </article>
  );
}

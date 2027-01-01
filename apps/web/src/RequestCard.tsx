import { applicationType, type CeoRequest, type DecisionInput } from "@aidc/shared";
import { useState } from "react";
import { ToolApplicationActions, ToolApplicationFields } from "./ApplicationCard.tsx";
import { ApiError, call, errorText } from "./api.ts";
import { useApp } from "./context.tsx";
import { DocChips } from "./FileBrowser.tsx";
import { useKept } from "./kept-text.ts";
import { personName, REQUEST_KIND, REQUEST_STATUS, when } from "./labels.ts";
import { MessageText } from "./Markdown.tsx";
import { InstallCard, UseCard } from "./ToolInstalls.tsx";
import { ActionButtons, ActionPlace, Clamp, Notice, useNeedText } from "./ui.tsx";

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

/** 本文を何行まで見せるか。計画書は確認の画面で全文を読むので短く、ほかはここで読んで決めるので長くする */
export const bodyLines = (kind: CeoRequest["kind"]) => (kind === "plan_review" ? 3 : 6);

/**
 * メッセージと受信箱とプロジェクトの詳細に出す、CEOへの依頼の枠。ここから承認・差し戻し・回答する。
 * プロジェクトの詳細（project）では、操作を画面の下に止めた帯（slot）に出し、目標・合格条件を添える（要件 Q078 (3)）
 */
export function RequestCard({
  request,
  compact,
  project,
  projectTitle,
  slot,
}: {
  request: CeoRequest;
  compact?: boolean;
  project?: { goal: string };
  /** 受信箱で、どのプロジェクトの依頼かを示す */
  projectTitle?: string;
  slot?: HTMLElement | null;
}) {
  const { org, nav } = useApp();
  const [comment, setComment] = useKept(`request:${request.id}`);
  const [picked, setPicked] = useKept(`request:${request.id}:choice`);
  const { busy, error, decide } = useDecide(request, () => {
    setComment("");
    setPicked("");
  });
  const back = useNeedText(comment, "直してほしい点を、コメントに書いてください。");
  const reply = useNeedText(comment, "回答を書いてください。");
  const [cancelling, setCancelling] = useState(false);
  const choice = picked === "" ? undefined : Number(picked);
  const open = request.status === "open";
  // この Mac への導入と、前の版の置き場の追加（Q118）
  const toolApp =
    request.application && applicationType(request.application) !== "service" ? request.application : null;
  const label = `${REQUEST_KIND[request.kind]}：${request.title}`;
  // 種類の札と同じ言葉で始まる題名は、札を残して省く
  const prefix = `${REQUEST_KIND[request.kind]}：`;
  const title = request.title.startsWith(prefix) ? request.title.slice(prefix.length) : request.title;
  const dept = project ? undefined : org?.departments.find((d) => d.id === request.departmentId)?.name;

  return (
    <article className={open ? "ask open" : "ask"} aria-label={label}>
      <div className="ask-head">
        <span className="kind ceo">{REQUEST_KIND[request.kind]}</span>
        <b>{title}</b>
      </div>
      {open && !compact && (
        <p className="ask-from">
          {[dept, `${personName(org, request.fromId)}から`, when(request.createdAt)].filter(Boolean).join("・")}
        </p>
      )}
      {!compact && !project && request.projectId && projectTitle && projectTitle !== title && (
        <p className="ask-from">
          プロジェクト：
          <button
            type="button"
            className="link"
            onClick={() => request.projectId && nav.open({ kind: "project", id: request.projectId })}
          >
            {projectTitle}
          </button>
        </p>
      )}
      {open && project && (request.kind === "stage_approval" || request.kind === "completion_approval") && (
        <p className="ask-goal">
          <b>目標・合格条件</b>
          <span className="pre">{project.goal}</span>
        </p>
      )}
      <DocChips docs={request.documents} label="確認する資料" />

      {!compact && !toolApp && !request.toolInstall && request.body && (
        <Clamp lines={bodyLines(request.kind)} more={request.kind !== "plan_review"}>
          <MessageText className="ask-body" text={request.body} />
        </Clamp>
      )}
      {open && request.kind === "plan_review" && (
        <ActionPlace slot={slot}>
          {slot && <span className="note-left">ステップごとに、CEOの承認が必要かを選べます。</span>}
          <div className="btns">
            <button
              type="button"
              className="btn primary"
              onClick={() => nav.open({ kind: "plan", requestId: request.id })}
            >
              計画書を確認
            </button>
          </div>
        </ActionPlace>
      )}

      {open && (request.kind === "stage_approval" || request.kind === "completion_approval") && (
        <ActionPlace slot={slot}>
          <textarea
            ref={back.ref}
            className="ask-input"
            aria-label="コメント（差し戻すときは理由）"
            placeholder="コメント（差し戻すときは、直してほしい点を書きます）"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
          {back.note}
          <ActionButtons slot={slot}>
            <button
              type="button"
              className="btn primary"
              disabled={busy}
              onClick={() => void decide({ decision: "approve", comment })}
            >
              承認
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={back.press(() => decide({ decision: "return", comment }))}
            >
              差し戻し
            </button>
            {request.kind === "stage_approval" && !project && !cancelling && (
              <button type="button" className="btn danger quiet" disabled={busy} onClick={() => setCancelling(true)}>
                中止
              </button>
            )}
          </ActionButtons>
        </ActionPlace>
      )}

      {open && request.kind === "stage_approval" && cancelling && (
        <div className="controls confirm">
          <p className="confirm-text">
            プロジェクトを中止します。依頼中の作業を取り消し、部長が中止時点の実績書を作って資料室に保管します。
            中止したプロジェクトは再開できません。コメントは中止の理由として部長に伝わります。
          </p>
          <div className="btns">
            <button
              type="button"
              className="btn"
              aria-label="戻る（中止しない）"
              disabled={busy}
              onClick={() => setCancelling(false)}
            >
              戻る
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
        <ActionPlace slot={slot}>
          <textarea
            ref={reply.ref}
            className="ask-input"
            aria-label="回答"
            placeholder="回答を書きます"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
          {reply.note}
          <ActionButtons slot={slot}>
            <button
              type="button"
              className="btn primary"
              disabled={busy}
              onClick={reply.press(() => decide({ decision: "answer", comment }))}
            >
              回答
            </button>
          </ActionButtons>
        </ActionPlace>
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
                  onChange={() => setPicked(String(i))}
                />
                <span>{o.label}</span>
                {o.impact && <span className="impact">{o.impact}</span>}
              </label>
            ))}
          </fieldset>
          <ActionPlace slot={slot}>
            <textarea
              ref={back.ref}
              className="ask-input"
              aria-label="コメント（差し戻すときは理由）"
              placeholder="コメント（差し戻すときは、見直してほしい点を書きます）"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
            />
            {back.note}
            <ActionButtons slot={slot}>
              <button
                type="button"
                className="btn primary"
                disabled={busy || choice === undefined}
                onClick={() => void decide({ decision: "choose", choice, comment })}
              >
                決定
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={back.press(() => decide({ decision: "return", comment }))}
              >
                差し戻し
              </button>
            </ActionButtons>
          </ActionPlace>
        </>
      )}

      {request.toolInstall && request.kind === "tool_install" && (
        <InstallCard
          request={request}
          t={request.toolInstall}
          compact={compact}
          busy={busy}
          comment={comment}
          setComment={setComment}
          decide={decide}
          slot={slot}
        />
      )}
      {request.toolInstall && request.kind === "tool_use" && (
        <UseCard
          request={request}
          t={request.toolInstall}
          busy={busy}
          comment={comment}
          setComment={setComment}
          decide={decide}
          slot={slot}
        />
      )}
      {toolApp && <ToolApplicationFields a={toolApp} />}
      {open && toolApp && (
        <ToolApplicationActions
          a={toolApp}
          busy={busy}
          comment={comment}
          setComment={setComment}
          decide={decide}
          slot={slot}
        />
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
              <dt>使うドメイン</dt>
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

      {open && request.kind === "application" && !toolApp && (
        <p className="ask-body">
          外部サービスの閲覧の申請は、AIDC の更新で除きました。Web で読むものは権限「WebSearch・WebFetch」で読みます。
        </p>
      )}

      {open && request.kind === "staffing" && request.staffing && (
        <>
          {request.staffing.steps.length > 0 && (
            <p className="ask-note">
              人員待ちのステップ：{request.staffing.steps.map((n) => `ステップ${n}`).join("・")}
            </p>
          )}
          <ActionPlace slot={slot}>
            <textarea
              className="ask-input"
              aria-label="部長へのコメント"
              placeholder="部長へのコメント（任意）"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
            />
            <ActionButtons slot={slot}>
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
                追加を完了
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
                  部署を開く
                </button>
              )}
            </ActionButtons>
          </ActionPlace>
          <p className="ask-note">
            雇用・配属したら「追加を完了」を押してください。それまで該当のステップは人員待ちです。
          </p>
        </>
      )}

      {open && request.kind === "report" && (
        <ActionPlace slot={slot}>
          <div className="btns">
            <button
              type="button"
              className="btn primary"
              disabled={busy}
              onClick={() => void decide({ decision: "acknowledge" })}
            >
              確認しました
            </button>
          </div>
        </ActionPlace>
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
      <ActionPlace slot={error ? slot : undefined}>
        <Notice text={error?.text} />
      </ActionPlace>
    </article>
  );
}

import {
  APPROVAL_ORIGIN,
  type ApprovalOrigin,
  afterLabel,
  initialApprovals,
  type ProjectDetail,
  type SettingsResponse,
} from "@aidc/shared";
import { useEffect, useState } from "react";
import { useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { useKept } from "./kept-text.ts";
import { personHandle, personName, REQUEST_STATUS } from "./labels.ts";
import { MessageText } from "./Markdown.tsx";
import { PlanFlow } from "./PlanFlow.tsx";
import { useDecide } from "./RequestCard.tsx";
import { Notice, Sheet, useNeedText } from "./ui.tsx";

/**
 * 計画書の確認。ステップごとに「CEOの承認が必要か」を選んで承認するか、指摘を付けて差し戻す。
 * 初期値は、前に承認した版でCEOが選んだステップ（計画の変更）と、部長が勧めたステップ（設定 › 実行管理。要件 Q060）
 */
export function PlanReview({ requestId, onBack }: { requestId: string; onBack?: () => void }) {
  const { org, inbox, nav } = useApp();
  const request = inbox?.find((r) => r.id === requestId);
  const project = useLive<ProjectDetail>(request?.projectId ? `/api/projects/${request.projectId}` : null, [
    "projects",
  ]);
  const run = project.data?.run;
  // 確認するのは依頼に付いた計画書。実行中の計画の変更なら、いまの計画書とは別の版になる
  const plan = [run?.proposedPlan, run?.plan].find((p) => p && p.id === request?.planId) ?? run?.plan;
  const change = Boolean(run?.proposedPlan && run.proposedPlan.id === request?.planId);
  const settings = useLive<SettingsResponse>("/api/settings", ["settings"]);
  const [approval, setApproval] = useState<Set<string>>(new Set());
  const [origins, setOrigins] = useState<Map<string, ApprovalOrigin>>(new Map());
  const [comment, setComment] = useKept(`request:${requestId}`);
  const planId = plan?.id;
  const open = request?.status === "open" && plan?.id === request.planId;
  const ready = Boolean(plan && settings.data);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 計画書が変わったときだけ初期値に戻す
  useEffect(() => {
    if (!plan || !settings.data) return;
    if (!open) {
      // 決めたあとの計画書は、CEOが選んだとおりに示す
      setApproval(new Set(plan.steps.filter((s) => s.needsApproval && s.status !== "done").map((s) => s.id)));
      setOrigins(new Map());
      return;
    }
    const first = initialApprovals(
      plan.steps,
      change ? run?.plan?.steps : undefined,
      settings.data.values["run.approvalHint"] !== "0",
    );
    setApproval(new Set(first.keys()));
    setOrigins(first);
  }, [planId, open, ready]);

  const decision = useDecide(request, () => {
    setComment("");
    if (onBack) onBack();
    else nav.close();
  });

  const back = useNeedText(comment, "直してほしい点を、コメントに書いてください。");
  const footer = open ? (
    <>
      <span className="note-left">差し戻すときは、直してほしい点をコメントに書きます。</span>
      <button
        type="button"
        className="btn"
        disabled={decision.busy}
        onClick={back.press(() => decision.decide({ decision: "return", comment }))}
      >
        差し戻し
      </button>
      <button
        type="button"
        className="btn primary"
        disabled={decision.busy}
        onClick={() => void decision.decide({ decision: "approve", comment, approvalStepIds: [...approval] })}
      >
        承認
      </button>
    </>
  ) : undefined;

  return (
    <Sheet
      title={change ? "計画の変更の確認" : "計画書の確認"}
      sub={project.data ? `${project.data.title}・第${plan?.revision ?? "-"}版` : undefined}
      onClose={nav.close}
      onBack={onBack}
      footer={footer}
      wide
    >
      {!request && <p className="muted">この依頼は見つかりません。</p>}
      {request && !open && <p className="muted">この計画書は{REQUEST_STATUS[request.status]}です。</p>}
      <Notice text={project.error} />
      {plan && (
        <>
          <div className="section">
            <h3>{change ? "変更の理由と概要" : "計画の概要"}</h3>
            <MessageText text={plan.summary} />
          </div>
          <div className="section">
            <h3>ステップ</h3>
            <p className="muted small">
              矢印の順に進みます。同じ列のステップは、同時に進められます。
              {change && "完了済み（引き継ぎ）のステップは完了として示します。"}
            </p>
            <PlanFlow plan={plan} label="計画書のステップの流れ" />
            <p>
              印を付けたステップは、終わったところでCEOの承認を待ちます。
              {open && origins.size > 0 && "前の版で選んだものと部長が勧めたものには、印を付けてあります。"}
            </p>
            <table className="t">
              <thead>
                <tr>
                  <th>No.</th>
                  <th>ステップ</th>
                  <th>先に完了するステップ</th>
                  <th>担当</th>
                  <th>成果物・確認方法</th>
                  <th>書いてよい場所</th>
                  <th>CEOの承認</th>
                </tr>
              </thead>
              <tbody>
                {plan.steps.map((s) => (
                  <tr key={s.id}>
                    <td className="num">{s.seq}</td>
                    <td>
                      <b className="strong">{s.title}</b>
                      {s.detail && <MessageText className="sub" text={s.detail} />}
                    </td>
                    <td className="nowrap">{afterLabel(s.after)}</td>
                    <td className="nowrap">
                      {s.assigneeId ? personName(org, s.assigneeId) : <span className="state wait">人員待ち</span>}
                      <div className="handle">{personHandle(org, s.assigneeId)}</div>
                    </td>
                    <td>
                      <div className="pre">{s.deliverable}</div>
                      <div className="sub pre">確認：{s.checkMethod}</div>
                    </td>
                    <td>{s.area ? <span className="path">{s.area}</span> : <span className="muted">指定なし</span>}</td>
                    <td>
                      {s.status === "done" ? (
                        <span className="muted nowrap">完了済み（引き継ぎ）</span>
                      ) : (
                        <label className="inline-check">
                          <input
                            type="checkbox"
                            className="chk"
                            checked={approval.has(s.id)}
                            disabled={!open}
                            aria-label={`ステップ${s.seq}にCEOの承認を求める`}
                            onChange={(e) => {
                              const next = new Set(approval);
                              if (e.target.checked) next.add(s.id);
                              else next.delete(s.id);
                              setApproval(next);
                            }}
                          />
                          必要
                          {origins.has(s.id) && (
                            <span className="muted small nowrap">{APPROVAL_ORIGIN[origins.get(s.id) ?? "hint"]}</span>
                          )}
                        </label>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {open && (
            <div className="section">
              <h3>コメント</h3>
              <textarea
                ref={back.ref}
                className="wide-input"
                aria-label="コメント"
                placeholder="例：ステップ2の見本は、社内の定例会議を題材にしてください。"
                value={comment}
                onChange={(e) => setComment(e.target.value)}
              />
              {back.note}
            </div>
          )}
          <Notice text={decision.error?.text} />
        </>
      )}
    </Sheet>
  );
}

import {
  APPROVAL_ORIGIN,
  type ApprovalOrigin,
  afterLabel,
  initialApprovals,
  type NeedAnswer,
  type ProjectDetail,
  type SettingsResponse,
} from "@aidc/shared";
import { useEffect, useState } from "react";
import { useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { useKept } from "./kept-text.ts";
import { personName, REQUEST_STATUS } from "./labels.ts";
import { MessageText } from "./Markdown.tsx";
import { PlanFlow } from "./PlanFlow.tsx";
import { firstAnswer, PlanPreparations, PlanShortages } from "./PlanNeeds.tsx";
import { useDecide } from "./RequestCard.tsx";
import { Icon, Notice, Sheet, useNeedText } from "./ui.tsx";

/**
 * 計画書の確認。ステップごとに「CEOの承認が必要か」を選んで承認するか、指摘を付けて差し戻す。
 * 初期値は、前に承認した版でCEOが選んだステップ（計画の変更）と、部長が勧めたステップ（設定 › 実行。要件 Q060）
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
  /** 詳細を開いているステップ */
  const [shown, setShown] = useState<Set<string>>(new Set());
  /** 足りない権限への答え（選ぶ前のものは、初めの選択） */
  const [picked, setPicked] = useState<Record<string, NeedAnswer>>({});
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

  const shortages = open ? (plan?.shortages ?? []) : [];
  const answers: Record<string, NeedAnswer> = {};
  for (const s of shortages) {
    const had = picked[s.key];
    const a = had && s.options.includes(had) ? had : firstAnswer(s);
    if (a) answers[s.key] = a;
  }
  const refused = shortages.some((s) => answers[s.key] === "no");
  // スマホでは選べない許し方だけが残るとき
  const unanswered = shortages.some((s) => !answers[s.key]);
  const decision = useDecide(request, () => {
    setComment("");
    if (onBack) onBack();
    else nav.close();
  });

  const back = useNeedText(comment, "直してほしい点を、コメントに書いてください。");
  const waits = (plan?.steps ?? []).filter((x) => x.status !== "done" && approval.has(x.id)).map((x) => x.seq);
  const footer = open ? (
    <div className="act-slot plan-act">
      {/* 途中でどこで止まるかを、選んだ印に合わせて示す */}
      <p className="plan-result" role="status">
        {refused ? (
          "許可しない権限があるため、承認できません。差し戻して、別のやり方を頼みます。"
        ) : unanswered ? (
          "会社全体の許可が要る権限があるため、承認は PC で行います。"
        ) : (
          <>
            CEOの承認を待つステップ：{waits.length ? waits.join("、") : "なし"}
            {shortages.length > 0 && "。承認すると、選んだ権限を付与して作業を始めます。"}
          </>
        )}
      </p>
      {back.note}
      <Notice text={decision.error?.text} />
      <textarea
        ref={back.ref}
        className="ask-input"
        aria-label="コメント"
        placeholder="コメント（差し戻すときは必ず書きます）"
        value={comment}
        onChange={(e) => setComment(e.target.value)}
      />
      <div className="btns">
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
          disabled={decision.busy || refused || unanswered}
          onClick={() =>
            void decision.decide({ decision: "approve", comment, approvalStepIds: [...approval], needs: answers })
          }
        >
          承認
        </button>
      </div>
    </div>
  ) : undefined;
  const allOpen = Boolean(plan?.steps.length) && plan?.steps.every((x) => shown.has(x.id));
  const toggle = (set: Set<string>, id: string) => {
    const next = new Set(set);
    if (!next.delete(id)) next.add(id);
    return next;
  };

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
          {shortages.length > 0 && (
            <PlanShortages
              list={shortages}
              answers={answers}
              onChange={(k, a) => setPicked((p) => ({ ...p, [k]: a }))}
            />
          )}
          {open && project.data && <PlanPreparations project={project.data} />}
          <div className="section">
            <h3>ワークフロー</h3>
            <p className="muted small">
              矢印の順に進みます。同じ列のステップは、同時に進められます。
              {change && "完了済み（引き継ぎ）のステップは完了として示します。"}
            </p>
            <PlanFlow plan={plan} label="計画書のワークフロー" />
          </div>
          <div className="section">
            <div className="ps-head">
              <h3>CEOの承認を待つステップ</h3>
              <button
                type="button"
                className="link"
                onClick={() => setShown(allOpen ? new Set() : new Set(plan.steps.map((x) => x.id)))}
              >
                {allOpen ? "詳細をすべてたたむ" : "詳細をすべて開く"}
              </button>
            </div>
            <p className="muted small">
              印を付けたステップは、終わったところでCEOの承認を待ちます。
              {open && origins.size > 0 && "前の版で選んだものと部長が勧めたものには、印を付けてあります。"}
            </p>
            <ul className="ps-list">
              {plan.steps.map((s) => (
                <li key={s.id} className="ps">
                  <div className="ps-main">
                    <button
                      type="button"
                      className="ps-name"
                      aria-expanded={shown.has(s.id)}
                      onClick={() => setShown(toggle(shown, s.id))}
                    >
                      <Icon name="sortDown" />
                      <span className="num">{s.seq}</span>
                      <b>{s.title}</b>
                    </button>
                    {!shown.has(s.id) && <p className="ps-out">成果物：{s.deliverable}</p>}
                  </div>
                  <span className="ps-who">
                    {s.assigneeId ? personName(org, s.assigneeId) : <span className="state wait">人員待ち</span>}
                  </span>
                  <span className="ps-ask">
                    {s.status === "done" ? (
                      <span className="muted">完了済み（引き継ぎ）</span>
                    ) : (
                      <label className="inline-check">
                        <input
                          type="checkbox"
                          className="chk"
                          checked={approval.has(s.id)}
                          disabled={!open}
                          aria-label={`ステップ${s.seq}にCEOの承認を求める`}
                          onChange={() => setApproval(toggle(approval, s.id))}
                        />
                        CEOの承認
                        {origins.has(s.id) && (
                          <span className="muted small nowrap">{APPROVAL_ORIGIN[origins.get(s.id) ?? "hint"]}</span>
                        )}
                      </label>
                    )}
                  </span>
                  {shown.has(s.id) && (
                    <dl className="ask-fields ps-more">
                      {s.detail && (
                        <>
                          <dt>内容</dt>
                          <dd>
                            <MessageText text={s.detail} />
                          </dd>
                        </>
                      )}
                      <dt>成果物</dt>
                      <dd className="pre">{s.deliverable}</dd>
                      <dt>確認方法</dt>
                      <dd className="pre">{s.checkMethod}</dd>
                      <dt>先に完了するステップ</dt>
                      <dd>{afterLabel(s.after)}</dd>
                      <dt>書き込み先</dt>
                      <dd>{s.area ? <span className="path">{s.area}</span> : "指定なし"}</dd>
                      {s.needs && (
                        <>
                          <dt>要る権限</dt>
                          <dd>
                            {s.needs.length
                              ? s.needs.map((n, i) => (
                                  <span key={n.label}>
                                    {i > 0 && "、"}
                                    {n.command ? <code>{n.label}</code> : n.label}
                                    {n.missing && "（足りない）"}
                                  </span>
                                ))
                              : "なし"}
                          </dd>
                        </>
                      )}
                    </dl>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
    </Sheet>
  );
}

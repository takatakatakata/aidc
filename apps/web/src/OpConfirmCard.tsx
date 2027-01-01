import type { OpConfirm, OpScope } from "@aidc/shared";
import { useState } from "react";
import { ApiError, call, errorText } from "./api.ts";
import { useApp } from "./context.tsx";
import { useKept } from "./kept-text.ts";
import { personName, when } from "./labels.ts";
import { ActionButtons, ActionPlace, Notice } from "./ui.tsx";

/** 権限プロンプト（Q123）：社員が範囲の外の操作をしようとしている。答えるまで社員は待つ（30分を過ぎたら作業を区切る） */

export const SCOPES: [OpScope, string, string][] = [
  ["once", "この1回", "この操作だけを許可します"],
  ["task", "この作業の間", "この社員が、この作業の間に同じ操作をしたら通します"],
  [
    "project",
    "このプロジェクトでは今後も",
    "このプロジェクトの社員が同じ操作をしたら通します。プロジェクトの詳細で取り消せます",
  ],
];
const SCOPE_LABEL = Object.fromEntries(SCOPES.map(([k, l]) => [k, l])) as Record<OpScope, string>;

/** 範囲の説明。サンドボックスの中のコマンドに許可するドメインを足す操作は、ドメインごとに効く（Q123 (6)、v0.112） */
function scopeNote(c: { tool: string; unsandboxed: boolean; domains: string[] }, k: OpScope, note: string): string {
  // MCP の操作は、渡す内容によらず操作ごとに効く（M27 段階C）
  if (c.tool.startsWith("mcp__") && k !== "once")
    return note.replace("同じ操作をしたら通します", "この操作をしたら、渡す内容が違っても通します");
  if (c.unsandboxed || c.domains.length === 0 || k === "once") return note;
  const d = c.domains.join("、");
  return k === "task"
    ? `この社員が、この作業の間に ${d} へ通信するサンドボックスの中のコマンドは、コマンドが違っても通します`
    : `このプロジェクトの社員が ${d} へ通信するサンドボックスの中のコマンドは、コマンドが違っても通します。プロジェクトの詳細で取り消せます`;
}

export const isOpenOp = (c: OpConfirm) => c.status === "open" || c.status === "paused";

export function doneText(c: OpConfirm) {
  if (c.status === "allowed") return `${when(c.decidedAt)} に許可しました（${c.scope ? SCOPE_LABEL[c.scope] : ""}）`;
  if (c.status === "denied") return `${when(c.decidedAt)} に却下しました${c.comment ? `：${c.comment}` : ""}`;
  return "作業が止まったため、取り下げました";
}

/** slot はプロジェクトの詳細の下に止めた帯（要件 Q078 (3)）。詳細の中ではプロジェクトの名前を省く */
export function OpConfirmCard({ confirm: c, slot }: { confirm: OpConfirm; slot?: HTMLElement | null }) {
  const inProject = slot !== undefined;
  const { org, nav, reloadOps } = useApp();
  const [scope, setScope] = useState<OpScope>("once");
  const [comment, setComment] = useKept(`op:${c.id}`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; stale: boolean }>();
  const open = isOpenOp(c);
  const who = personName(org, c.employeeId);
  const answer = async (allow: boolean) => {
    setBusy(true);
    setError(undefined);
    try {
      // サンドボックスの外で動く操作を許すときは、スマホでは本人確認を求める入口を通す
      const path = allow && (c.unsandboxed || c.domains.length > 0) ? "allow-outside" : "answer";
      await call("POST", `/api/op-confirms/${c.id}/${path}`, { version: c.version, allow, scope, comment });
      setComment("");
      reloadOps();
    } catch (e) {
      setError({ text: errorText(e), stale: e instanceof ApiError && e.stale });
      if (e instanceof ApiError && e.stale) reloadOps();
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className={open ? "ask open" : "ask"} aria-label={`権限プロンプト：${c.label}`}>
      <div className="ask-head">
        <span className="kind ceo">権限プロンプト</span>
        <b>{c.label}</b>
      </div>
      <dl className="ask-fields">
        <dt>社員</dt>
        <dd>
          {who}（{c.role === "manager" ? "部長" : "メンバー"}）
        </dd>
        {inProject ? (
          c.stepSeq !== null && (
            <>
              <dt>作業</dt>
              <dd>ステップ{c.stepSeq}</dd>
            </>
          )
        ) : (
          <>
            <dt>プロジェクト</dt>
            <dd>
              <button type="button" className="link" onClick={() => nav.open({ kind: "project", id: c.projectId })}>
                {c.projectTitle}
              </button>
              {c.stepSeq !== null && `・ステップ${c.stepSeq}`}
            </dd>
          </>
        )}
        {c.byRule && (
          <>
            <dt>届いた理由</dt>
            <dd>許可ルールが「確認」のため</dd>
          </>
        )}
        {c.reason && (
          <>
            <dt>理由</dt>
            <dd>{c.reason}</dd>
          </>
        )}
      </dl>
      {c.detail && <pre className="op-detail">{c.detail}</pre>}
      {c.domains.length > 0 && (
        <p className={open ? "op-warn" : "from"}>
          このコマンドだけ、許していない通信先（{c.domains.join("、")}
          ）に通信します。外へデータを送れるため、通信先と中身を確認してから許可してください。
        </p>
      )}
      {open && c.unsandboxed && (
        <p className="op-warn">
          サンドボックスの外で動きます。この Mac
          のファイルと通信に、制限なく届きます。中身を確認してから許可してください。
        </p>
      )}
      {c.status === "open" && c.waitUntil && (
        <p className="from">{when(c.waitUntil)} まで待ちます。過ぎても、答えると続きから再開します。</p>
      )}
      {c.status === "paused" && (
        <p className="from">返事を待つ時間を過ぎたため、作業を区切っています。答えると続きから再開します。</p>
      )}
      {open && (
        <>
          {c.byRule ? (
            <p className="from">
              「確認」のルールがあるため、毎回確認します。省くには、許可ルールを「許可」に変えます。
            </p>
          ) : (
            <fieldset className="ask-options tight" aria-label="許可の範囲">
              {SCOPES.map(([k, label, note]) => (
                <label key={k} className={scope === k ? "opt on" : "opt"}>
                  <input type="radio" name={`scope-${c.id}`} checked={scope === k} onChange={() => setScope(k)} />
                  <span>{label}</span>
                  {/* 範囲を選ぶと、何が通るようになるかをその場に示す */}
                  {scope === k && <span className="impact">{scopeNote(c, k, note)}</span>}
                </label>
              ))}
            </fieldset>
          )}
          <ActionPlace slot={slot}>
            <textarea
              className="ask-input"
              aria-label="却下の理由"
              placeholder="却下するときは理由を書きます（社員に伝わります）"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
            />
            <ActionButtons slot={slot}>
              <button type="button" className="btn primary" disabled={busy} onClick={() => void answer(true)}>
                許可
              </button>
              <button type="button" className="btn" disabled={busy} onClick={() => void answer(false)}>
                却下
              </button>
            </ActionButtons>
          </ActionPlace>
        </>
      )}
      {!open && <p className="done">{doneText(c)}</p>}
      <ActionPlace slot={error ? slot : undefined}>
        <Notice text={error?.text} onRetry={error?.stale ? reloadOps : undefined} />
      </ActionPlace>
    </article>
  );
}

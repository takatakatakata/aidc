import type { HistoryResponse, OpRule, ProjectDetail } from "@aidc/shared";
import { useId, useState } from "react";
import { FENCE_KEEPS, FENCES, PERMISSION_MODES } from "./AccessTab.tsx";
import { ApiError, call, errorText, useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { ProjectDevices } from "./IphoneApp.tsx";
import { personName, when } from "./labels.ts";
import { SCOPES } from "./OpConfirmCard.tsx";
import { Field } from "./Projects.tsx";
import { Notice } from "./ui.tsx";

// 権限プロンプト（Q123）：プロジェクトの権限モードと許可ルールの決まり、社員の操作の記録

const SCOPE_LABEL = Object.fromEntries(SCOPES.map(([k, l]) => [k, l]));

/** プロジェクトの権限モード（会社全体の既定を上書きする）と、CEOが許した操作の決まり */
export function ProjectPermission({ project: p }: { project: ProjectDetail }) {
  const { org } = useApp();
  const id = useId();
  const rules = useLive<OpRule[]>(`/api/projects/${p.id}/op-rules`, ["projects", "inbox"]);
  const [error, setError] = useState<{ text: string; stale: boolean }>();
  const [busy, setBusy] = useState(false);
  const act = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await f();
      void rules.reload();
    } catch (e) {
      setError({ text: errorText(e), stale: e instanceof ApiError && e.stale });
    } finally {
      setBusy(false);
    }
  };
  const company = PERMISSION_MODES.find(([k]) => k === (p.permissionMode ? "" : p.permissionModeEffective))?.[1];
  const options: [string, string][] = [
    ["", p.permissionMode ? "会社全体の既定" : `会社全体の既定（${company ?? ""}）`],
    ...PERMISSION_MODES.map(([k, l]) => [k, l] as [string, string]),
  ];
  const list = rules.data ?? [];
  return (
    <section className="pd-sec" aria-labelledby={`${id}-h`}>
      <h3 id={`${id}-h`}>権限プロンプト</h3>
      <Field
        label="権限モード"
        id={`${id}-mode`}
        help={`${PERMISSION_MODES.find(([k]) => k === p.permissionModeEffective)?.[2] ?? ""}変えたものは、次に社員が動くときから使います。`}
      >
        <div className="seg" id={`${id}-mode`}>
          {options.map(([v, label]) => (
            <button
              key={v || "default"}
              type="button"
              className={p.permissionMode === v ? "active" : ""}
              aria-pressed={p.permissionMode === v}
              disabled={busy}
              onClick={() => void act(() => call("PUT", `/api/projects/${p.id}/permission-mode`, { mode: v }))}
            >
              {label}
            </button>
          ))}
        </div>
      </Field>
      <ProjectFence project={p} busy={busy} act={act} />
      <ProjectDevices project={p} busy={busy} act={act} />
      <h4 className="sub-h">許可ルール</h4>
      {list.length === 0 ? (
        <p className="muted">「この作業の間」「このプロジェクトでは今後も」で許した操作はありません。</p>
      ) : (
        <ul className="plain-list">
          {list.map((r) => (
            <li key={r.id}>
              <span className="op-rule">
                <span>{r.label}</span>
                <span className="sub">
                  {SCOPE_LABEL[r.scope]}
                  {r.employeeId && `・${personName(org, r.employeeId)}`}・{when(r.createdAt)}・通した回数 {r.uses}
                </span>
              </span>
              <button
                type="button"
                className="btn sm"
                disabled={busy}
                aria-label={`${r.label}の許可の取り消し`}
                onClick={() => void act(() => call("DELETE", `/api/op-rules/${r.id}`))}
              >
                取り消し
              </button>
            </li>
          ))}
        </ul>
      )}
      <Notice text={error?.text} onRetry={error?.stale ? () => void rules.reload() : undefined} />
      <OpRecords projectId={p.id} />
    </section>
  );
}

/** サンドボックスなしで守られなくなるもの（選ぶ前に示す。Q124） */
const NONE_RISKS = [
  "AIDC の合言葉と保存データ（社員のコマンドから読める）",
  "あなたのファイル（書類・写真・ほかのアプリのデータを読み書きできる）",
  "ほかのプロジェクトのフォルダ",
  "外への送信（コマンドからどこへでも送れる）",
];

/** プロジェクトのサンドボックス（会社全体の既定を上書きする。サンドボックスなしは守られなくなるものを確かめてから選ぶ。Q124） */
function ProjectFence({
  project: p,
  busy,
  act,
}: {
  project: ProjectDetail;
  busy: boolean;
  act: (f: () => Promise<unknown>) => Promise<void>;
}) {
  const id = useId();
  const [asking, setAsking] = useState(false);
  const [checked, setChecked] = useState(false);
  const put = (fence: string, confirmed?: boolean) =>
    act(() => call("PUT", `/api/projects/${p.id}/fence`, { fence, ...(confirmed && { confirmed }) }));
  const company = FENCES.find(([k]) => k === (p.fence ? "" : p.fenceEffective))?.[1];
  const options: [string, string][] = [
    ["", p.fence ? "会社全体の既定" : `会社全体の既定（${company ?? ""}）`],
    ...FENCES.map(([k, l]) => [k, l] as [string, string]),
  ];
  // 外部への送信を止めているときは、サンドボックスなしを「広い」として動かす
  const narrowed = p.fence === "none" && p.fenceEffective !== "none";
  const help = narrowed
    ? "外部への送信を「権限のとおり」にしていないため、サンドボックス「広い」として動いています。"
    : `${FENCES.find(([k]) => k === p.fenceEffective)?.[2] ?? ""}変えたものは、次に社員が動くときから使います。`;
  return (
    <>
      <Field label="サンドボックス" id={`${id}-fence`} help={help}>
        <div className="seg" id={`${id}-fence`}>
          {options.map(([v, label]) => (
            <button
              key={v || "default"}
              type="button"
              className={p.fence === v ? "active" : ""}
              aria-pressed={p.fence === v}
              disabled={busy}
              onClick={() => {
                if (v === "none" && p.fence !== "none") {
                  setAsking(true);
                  setChecked(false);
                  return;
                }
                setAsking(false);
                void put(v);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </Field>
      {asking && (
        <section className="risk-confirm" aria-labelledby={`${id}-risk`}>
          <p className="risk-h" id={`${id}-risk`}>
            このプロジェクトをサンドボックスなしにします
          </p>
          <p>社員のコマンドをサンドボックスの外で動かします。次のものが守られなくなります。</p>
          <ul className="risk-list">
            {NONE_RISKS.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
          <p className="muted">
            残る守りは権限モードだけです（Manual では、コマンドのたびに確認が届きます。auto
            では分類器が判断します）。ファイルの道具の範囲は変わりません。
          </p>
          <label className="inline-check">
            <input type="checkbox" className="chk" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
            守られなくなるものを確認しました
          </label>
          <div className="row-actions">
            <button
              type="button"
              className="btn danger"
              disabled={!checked || busy}
              onClick={() => {
                setAsking(false);
                void put("none", true);
              }}
            >
              サンドボックスなしにする
            </button>
            <button type="button" className="btn" onClick={() => setAsking(false)}>
              キャンセル
            </button>
          </div>
        </section>
      )}
      {!asking && p.fenceEffective !== "none" && <p className="muted small">{FENCE_KEEPS}</p>}
    </>
  );
}

/** 操作の記録：実行したコマンド、止められた操作、確認と答え（新しい順） */
export function OpRecords({ projectId, employeeId }: { projectId?: string; employeeId?: string }) {
  const q = new URLSearchParams({ category: "operation", limit: "30" });
  if (projectId) q.set("projectId", projectId);
  if (employeeId) q.set("employeeId", employeeId);
  const res = useLive<HistoryResponse>(`/api/history?${q}`, ["runs", "inbox", "projects"]);
  const items = res.data?.items ?? [];
  return (
    <>
      <h4 className="sub-h">操作の記録</h4>
      <Notice text={res.error} />
      {res.data && items.length === 0 && <p className="muted">まだ記録はありません。</p>}
      {items.length > 0 && (
        <ul className="op-log">
          {items.map((h) => (
            <li key={h.id}>
              <span className="when">{when(h.at)}</span>
              <span className="what">
                {!employeeId && h.actorName && <b>{h.actorName}</b>}
                {!projectId && h.projectTitle && <span className="sub">{h.projectTitle}</span>}
                <span className="text">{h.summary}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

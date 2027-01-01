import type { HistoryResponse, OpRule, ProjectDetail } from "@aidc/shared";
import { type ReactNode, useId, useState } from "react";
import { FENCE_KEEPS, FENCES, PERMISSION_MODES } from "./AccessTab.tsx";
import { ProjectAssets } from "./Assets.tsx";
import { ApiError, call, errorText, useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { ProjectDevices } from "./IphoneApp.tsx";
import { personName, when } from "./labels.ts";
import { SCOPES } from "./OpConfirmCard.tsx";
import { ProjectRulesRow, ProjectTrials } from "./PermissionRules.tsx";
import { isPhone } from "./phone.ts";
import { ChoiceEdit, SettingRow } from "./SettingRow.tsx";
import { Notice } from "./ui.tsx";

// 権限プロンプト（Q123）：プロジェクトの権限モードと「今後も許可」した操作、社員の操作の記録

const SCOPE_LABEL = Object.fromEntries(SCOPES.map(([k, l]) => [k, l]));

/** 設定の変更を送り、断られた理由をその場に出す */
type Act = (f: () => Promise<unknown>) => Promise<boolean>;

/** プロジェクトの設定（要件 Q078 (4)）：権限モード、サンドボックス、許可ルール、標準で試す、実機での確認、使う素材、操作の記録 */
export function ProjectSettings({ project: p }: { project: ProjectDetail }) {
  const [error, setError] = useState<{ text: string; stale: boolean }>();
  const [busy, setBusy] = useState(false);
  const rules = useLive<OpRule[]>(`/api/projects/${p.id}/op-rules`, ["projects", "inbox"]);
  const act: Act = async (f) => {
    setBusy(true);
    setError(undefined);
    try {
      await f();
      return true;
    } catch (e) {
      setError({ text: errorText(e), stale: e instanceof ApiError && e.stale });
      return false;
    } finally {
      setBusy(false);
    }
  };
  // 断られた理由は、押した「保存」のすぐ下に出す
  const notice = <Notice text={error?.text} />;
  return (
    <div className="set-rows">
      <PermissionMode project={p} busy={busy} act={act} notice={notice} />
      <ProjectFence project={p} busy={busy} act={act} notice={notice} />
      <ProjectRulesRow projectId={p.id} />
      <Remembered list={rules.data ?? []} busy={busy} act={act} reload={() => void rules.reload()} />
      <ProjectTrials project={p} busy={busy} act={act} notice={notice} />
      <ProjectDevices project={p} busy={busy} act={act} notice={notice} />
      <ProjectAssets project={p} />
      <SettingRow label="操作の記録" value={null}>
        <OpRecords projectId={p.id} bare />
      </SettingRow>
    </div>
  );
}

type Part = { project: ProjectDetail; busy: boolean; act: Act; notice: ReactNode };

const NEXT_RUN = "変更は、次に社員が動くときから使います。";
/** スマホ・タブレットからは狭める変更だけができる（実行サービスも断る。Q123・Q124） */
const PC_ONLY = "広げる変更と、会社全体の既定に戻す変更は、PCで行います。";

/** 権限モード（会社全体の既定を上書きする） */
function PermissionMode({ project: p, busy, act, notice }: Part) {
  const phone = isPhone();
  const name = (k: string) => PERMISSION_MODES.find(([v]) => v === k)?.[1] ?? k;
  return (
    <SettingRow
      label="権限モード"
      value={p.permissionMode ? name(p.permissionMode) : `会社全体の既定（${name(p.permissionModeEffective)}）`}
      edit={(close) => (
        <>
          <ChoiceEdit
            label="権限モード"
            value={p.permissionMode}
            busy={busy}
            note={phone ? `${NEXT_RUN}${PC_ONLY}` : NEXT_RUN}
            choices={[
              {
                value: "",
                label: p.permissionMode ? "会社全体の既定" : `会社全体の既定（${name(p.permissionModeEffective)}）`,
                disabled: phone,
              },
              ...PERMISSION_MODES.map(([value, label, note, more]) => ({
                value,
                label,
                note,
                more,
                disabled: phone && value !== "ask",
              })),
            ]}
            onCancel={close}
            onSave={(mode) =>
              void act(() => call("PUT", `/api/projects/${p.id}/permission-mode`, { mode })).then((ok) => ok && close())
            }
          />
          {notice}
        </>
      )}
    />
  );
}

/** サンドボックスなしで守られなくなるもの（選ぶ前に示す。Q124） */
const NONE_RISKS = [
  "AIDC の認証情報と保存データ（社員のコマンドから読める）",
  "あなたのファイル（書類・写真・ほかのアプリのデータを読み書きできる）",
  "ほかのプロジェクトのフォルダ",
  "外部への送信（コマンドからどこへでも送れる）",
];

/** サンドボックスなしを選ぶ前の確認（相談役の案の実行でも使う） */
export function NoFenceRisk({
  what,
  checked,
  onCheck,
}: {
  /** 対象の呼び方（例：プロジェクト「…」） */
  what: string;
  checked: boolean;
  onCheck(v: boolean): void;
}) {
  const id = useId();
  return (
    <section className="risk-confirm" aria-labelledby={`${id}-risk`}>
      <p className="risk-h" id={`${id}-risk`}>
        {what}をサンドボックスなしにします
      </p>
      <p>社員のコマンドをサンドボックスの外で動かします。次のものが守られなくなります。</p>
      <ul className="risk-list">
        {NONE_RISKS.map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ul>
      <p className="muted">
        残る守りは権限モードだけです（Manual では、コマンドのたびに確認が届きます。Auto では Claude Code
        が判断します）。ファイルを読み書きするツールの範囲は変わりません。
      </p>
      <label className="inline-check">
        <input type="checkbox" className="chk" checked={checked} onChange={(e) => onCheck(e.target.checked)} />
        守られなくなるものを確認しました
      </label>
    </section>
  );
}

/** サンドボックス（会社全体の既定を上書きする。サンドボックスなしは守られなくなるものを確かめてから選ぶ。Q124） */
function ProjectFence({ project: p, busy, act, notice }: Part) {
  const phone = isPhone();
  const [checked, setChecked] = useState(false);
  const name = (k: string) => FENCES.find(([v]) => v === k)?.[1] ?? k;
  // 外部への送信を止めているときは、サンドボックスなしを「標準」として動かす
  const narrowed = p.fence === "none" && p.fenceEffective !== "none";
  const risk = <NoFenceRisk checked={checked} onCheck={setChecked} what="このプロジェクト" />;
  return (
    <SettingRow
      label="サンドボックス"
      value={
        <>
          {p.fence ? name(p.fence) : `会社全体の既定（${name(p.fenceEffective)}）`}
          {narrowed && (
            <span className="sub">
              外部送信の制限が「権限に従う」ではないため、サンドボックス「標準」として動いています。
            </span>
          )}
        </>
      }
      edit={(close) => (
        <>
          <ChoiceEdit
            label="サンドボックス"
            value={p.fence}
            busy={busy}
            note={
              <>
                {NEXT_RUN}
                {phone && PC_ONLY}
                {p.fenceEffective !== "none" && FENCE_KEEPS}
              </>
            }
            choices={[
              {
                value: "",
                label: p.fence ? "会社全体の既定" : `会社全体の既定（${name(p.fenceEffective)}）`,
                disabled: phone,
              },
              ...FENCES.map(([value, label, note, more]) => ({
                value,
                label,
                note,
                more,
                disabled: phone && value !== "standard",
              })),
            ]}
            extra={(picked) =>
              picked === "none" ? { node: risk, ready: checked, label: "サンドボックスなしにする" } : undefined
            }
            onCancel={() => {
              setChecked(false);
              close();
            }}
            onSave={(fence) =>
              void act(() =>
                call("PUT", `/api/projects/${p.id}/fence`, { fence, ...(fence === "none" && { confirmed: true }) }),
              ).then((ok) => {
                if (!ok) return;
                setChecked(false);
                close();
              })
            }
          />
          {notice}
        </>
      )}
    />
  );
}

/** CEOが権限プロンプトで「この作業の間」「このプロジェクトでは今後も」を選んで許した操作。許可ルールの「確認」と「禁止」には負ける */
function Remembered({ list, busy, act, reload }: { list: OpRule[]; busy: boolean; act: Act; reload(): void }) {
  const { org } = useApp();
  return (
    <SettingRow label="許可した操作" value={list.length ? `${list.length}件` : "ありません"}>
      {list.length > 0 && (
        <ul className="plain-list set-list">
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
                onClick={() => void act(() => call("DELETE", `/api/op-rules/${r.id}`)).then(reload)}
              >
                取り消し
              </button>
            </li>
          ))}
        </ul>
      )}
    </SettingRow>
  );
}

/** 操作の記録：実行したコマンド、止められた操作、確認と答え（新しい順） */
/** bare は見出しを出さない（プロジェクトの設定では行の名前が見出しになる） */
export function OpRecords({
  projectId,
  employeeId,
  bare,
}: {
  projectId?: string;
  employeeId?: string;
  bare?: boolean;
}) {
  const q = new URLSearchParams({ category: "operation", limit: "30" });
  if (projectId) q.set("projectId", projectId);
  if (employeeId) q.set("employeeId", employeeId);
  const res = useLive<HistoryResponse>(`/api/history?${q}`, ["runs", "inbox", "projects"]);
  const items = res.data?.items ?? [];
  return (
    <>
      {!bare && <h4 className="sub-h">操作の記録</h4>}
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

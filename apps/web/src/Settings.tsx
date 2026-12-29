import { type AgentStatus, type SettingsResponse, type SettingsValues, WORKFLOW_MAX_CONCURRENT } from "@aidc/shared";
import { useEffect, useId, useState } from "react";
import {
  AccessTab,
  ClaudeCodeSettings,
  capabilitiesText,
  ExternalStop,
  externalText,
  fenceText,
  foldersText,
  PermissionStop,
  permissionModeText,
} from "./AccessTab.tsx";
import { ApiError, call, errorText, useLive } from "./api.ts";
import { toolsText } from "./ClaudeTools.tsx";
import { useApp } from "./context.tsx";
import { DataTab, historyDaysText } from "./DataTab.tsx";
import { when } from "./labels.ts";
import { MobileTab } from "./MobileTab.tsx";
import { Field } from "./Projects.tsx";
import { currentLayout, isPhone } from "./phone.ts";
import { PC_ONLY_NOTE, ThisDevice } from "./RemoteParts.tsx";
import { SetupTab } from "./Setup.tsx";
import { useHealth } from "./Status.tsx";
import { ToolsTab } from "./ToolsTab.tsx";
import { authText, UsageWindows, useUsage } from "./Usage.tsx";
import { Notice, Sheet } from "./ui.tsx";

// 設定 › Claude Code・実行管理など。保存のたびに設定の版が上がり、実行記録に残る（要件「接続先・モデルの変更と記録」）

type Key = keyof SettingsValues;
type Tab = "device" | "ai" | "run" | "notify" | "office" | "access" | "tools" | "mobile" | "data" | "company" | "setup";
const TABS = [
  ["device", "この端末"],
  ["ai", "Claude Code"],
  ["run", "実行管理"],
  ["notify", "通知設定"],
  ["office", "オフィス表示"],
  ["access", "アクセス権限"],
  ["tools", "外部ツール"],
  ["mobile", "スマホ・タブレットからの操作"],
  ["data", "データ管理"],
  ["company", "会社情報"],
  ["setup", "初回設定手順"],
] as const;
/** PCでだけ変更する項目のタブ（スマホ・タブレットでは出さない） */
const PC_TABS: Tab[] = ["ai", "access", "tools", "mobile", "data", "setup"];
/** 保存のボタンと変更の記録を出さないタブ */
const OWN_SAVE: Tab[] = ["device", "tools", "company", "setup"];

/**
 * その端末で出すタブ。PCは「この端末」以外のすべて。タブレットはPCでだけ変更する項目を除き、「この端末」を足す。
 * スマホはさらにオフィス表示を除く（オフィスを出さないため。この端末はスマホの設定のタブにある）
 */
const shownTab = (k: Tab) => {
  const layout = currentLayout();
  if (layout === "pc") return k !== "device";
  if (PC_TABS.includes(k)) return false;
  return layout === "tablet" || (k !== "device" && k !== "office");
};

const MODELS = [
  ["", "指定しない（Claude Code の既定）"],
  ["fable", "Fable"],
  ["opus", "Opus"],
  ["sonnet", "Sonnet"],
  ["haiku", "Haiku"],
] as const;
const EFFORTS = [
  ["", "指定しない"],
  ["low", "低い"],
  ["medium", "中くらい"],
  ["high", "高い"],
  ["xhigh", "とても高い"],
  ["max", "最大"],
] as const;

export const SETTING_LABELS: Record<Key, string> = {
  "run.concurrency": "同時に動かす作業の数",
  "run.perProject": "1つのプロジェクトで同時に動かす作業の数",
  "run.retries": "一時的な失敗をやり直す回数",
  "run.corrections": "必須項目の不足を差し戻す回数",
  "ai.manager.model": "管理役の初期モデル",
  "ai.manager.effort": "管理役の初期の effort レベル",
  "ai.member.model": "実務役の初期モデル",
  "ai.member.effort": "実務役の初期の effort レベル",
  "power.preventSleep": "作業中はスリープを防ぐ",
  "app.resident": "メニューバーに常駐する",
  "app.updateCheck": "新しい版を確かめる",
  "run.taskMinutes": "1回の作業の時間の上限",
  "run.workflowSize": "UltraCode の規模",
  "run.totalMinutes": "1回のプロジェクトの総実行時間の上限",
  "run.approvalHint": "部長が勧める承認のステップ",
  "run.onPause": "中断したときの実行中の作業",
  "run.resumeOnStart": "起動したときの再開",
  "run.showCost": "参考の料金の表示",
  "office.names": "オフィスの名前の札",
  "office.bubbles": "社員の状態の吹き出し",
  "office.motion": "社員の動き",
  "office.plate": "部署の札",
  "office.start": "最初に開くエリア",
  "office.listFilter": "プロジェクト一覧の既定の絞り込み",
  "access.folders": "専用フォルダに選べる場所",
  "access.capabilities": "実行できる操作",
  "access.external": "外部への送信",
  "access.permissionMode": "権限モード",
  "access.fence": "サンドボックス",
  "access.claudeTools": "社員に使わせてよいスキル・プラグイン・MCP",
  "access.policy": "auto モードの拒否ルール",
  "data.historyDays": "業務履歴の保存期間",
  "data.maskPatterns": "APIキーなどの決まった形も伏せる",
  "mobile.enabled": "スマホ・タブレットからの操作",
  "notify.method": "承認・決裁の通知方法",
  "notify.quietStart": "通知を控える時間帯（開始）",
  "notify.quietEnd": "通知を控える時間帯（終了）",
  "notify.timeZone": "時間帯の判定に使うタイムゾーン",
};

export function SettingsSheet({ onBack, tab: initial = "ai" }: { onBack?: () => void; tab?: Tab }) {
  const { nav, org } = useApp();
  departmentName = (id) => org?.departments.find((d) => d.id === id)?.name;
  const settings = useLive<SettingsResponse>("/api/settings", ["settings"]);
  const [tab, setTab] = useState<Tab>(
    shownTab(initial) ? initial : currentLayout() === "tablet" ? "device" : isPhone() ? "run" : "ai",
  );
  const [draft, setDraft] = useState<Partial<SettingsValues>>({});
  const [error, setError] = useState<string>();
  const [stale, setStale] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<number>();
  const s = settings.data;
  const value = (k: Key) => draft[k] ?? s?.values[k] ?? "";
  const set = (k: Key, v: string) => {
    setSaved(undefined);
    setDraft((d) => ({ ...d, [k]: v }));
  };
  const changed = s ? (Object.keys(draft) as Key[]).filter((k) => draft[k] !== s.values[k]) : [];

  const save = async () => {
    if (!s) return;
    setSaving(true);
    setError(undefined);
    setStale(false);
    try {
      const values = Object.fromEntries(changed.map((k) => [k, draft[k]]));
      const res = await call<SettingsResponse>("POST", "/api/settings", { values, version: s.version });
      setDraft({});
      setSaved(res.version);
      void settings.reload();
    } catch (e) {
      setError(errorText(e));
      setStale(e instanceof ApiError && e.stale);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet
      title="設定"
      sub={s ? `設定の版 ${s.version}` : undefined}
      onClose={nav.close}
      onBack={onBack}
      wide
      footer={
        OWN_SAVE.includes(tab) ? undefined : (
          <>
            <span className="note-left" aria-live="polite">
              {saved !== undefined
                ? `保存しました（設定の版 ${saved}）。${tab === "office" ? "オフィスの表示に反映しました" : tab === "data" ? "保存期間と伏せ方に反映しました" : tab === "access" ? "次の実行から、この範囲で動かします" : tab === "mobile" ? "スマホ・タブレットからの操作に反映しました" : tab === "notify" ? "次の通知から使います" : "次の実行から使います"}`
                : changed.length > 0
                  ? `${changed.length}件の変更があります`
                  : tab === "office"
                    ? "保存するとオフィスの表示に反映します"
                    : tab === "data"
                      ? "保存期間と伏せ方は、保存すると反映します"
                      : tab === "notify"
                        ? "変更は次の通知から使います"
                        : "変更は次の実行から使います"}
            </span>
            <button
              type="button"
              className="btn"
              disabled={changed.length === 0 || saving}
              onClick={() => setDraft({})}
            >
              元に戻す
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={changed.length === 0 || saving}
              onClick={() => void save()}
            >
              保存する
            </button>
          </>
        )
      }
    >
      <div className="seg settings-tabs">
        {TABS.filter(([k]) => shownTab(k)).map(([k, label]) => (
          <button
            key={k}
            type="button"
            className={tab === k ? "active" : ""}
            aria-pressed={tab === k}
            onClick={() => setTab(k)}
          >
            {label}
          </button>
        ))}
      </div>
      <Notice
        text={error ?? settings.error}
        onRetry={
          stale
            ? () => {
                setDraft({});
                setError(undefined);
                setStale(false);
                void settings.reload();
              }
            : undefined
        }
      />
      {tab === "device" && (
        <>
          <section className="section device-tab">
            <h3>この端末</h3>
            <ThisDevice />
          </section>
          <section className="section">
            <h3>PCでだけ変更できる項目</h3>
            <p className="muted">{PC_ONLY_NOTE}</p>
          </section>
        </>
      )}
      {s && tab === "ai" && <AiTab value={value} set={set} />}
      {s && tab === "run" && currentLayout() !== "pc" && <ExternalStop value={value} set={set} />}
      {s && tab === "run" && currentLayout() !== "pc" && <PermissionStop value={value} set={set} />}
      {s && tab === "run" && <RunTab value={value} set={set} />}
      {s && tab === "notify" && <NotifyTab value={value} set={set} />}
      {s && tab === "office" && <OfficeTab value={value} set={set} />}
      {s && tab === "access" && <AccessTab value={value} set={set} go={setTab} />}
      {tab === "tools" && <ToolsTab />}
      {s && tab === "mobile" && <MobileTab value={value} set={set} />}
      {s && tab === "data" && <DataTab value={value} set={set} />}
      {tab === "company" && <CompanyTab />}
      {tab === "setup" && <SetupTab />}
      {s && !OWN_SAVE.includes(tab) && s.history.length > 0 && (
        <section className="section">
          <h3>変更の記録</h3>
          <table className="t">
            <thead>
              <tr>
                <th>版</th>
                <th>日時</th>
                <th>項目</th>
                <th>変更</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {s.history.map((h) => (
                <tr key={`${h.version}-${h.key}`}>
                  <td className="num">{h.version}</td>
                  <td className="nowrap">{when(h.changedAt)}</td>
                  <td>{SETTING_LABELS[h.key] ?? h.key}</td>
                  <td>
                    {show(h.key, h.previous ?? "")} → {show(h.key, h.value)}
                  </td>
                  <td className="nowrap muted">{[h.actorName, h.device].filter(Boolean).join("・")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </Sheet>
  );
}

/** 設定の値を画面の言葉にする */
function show(k: Key, v: string) {
  if (k.endsWith(".model")) return MODELS.find(([m]) => m === v)?.[1] ?? v;
  if (k.endsWith(".effort")) return EFFORTS.find(([m]) => m === v)?.[1] ?? v;
  if (k === "power.preventSleep") return v === "1" ? "防ぐ" : "防がない";
  if (k === "app.resident") return v === "1" ? "常駐する" : "常駐しない";
  if (k === "app.updateCheck") return v === "1" ? "確かめる" : "確かめない";
  if (k === "data.maskPatterns") return v === "1" ? "伏せる" : "伏せない";
  if (k === "mobile.enabled") return v === "1" ? "有効" : "無効";
  if (k === "data.historyDays") return historyDaysText(v);
  if (k === "run.taskMinutes" || k === "run.totalMinutes") return `${v}分`;
  if (k === "run.onPause") return ON_PAUSE.find(([x]) => x === v)?.[1] ?? v;
  if (k === "run.resumeOnStart") return RESUME.find(([x]) => x === v)?.[1] ?? v;
  if (k === "run.showCost") return v === "1" ? "表示する" : "表示しない";
  if (k === "run.approvalHint") return v === "1" ? "はじめから印を付ける" : "印を付けない";
  if (k === "run.workflowSize") return WORKFLOW_SIZE.find(([x]) => x === v)?.[1] ?? v;
  if (k === "office.names") return v === "hover" ? "マウスを当てたとき" : "常に表示";
  if (k === "office.bubbles") return v === "1" ? "表示する" : "表示しない";
  if (k === "office.motion") return v === "1" ? "動かす" : "止める";
  if (k === "office.plate") return PLATE.find(([x]) => x === v)?.[1] ?? v;
  if (k === "office.start") return v === "all" ? "オフィス全体" : (departmentName?.(v) ?? "部署の部屋");
  if (k === "office.listFilter") return LIST_FILTER.find(([x]) => x === v)?.[1] ?? v;
  if (k === "access.folders") return foldersText(v);
  if (k === "access.capabilities") return capabilitiesText(v);
  if (k === "access.external") return externalText(v);
  if (k === "access.permissionMode") return permissionModeText(v);
  if (k === "access.fence") return fenceText(v);
  if (k === "access.claudeTools") return toolsText(v);
  if (k === "access.policy") return v ? `${v.split("\n").filter(Boolean).length}行` : "なし";
  return v;
}

/** 部署の id から名前を引く（変更の記録の表示に使う。画面を開いたときに組織から決める） */
let departmentName: ((id: string) => string | undefined) | undefined;

const ON_PAUSE = [
  ["finish", "結果を受け取ってから止める"],
  ["now", "すぐに止める"],
] as const;
const RESUME = [
  ["auto", "自動で続ける"],
  ["hold", "中断して待つ"],
] as const;
/** UltraCode の規模（Q127）。同時に動く数は WORKFLOW_MAX_CONCURRENT と合わせる */
const WORKFLOW_SIZE = [
  ["small", "小"],
  ["medium", "中"],
  ["large", "大"],
] as const;
const PLATE = [
  ["status", "部署名と進み具合"],
  ["name", "部署名だけ"],
] as const;
export const LIST_FILTER = [
  ["all", "すべて"],
  ["draft", "未依頼"],
  ["active", "依頼済み"],
  ["done", "完了・中止"],
] as const;

/** いくつかから1つを選ぶ（押したものが選ばれる） */
function Choice({
  k,
  options,
  help,
  value,
  set,
}: TabProps & { k: Key; options: readonly (readonly [string, string])[]; help?: string }) {
  const id = useId();
  return (
    <Field label={SETTING_LABELS[k]} id={id} help={help}>
      <div className="seg">
        {options.map(([v, label]) => (
          <button
            key={v}
            type="button"
            className={value(k) === v ? "active" : ""}
            aria-pressed={value(k) === v}
            onClick={() => set(k, v)}
          >
            {label}
          </button>
        ))}
      </div>
    </Field>
  );
}

export type TabProps = { value(k: Key): string; set(k: Key, v: string): void };

function AiTab({ value, set }: TabProps) {
  const health = useHealth();
  const usage = useUsage();
  const [test, setTest] = useState<{ status?: AgentStatus & { checkedAt: string }; error?: string; busy?: boolean }>(
    {},
  );
  const agent = test.status ?? (health.state.kind === "ok" ? health.state.health.agent : undefined);
  const runTest = async () => {
    setTest((t) => ({ ...t, busy: true, error: undefined }));
    try {
      const status = await call<AgentStatus & { checkedAt: string }>("POST", "/api/agent/test");
      setTest({ status });
      void usage.reload();
    } catch (e) {
      setTest({ error: errorText(e) });
    }
  };
  return (
    <>
      <section className="section">
        <h3>接続先</h3>
        <div className="status">
          <Row
            label="接続先"
            value={
              agent ? (agent.mode === "replay" ? "試験用の応答" : "インストール済みの Claude Code") : "確認しています…"
            }
            note={agent ? [agent.detail, agent.version && `版 ${agent.version}`].filter(Boolean).join("・") : undefined}
            bad={agent ? !agent.available : false}
          />
          <Row label="認証" value={usage.data ? authText(usage.data.auth) : "確認しています…"} />
          {health.state.kind === "ok" && (
            <Row
              label="実行サービス・保存"
              value="使えます"
              note={`版 ${health.state.health.appVersion}・保存データの版 ${health.state.health.store.schemaVersion}`}
            />
          )}
          {health.state.kind === "error" && (
            <Row label="実行サービス" value="接続できません" note={health.state.message} bad />
          )}
          {health.state.kind === "ok" && health.state.health.agentCheck && (
            <Row
              label="Claude Code の更新"
              value={`${health.state.health.agentCheck.previous} → ${health.state.health.agentCheck.version}`}
              note={`${when(health.state.health.agentCheck.checkedAt)}の起動で確かめました：${health.state.health.agentCheck.available ? "使えます" : health.state.health.agentCheck.detail}`}
              bad={!health.state.health.agentCheck.available}
            />
          )}
        </div>
        <div className="test-row">
          <button type="button" className="btn" disabled={test.busy} onClick={() => void runTest()}>
            {test.busy ? "確かめています…" : "接続テスト"}
          </button>
          <span className="muted" aria-live="polite">
            {test.status
              ? `${when(test.status.checkedAt)}に確かめました：${test.status.available ? "使えます" : "使えません"}`
              : "Claude Code の導入とログインを確かめます。AIには依頼しないので、利用枠は使いません"}
          </span>
        </div>
        <Notice text={test.error} />
      </section>

      <section className="section">
        <h3>利用枠</h3>
        {usage.data && <UsageWindows usage={usage.data} />}
      </section>

      <section className="section">
        <h3>初期のモデルと effort レベル</h3>
        <p>
          役割に推奨値がない社員に使います。社員ごとに決めたモデルと effort
          レベルがあれば、そちらを優先します。利用可能なモデルは Fable・Opus・Sonnet・Haiku です。
        </p>
        <ModelFields who="manager" label="管理役（部長）" value={value} set={set} />
        <ModelFields who="member" label="実務役（メンバー）" value={value} set={set} />
      </section>
      <ClaudeCodeSettings value={value} set={set} />
    </>
  );
}

function ModelFields({ who, label, value, set }: TabProps & { who: "manager" | "member"; label: string }) {
  const id = useId();
  const mk = `ai.${who}.model` as const;
  const ek = `ai.${who}.effort` as const;
  return (
    <Field label={label} id={`${id}-m`}>
      <div className="pair">
        <select
          id={`${id}-m`}
          aria-label={`${label}のモデル`}
          value={value(mk)}
          onChange={(e) => set(mk, e.target.value)}
        >
          {MODELS.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
        <select aria-label={`${label}の effort レベル`} value={value(ek)} onChange={(e) => set(ek, e.target.value)}>
          {EFFORTS.map(([v, l]) => (
            <option key={v} value={v}>
              effort レベル：{l}
            </option>
          ))}
        </select>
      </div>
    </Field>
  );
}

function NumberField({
  k,
  min,
  max,
  help,
  unit,
  value,
  set,
}: TabProps & { k: Key; min: number; max: number; help: string; unit?: string }) {
  const id = useId();
  const [text, setText] = useState(value(k));
  const current = value(k);
  useEffect(() => setText(current), [current]);
  return (
    <Field label={SETTING_LABELS[k]} id={id} help={help}>
      <span className="with-unit">
        <input
          id={id}
          type="number"
          className="num-input"
          min={min}
          max={max}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            if (/^\d+$/.test(e.target.value)) set(k, e.target.value);
          }}
        />
        {unit && <span className="unit">{unit}</span>}
      </span>
    </Field>
  );
}

function Toggle({ k, on, off, help, value, set }: TabProps & { k: Key; on: string; off: string; help: string }) {
  const id = useId();
  return (
    <Field label={SETTING_LABELS[k]} id={id} help={help}>
      <label className="switch">
        <input
          id={id}
          type="checkbox"
          checked={value(k) === "1"}
          onChange={(e) => set(k, e.target.checked ? "1" : "0")}
        />
        {value(k) === "1" ? on : off}
      </label>
    </Field>
  );
}

/** 設定 › 通知設定：CEOへのメンションをスマホに知らせるか、知らせない時間帯 */
function NotifyTab({ value, set }: TabProps) {
  const startId = useId();
  const endId = useId();
  const tzId = useId();
  const pcZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const zones = (Intl as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  const zone = value("notify.timeZone");
  const start = value("notify.quietStart");
  const end = value("notify.quietEnd");
  return (
    <>
      <section className="section">
        <h3>知らせ方</h3>
        <Choice
          k="notify.method"
          options={[
            ["push", "スマホ・タブレットのプッシュ通知とアプリ内"],
            ["app", "アプリ内だけ"],
          ]}
          help="部長・相談役からのCEOへの依頼と、部署の部屋でCEOにメンションしたメッセージを知らせます。通知の文面は部署名と依頼の種類だけで、業務の内容は載せません。スマホ・タブレットでは、ホーム画面に追加したAIDCの「設定 › この端末」で通知を受け取るようにします"
          value={value}
          set={set}
        />
      </section>
      <section className="section">
        <h3>通知を控える時間帯</h3>
        <Field
          label={SETTING_LABELS["notify.quietStart"]}
          id={startId}
          help="この時間帯はスマホ・タブレットに通知を送らず、明けたら件数だけをまとめて1回知らせます。開始と終了の両方を入れると使います（日をまたいでもかまいません）"
        >
          <input id={startId} type="time" value={start} onChange={(e) => set("notify.quietStart", e.target.value)} />
        </Field>
        <Field label={SETTING_LABELS["notify.quietEnd"]} id={endId}>
          <input id={endId} type="time" value={end} onChange={(e) => set("notify.quietEnd", e.target.value)} />
        </Field>
        {(start || end) && (
          <div className="btns">
            <button
              type="button"
              className="btn sm"
              onClick={() => {
                set("notify.quietStart", "");
                set("notify.quietEnd", "");
              }}
            >
              時間帯を使わない
            </button>
          </div>
        )}
        <Field
          label={SETTING_LABELS["notify.timeZone"]}
          id={tzId}
          help="PCを持って移動しても、決めた地域の時刻で判定したいときに選びます"
        >
          <select id={tzId} value={zone} onChange={(e) => set("notify.timeZone", e.target.value)}>
            <option value="">PCのタイムゾーン（{pcZone}）</option>
            {zones.map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
            {zone && !zones.includes(zone) && <option value={zone}>{zone}</option>}
          </select>
        </Field>
      </section>
    </>
  );
}

function OfficeTab({ value, set }: TabProps) {
  const { org } = useApp();
  const startId = useId();
  const depts = (org?.departments ?? []).filter((d) => !d.dissolved);
  const start = value("office.start");
  return (
    <>
      <section className="section">
        <h3>社員の表示</h3>
        <Choice
          k="office.names"
          options={[
            ["always", "常に表示"],
            ["hover", "マウスを当てたとき"],
          ]}
          help="「マウスを当てたとき」でも、選んでいる社員の名前は表示します"
          value={value}
          set={set}
        />
        <Toggle
          k="office.bubbles"
          on="表示する"
          off="表示しない"
          help="名前の札を出していないとき、対応待ち・停止中の社員の頭の上に状態を吹き出しで示します。Messageのやり取りの吹き出しは、これによらず出します"
          value={value}
          set={set}
        />
        <Toggle
          k="office.motion"
          on="動かす"
          off="止める"
          help="止めると、社員は席や窓口にとどまります。OSで動きを減らす設定をしている場合は、これによらず止めた状態で開きます"
          value={value}
          set={set}
        />
      </section>
      <section className="section">
        <h3>部屋と一覧</h3>
        <Choice
          k="office.plate"
          options={PLATE}
          help="部署の部屋の札に、進行中のプロジェクトのステップと状態を添えるかを選びます"
          value={value}
          set={set}
        />
        <Field
          label={SETTING_LABELS["office.start"]}
          id={startId}
          help="アプリを開いたときに見せる場所。部署の部屋を選ぶと、その部屋に寄せて開きます"
        >
          <select id={startId} value={start} onChange={(e) => set("office.start", e.target.value)}>
            <option value="all">オフィス全体</option>
            {depts.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}の部屋
              </option>
            ))}
            {start !== "all" && !depts.some((d) => d.id === start) && (
              <option value={start}>（解体した部署。オフィス全体で開きます）</option>
            )}
          </select>
        </Field>
        <Choice
          k="office.listFilter"
          options={LIST_FILTER}
          help="ツールバーからプロジェクト一覧を開いたときの絞り込み"
          value={value}
          set={set}
        />
      </section>
    </>
  );
}

function RunTab({ value, set }: TabProps) {
  return (
    <>
      <section className="section">
        <h3>同時実行とやり直し</h3>
        <NumberField
          k="run.concurrency"
          min={1}
          max={8}
          help="全体で同時に動かす作業（部長とメンバーの実行）の数。既定は1。増やすと、別のプロジェクトの作業や、同じプロジェクトの中で互いに待つ必要のないステップを同時に動かします。利用枠を早く使います"
          value={value}
          set={set}
        />
        <NumberField
          k="run.perProject"
          min={1}
          max={8}
          help="1つのプロジェクトで同時に動かすメンバーの作業の数。既定は3。部長が並列にする計画を立てたときに使います。同じ社員は1件ずつです。並列にすると早く終わりますが、作業の総量は減らず、利用枠を早く使います"
          value={value}
          set={set}
        />
        <NumberField
          k="run.retries"
          min={0}
          max={5}
          help="AIの実行が一時的な問題で止まったとき、待ち時間を倍にしながらやり直す回数。超えたら部長またはCEOに知らせます"
          value={value}
          set={set}
        />
        <NumberField
          k="run.corrections"
          min={0}
          max={5}
          help="計画書や報告の必須項目が足りないとき、AIに直しを求める回数。超えたら部長またはCEOに知らせます"
          value={value}
          set={set}
        />
      </section>
      <section className="section">
        <h3>時間の上限</h3>
        <NumberField
          k="run.taskMinutes"
          min={5}
          max={240}
          unit="分"
          help="AIを1回動かす時間の上限（5〜240分）。超えたら止めて失敗にし、やり直さずに部長（部長の実行ではCEO）に判断を任せます"
          value={value}
          set={set}
        />
        <NumberField
          k="run.totalMinutes"
          min={30}
          max={1440}
          unit="分"
          help="1回のプロジェクト（定期プロジェクトでは回）でAIを動かした時間の合計の上限（30〜1440分）。達したらプロジェクトを中断して受信箱で知らせます。再開すると、そこから数え直します"
          value={value}
          set={set}
        />
      </section>
      <section className="section">
        <h3>計画書の確認</h3>
        <Toggle
          k="run.approvalHint"
          on="はじめから印を付ける"
          off="印を付けない"
          help="部長が計画書で「CEOの承認を勧める」としたステップに、確認の画面を開いた時から承認の印を付けます。計画の変更では、これによらず、前の版で選んだステップ（まだ終わっていないもの）に印を付けます。印はいつでも外せます"
          value={value}
          set={set}
        />
      </section>
      <section className="section">
        <h3>UltraCode</h3>
        <Choice
          k="run.workflowSize"
          options={WORKFLOW_SIZE}
          help={`UltraCode の権限を持つ社員が、1回の作業の中でサブエージェントを並列に動かすときの規模の目安。1つのワークフローで同時に動くのは、小は${WORKFLOW_MAX_CONCURRENT.small}件まで、中は${WORKFLOW_MAX_CONCURRENT.medium}件まで、大は${WORKFLOW_MAX_CONCURRENT.large}件まで。既定は小。大きくすると利用枠を早く使います`}
          value={value}
          set={set}
        />
      </section>
      <section className="section">
        <h3>中断と起動</h3>
        <Choice
          k="run.onPause"
          options={ON_PAUSE}
          help="「すぐに止める」では、AIの作業を途中で止めます。再開すると、止めたところから状況を確かめて続けます"
          value={value}
          set={set}
        />
        <Choice
          k="run.resumeOnStart"
          options={RESUME}
          help="AIDCが止まる前に進めていたプロジェクトを、起動したときにどうするか。「中断して待つ」では、部屋の「再開」を押すまで進めません"
          value={value}
          set={set}
        />
        <Toggle
          k="app.resident"
          on="常駐する"
          off="常駐しない"
          help="ウィンドウを閉じても、メニューバーのアイコンから作業を続けます。常駐しない場合は、ウィンドウを閉じるとAIDCを終了し、作業は次の起動で続きから進めます"
          value={value}
          set={set}
        />
        <Toggle
          k="power.preventSleep"
          on="防ぐ"
          off="防がない"
          help="AIが作業している間だけ、PCがスリープしないようにします。ノートPCを閉じたときや電源を切ったときは止まります"
          value={value}
          set={set}
        />
        <Toggle
          k="app.updateCheck"
          on="確かめる"
          off="確かめない"
          help="起動したときと1日に1回、GitHub で公開している最新の版だけを確かめ、新しい版があれば画面の左上に示します。利用者の情報は送りません。押すまでは、ダウンロードも入れ替えもしません"
          value={value}
          set={set}
        />
      </section>
      <section className="section">
        <h3>費用</h3>
        <Toggle
          k="run.showCost"
          on="表示する"
          off="表示しない"
          help="Claude Code が返す、APIで実行した場合の参考の料金を利用枠の画面に出します。サブスクリプションで請求される額ではありません"
          value={value}
          set={set}
        />
      </section>
    </>
  );
}

function Row({ label, value, note, bad }: { label: string; value: string; note?: string; bad?: boolean }) {
  return (
    <div className="row">
      <span className="label">{label}</span>
      <span className={bad ? "value bad" : "value"}>{value}</span>
      {note && <span className="note">{note}</span>}
    </div>
  );
}

/** 設定 › 会社情報：会社名、CEOの名前とID。変更は過去のメッセージのメンションを含むすべての表示に反映する */
function CompanyTab() {
  const { org } = useApp();
  const ceo = org?.employees.find((e) => e.id === org.company.ceoId);
  const [form, setForm] = useState<{ name: string; ceoName: string; ceoHandle: string }>();
  const [error, setError] = useState<string>();
  const [stale, setStale] = useState(false);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!org || !ceo) return null;
  const v = form ?? { name: org.company.name, ceoName: ceo.name, ceoHandle: ceo.handle };
  const set = (k: keyof typeof v, val: string) => {
    setDone(false);
    setForm({ ...v, [k]: val });
  };
  const changed = v.name !== org.company.name || v.ceoName !== ceo.name || v.ceoHandle !== ceo.handle;
  const save = async () => {
    setBusy(true);
    setError(undefined);
    setStale(false);
    try {
      await call("POST", "/api/company", { ...v, version: org.company.version });
      setForm(undefined);
      setDone(true);
    } catch (e) {
      setError(errorText(e));
      setStale(e instanceof ApiError && e.stale);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="section">
      <Notice
        text={error}
        onRetry={
          stale
            ? () => {
                setForm(undefined);
                setError(undefined);
                setStale(false);
              }
            : undefined
        }
      />
      <Field label="会社名" id="co-name" required>
        <input id="co-name" type="text" value={v.name} onChange={(e) => set("name", e.target.value)} />
      </Field>
      <Field label="CEOの名前" id="co-ceo" required>
        <input id="co-ceo" type="text" value={v.ceoName} onChange={(e) => set("ceoName", e.target.value)} />
      </Field>
      <Field
        label="CEOのID"
        id="co-handle"
        required
        help="Messageでのメンションに使います。半角の英小文字・数字・「.」「-」が使えます。"
      >
        <input
          id="co-handle"
          type="text"
          value={v.ceoHandle}
          autoComplete="off"
          onChange={(e) => set("ceoHandle", e.target.value.replace(/^@/, ""))}
        />
      </Field>
      <p className="muted small gap-top">
        変更は、画面左上の会社名、Message、過去のメッセージのメンションを含むすべての表示に反映します。CEOの見た目は社員台帳のCEOの詳細から変えられます。
      </p>
      <div className="row-end">
        <span className="note-left" aria-live="polite">
          {done ? "保存しました" : ""}
        </span>
        <button type="button" className="btn" disabled={!changed || busy} onClick={() => setForm(undefined)}>
          元に戻す
        </button>
        <button type="button" className="btn primary" disabled={!changed || busy} onClick={() => void save()}>
          保存する
        </button>
      </div>
    </section>
  );
}

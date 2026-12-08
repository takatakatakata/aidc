import type { AgentStatus, SettingsResponse, SettingsValues } from "@aidc/shared";
import { useEffect, useId, useState } from "react";
import { ApiError, call, errorText, useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { DataTab, historyDaysText } from "./DataTab.tsx";
import { when } from "./labels.ts";
import { Field } from "./Projects.tsx";
import { useHealth } from "./Status.tsx";
import { authText, UsageWindows, useUsage } from "./Usage.tsx";
import { Notice, Sheet } from "./ui.tsx";

// 設定 › AI接続・実行管理。保存のたびに設定の版が上がり、実行記録に残る（要件「接続先・モデルの変更と記録」）

type Key = keyof SettingsValues;
type Tab = "ai" | "run" | "office" | "data" | "company";

const MODELS = [
  ["", "指定しない（Claude Code の既定）"],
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
  "run.retries": "一時的な失敗をやり直す回数",
  "run.corrections": "必須項目の不足を差し戻す回数",
  "ai.manager.model": "管理役の初期モデル",
  "ai.manager.effort": "管理役の初期の推論強度",
  "ai.member.model": "実務役の初期モデル",
  "ai.member.effort": "実務役の初期の推論強度",
  "power.preventSleep": "作業中はスリープを防ぐ",
  "app.resident": "メニューバーに常駐する",
  "office.names": "オフィスの名前の札",
  "data.historyDays": "業務履歴の保存期間",
  "data.maskPatterns": "APIキーなどの決まった形も伏せる",
};

export function SettingsSheet({ onBack, tab: initial = "ai" }: { onBack?: () => void; tab?: Tab }) {
  const { nav } = useApp();
  const settings = useLive<SettingsResponse>("/api/settings", ["settings"]);
  const [tab, setTab] = useState<Tab>(initial);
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
        tab === "company" ? undefined : (
          <>
            <span className="note-left" aria-live="polite">
              {saved !== undefined
                ? `保存しました（設定の版 ${saved}）。${tab === "office" ? "オフィスの表示に反映しました" : tab === "data" ? "保存期間と伏せ方に反映しました" : "次の実行から使います"}`
                : changed.length > 0
                  ? `${changed.length}件の変更があります`
                  : tab === "office"
                    ? "保存するとオフィスの表示に反映します"
                    : tab === "data"
                      ? "保存期間と伏せ方は、保存すると反映します"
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
      <div className="seg">
        {(
          [
            ["ai", "AI接続"],
            ["run", "実行管理"],
            ["office", "オフィス表示"],
            ["data", "データ管理"],
            ["company", "会社情報"],
          ] as const
        ).map(([k, label]) => (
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
      {s && tab === "ai" && <AiTab value={value} set={set} />}
      {s && tab === "run" && <RunTab value={value} set={set} />}
      {s && tab === "office" && <OfficeTab value={value} set={set} />}
      {s && tab === "data" && <DataTab value={value} set={set} />}
      {tab === "company" && <CompanyTab />}
      {s && tab !== "company" && s.history.length > 0 && (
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
  if (k === "data.maskPatterns") return v === "1" ? "伏せる" : "伏せない";
  if (k === "data.historyDays") return historyDaysText(v);
  return v;
}

type TabProps = { value(k: Key): string; set(k: Key, v: string): void };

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
        <h3>初期のモデルと推論強度</h3>
        <p>
          役割に推奨値がない社員に使います。社員ごとに決めたモデルと推論強度があれば、そちらを優先します。利用可能なモデルは
          Opus・Sonnet・Haiku です。
        </p>
        <ModelFields who="manager" label="管理役（部長）" value={value} set={set} />
        <ModelFields who="member" label="実務役（メンバー）" value={value} set={set} />
      </section>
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
        <select aria-label={`${label}の推論強度`} value={value(ek)} onChange={(e) => set(ek, e.target.value)}>
          {EFFORTS.map(([v, l]) => (
            <option key={v} value={v}>
              推論強度：{l}
            </option>
          ))}
        </select>
      </div>
    </Field>
  );
}

function NumberField({ k, min, max, help, value, set }: TabProps & { k: Key; min: number; max: number; help: string }) {
  const id = useId();
  const [text, setText] = useState(value(k));
  const current = value(k);
  useEffect(() => setText(current), [current]);
  return (
    <Field label={SETTING_LABELS[k]} id={id} help={help}>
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

function OfficeTab({ value, set }: TabProps) {
  const id = useId();
  return (
    <section className="section">
      <h3>オフィス表示</h3>
      <Field
        label={SETTING_LABELS["office.names"]}
        id={id}
        help="「マウスを当てたとき」でも、選んでいる社員の名前は表示します"
      >
        <div className="seg">
          {(
            [
              ["always", "常に表示"],
              ["hover", "マウスを当てたとき"],
            ] as const
          ).map(([v, label]) => (
            <button
              key={v}
              type="button"
              className={value("office.names") === v ? "active" : ""}
              aria-pressed={value("office.names") === v}
              onClick={() => set("office.names", v)}
            >
              {label}
            </button>
          ))}
        </div>
      </Field>
    </section>
  );
}

function RunTab({ value, set }: TabProps) {
  return (
    <section className="section">
      <h3>実行管理</h3>
      <NumberField
        k="run.concurrency"
        min={1}
        max={4}
        help="既定は1。増やすと、別のプロジェクトの作業を並行して動かします（同じプロジェクトの中では1つずつ）。利用枠を早く使います"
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
    </section>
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

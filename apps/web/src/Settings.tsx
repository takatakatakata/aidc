import {
  type AgentStatus,
  type SettingsResponse,
  type SettingsValues,
  type ToolKind,
  WORKFLOW_MAX_CONCURRENT,
} from "@aidc/shared";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  CompanyRules,
  capabilitiesText,
  Destinations,
  External,
  ExternalStop,
  externalText,
  FenceSetting,
  fenceText,
  foldersText,
  PermissionMode,
  PermissionStop,
  permissionModeText,
} from "./AccessTab.tsx";
import { ApiError, call, errorText, useLive } from "./api.ts";
import { CompanyTools, type ToolsDraft, toolsText } from "./ClaudeTools.tsx";
import { type SettingsTab, UnsavedContext, useApp } from "./context.tsx";
import { Backups, DataTab, Diagnostics, HistoryDelete, HistoryExport, historyDaysText, Secrets } from "./DataTab.tsx";
import { when } from "./labels.ts";
import { MobileTab } from "./MobileTab.tsx";
import { Field } from "./Projects.tsx";
import { currentLayout, isPhone } from "./phone.ts";
import { PC_ONLY_LIST, PC_ONLY_NOTE, ThisDevice } from "./RemoteParts.tsx";
import { useHealth } from "./Status.tsx";
import { InstalledTools } from "./ToolInstalls.tsx";
import { type ToolId, ToolsTab, ToolView } from "./ToolsTab.tsx";
import { useUpdate } from "./Update.tsx";
import { authText, useUsage } from "./Usage.tsx";
import { Icon, Notice, OpenRow, RadioList, SectionHead, Sheet, type SideGroup, SideNav } from "./ui.tsx";

// 設定。保存のたびに設定の版が上がり、実行記録に残る（要件「接続先・モデルの変更と記録」）

type Key = keyof SettingsValues;
type Tab = SettingsTab;
/**
 * 左の一覧は目次。短い1語にし、中身は右の見出しで示す。分類は、だれが処理するか（Claude Code か AIDC か）ではなく、
 * 何を決めたいかで分ける
 */
const GROUPS: SideGroup<Tab>[] = [
  [
    ["stop", "緊急時の制限", "alert"],
    ["perm", "権限", "lock"],
    ["tools", "ツール", "wrench"],
    ["model", "モデル", "chip"],
    ["run", "実行", "play"],
  ],
  [
    ["device", "この端末", "phone"],
    ["company", "会社", "building"],
    ["look", "表示", "screen"],
    ["notify", "通知", "bell"],
    ["mobile", "モバイル", "phone"],
  ],
  [
    ["data", "データ", "data"],
    ["app", "アプリ", "window"],
  ],
];
/** PCでだけ変更する項目の分類（スマホ・タブレットでは出さない） */
const PC_TABS: Tab[] = ["perm", "tools", "model", "mobile", "data"];

/** 分類の中の「開く」で開く画面。長い一覧や、ときどきしか使わない操作を置く */
type Sub = ToolId | ToolKind | "installs" | "dest" | "export" | "delete" | "secrets" | "backup" | "log";
const isKind = (v: Sub | undefined): v is ToolKind => v === "skill" || v === "plugin" || v === "mcp";

/** 項目を置いた分類。左の一覧に、保存していない印を付ける */
const PLACE: Record<Key, Tab> = {
  "access.external": "perm",
  "access.permissionMode": "perm",
  "access.policy": "perm",
  "access.fence": "perm",
  "access.capabilities": "tools",
  "access.claudeTools": "tools",
  "access.claudeToolsOff": "tools",
  "ai.manager.model": "model",
  "ai.manager.effort": "model",
  "ai.member.model": "model",
  "ai.member.effort": "model",
  "run.concurrency": "run",
  "run.perProject": "run",
  "run.workflowSize": "run",
  "run.taskMinutes": "run",
  "run.totalMinutes": "run",
  "run.retries": "run",
  "run.corrections": "run",
  "run.onPause": "run",
  "run.resumeOnStart": "run",
  "run.showCost": "look",
  "run.approvalHint": "look",
  "office.names": "look",
  "office.bubbles": "look",
  "office.motion": "look",
  "office.plate": "look",
  "office.start": "look",
  "office.listFilter": "look",
  "notify.method": "notify",
  "notify.quietStart": "notify",
  "notify.quietEnd": "notify",
  "notify.timeZone": "notify",
  "mobile.enabled": "mobile",
  "app.resident": "app",
  "app.updateCheck": "app",
  "power.preventSleep": "app",
  "access.folders": "data",
  "data.historyDays": "data",
  "data.maskPatterns": "data",
};
/** 送信許可・権限モード・サンドボックスは、スマホ・タブレットでは「緊急時の制限」に出す */
const placeOf = (k: Key): Tab => (shownTab(PLACE[k]) ? PLACE[k] : "stop");

/**
 * その端末で出す分類。PCは「緊急時の制限」と「この端末」以外のすべて（同じ項目を「権限」で選ぶ）。
 * タブレットはPCでだけ変更する項目を除く。スマホはさらに「この端末」を除く（スマホの設定のタブにあるため）
 */
const shownTab = (k: Tab) => {
  const layout = currentLayout();
  if (layout === "pc") return k !== "device" && k !== "stop";
  return !PC_TABS.includes(k) && (layout === "tablet" || k !== "device");
};
const groups = (): SideGroup<Tab>[] => GROUPS.map((g) => g.filter(([k]) => shownTab(k))).filter((g) => g.length);
const tabName = (k: Tab) => GROUPS.flat().find(([x]) => x === k)?.[1] ?? "設定";
/** スマホの「設定」に並べる分類。スマホでは分類ごとに1画面で開く */
export const phoneSettings = () => groups().flat();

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
  "run.concurrency": "AIDC全体の同時実行数",
  "run.perProject": "プロジェクトごとの同時実行数",
  "run.retries": "失敗時の再試行回数",
  "run.corrections": "記入漏れの差し戻し回数",
  "ai.manager.model": "部長の既定モデル",
  "ai.manager.effort": "部長の既定の effort レベル",
  "ai.member.model": "メンバーの既定モデル",
  "ai.member.effort": "メンバーの既定の effort レベル",
  "power.preventSleep": "作業中のスリープ防止",
  "app.resident": "メニューバーに常駐",
  "app.updateCheck": "アップデートの自動確認",
  "run.taskMinutes": "作業1回の制限時間",
  "run.workflowSize": "UltraCode の規模",
  "run.totalMinutes": "プロジェクト1回の制限時間",
  "run.approvalHint": "部長が推奨する承認ステップ",
  "run.onPause": "中断時の実行中の作業",
  "run.resumeOnStart": "起動時の再開",
  "run.showCost": "参考料金の表示",
  "office.names": "社員名の表示",
  "office.bubbles": "状態の吹き出し",
  "office.motion": "社員のアニメーション",
  "office.plate": "部署の表示内容",
  "office.start": "起動時の表示エリア",
  "office.listFilter": "プロジェクト一覧の初期表示",
  "access.folders": "専用フォルダの範囲",
  "access.capabilities": "社員に許可するツール",
  "access.external": "外部送信の制限",
  "access.permissionMode": "権限モード",
  "access.fence": "サンドボックス",
  "access.claudeTools": "社員に許可する MCP",
  "access.claudeToolsOff": "社員に使わせないスキル・プラグイン",
  "access.policy": "Auto の拒否ルール",
  "data.historyDays": "業務履歴の保存期間",
  "data.maskPatterns": "APIキーなどの自動検出",
  "mobile.enabled": "スマホ・タブレットからの操作",
  "notify.method": "承認・決裁の通知方法",
  "notify.quietStart": "通知停止の開始時刻",
  "notify.quietEnd": "通知停止の終了時刻",
  "notify.timeZone": "通知停止のタイムゾーン",
};

/** 入力できる範囲。項目の説明の頭にいつも出し、外れていれば項目の下に示す */
const RANGES: Partial<Record<Key, readonly [number, number, string]>> = {
  "run.concurrency": [1, 8, "件"],
  "run.perProject": [1, 8, "件"],
  "run.retries": [0, 5, "回"],
  "run.corrections": [0, 5, "回"],
  "run.taskMinutes": [5, 240, "分"],
  "run.totalMinutes": [30, 1440, "分"],
};
const outOfRange = (k: Key, v: string) => {
  const r = RANGES[k];
  return Boolean(r) && !(/^\d+$/.test(v) && Number(v) >= (r?.[0] ?? 0) && Number(v) <= (r?.[1] ?? 0));
};

/** 保存したあとと、変える前に下の帯に出す文。書いていない分類は、次の実行から反映する */
const NOW: [string, string] = ["保存し、反映しました", "保存すると、すぐに反映します"];
const SAVED: Partial<Record<Tab, [string, string]>> = {
  look: NOW,
  data: NOW,
  mobile: NOW,
  company: NOW,
  app: NOW,
  notify: ["保存しました。次の通知から反映します", "変更は次の通知から反映します"],
};
const NEXT: [string, string] = ["保存しました。次の実行から反映します", "変更は次の実行から反映します"];
const effect = (t: Tab) => SAVED[t] ?? NEXT;

/** 元に戻せない結果を含む変更。保存の前に、何が起きるかを確かめる */
async function risksOf(values: Partial<SettingsValues>, now: SettingsValues): Promise<string[]> {
  const out: string[] = [];
  const days = Number(values["data.historyDays"] ?? 0);
  const was = Number(now["data.historyDays"]);
  if (days > 0 && (was === 0 || days < was)) {
    const d = new Date(Date.now() - days * 86_400_000);
    const before = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
    const { count } = await call<{ count: number }>("GET", `/api/data/history/count?before=${before}`);
    out.push(
      count > 0
        ? `${days}日より前の業務履歴${count}件を、1時間以内に削除します。`
        : `今後、${days}日を過ぎた業務履歴を自動で削除します。`,
    );
  }
  if (values["data.maskPatterns"] === "1" && now["data.maskPatterns"] !== "1")
    out.push("保存済みのデータに含まれるAPIキーなども、伏せ字にします。");
  return out;
}

export function SettingsSheet({
  onBack,
  tab: initial = "perm",
  tool,
}: {
  onBack?: () => void;
  tab?: Tab;
  /** ツールの分類の中で、初めから開いておく一覧 */
  tool?: ToolKind;
}) {
  const { nav, org, setGuard, leave } = useApp();
  departmentName = (id) => org?.departments.find((d) => d.id === id)?.name;
  const settings = useLive<SettingsResponse>("/api/settings", ["settings"]);
  const [tab, setTab] = useState<Tab>(
    shownTab(initial) ? initial : currentLayout() === "tablet" ? "device" : isPhone() ? "stop" : "perm",
  );
  const [sub, setSub] = useState<Sub | undefined>(tool);
  // 「開く」の先から戻ったら、開いたボタンにキーボードの位置を戻す
  const opened = useRef<Sub>(undefined);
  const tabsId = useId();
  const [draft, setDraft] = useState<Partial<SettingsValues>>({});
  // 自分の保存を持つ欄の書きかけ。ほかの分類へ移っても消えないよう、ここで持つ
  const [skills, setSkills] = useState<ToolsDraft>();
  const [company, setCompany] = useState<CompanyForm>();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  // トークンや機密値など、自分の保存を持つ欄の書きかけ。分類を移ると消えるため、移る前に尋ねる
  const [typing, setTyping] = useState<ReadonlySet<string>>(new Set());
  const tell = useCallback(
    (id: string, on: boolean) =>
      setTyping((t) => {
        if (t.has(id) === on) return t;
        const next = new Set(t);
        if (on) next.add(id);
        else next.delete(id);
        return next;
      }),
    [],
  );
  const [risks, setRisks] = useState<string[]>();
  const content = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string>();
  const [stale, setStale] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<string>();
  const s = settings.data;
  const value = (k: Key) => draft[k] ?? s?.values[k] ?? "";
  const set = (k: Key, v: string) => {
    setSaved(undefined);
    setError(undefined);
    setRisks(undefined);
    setDraft((d) => ({ ...d, [k]: v }));
  };
  const changed = s ? (Object.keys(draft) as Key[]).filter((k) => draft[k] !== s.values[k]) : [];
  const unsaved = changed.length + (skills ? 1 : 0) + (company ? 1 : 0);
  const count = changed.length + (company ? 1 : 0);
  const marked = new Set<Tab>([
    ...changed.map(placeOf),
    ...(skills ? (["tools"] as const) : []),
    ...(company ? (["company"] as const) : []),
    ...(typing.size ? [tab] : []),
  ]);
  const dirty = useRef(false);
  dirty.current = unsaved > 0 || typing.size > 0;
  useEffect(() => {
    setGuard({ dirty: () => dirty.current, save: async () => false, plain: true });
    return () => setGuard(null);
  }, [setGuard]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 開く場所が変わるたびに、上から見せる
  useEffect(() => {
    content.current?.scrollTo(0, 0);
    if (sub) content.current?.querySelector<HTMLElement>(".tool-back")?.focus({ preventScroll: true });
    else if (opened.current) content.current?.querySelector<HTMLElement>(`[data-open="${opened.current}"]`)?.focus();
    opened.current = sub;
  }, [tab, sub]);
  const openSub = (v: Sub | undefined) => leave(() => setSub(v), typing.size > 0);
  const go = (t: Tab) =>
    leave(() => {
      setSaved(undefined);
      setRisks(undefined);
      setError(undefined);
      opened.current = undefined;
      setSub(undefined);
      setTab(t);
    }, typing.size > 0);

  const save = async (sure = false) => {
    if (!s) return;
    const wrong = changed.find((k) => outOfRange(k, draft[k] ?? ""));
    if (wrong) {
      setTab(placeOf(wrong));
      setSub(undefined);
      setError(`${SETTING_LABELS[wrong]}が、入力できる範囲の外です`);
      return;
    }
    setSaving(true);
    setError(undefined);
    setStale(false);
    try {
      const values = Object.fromEntries(changed.map((k) => [k, draft[k]])) as Partial<SettingsValues>;
      if (!sure) {
        const r = await risksOf(values, s.values);
        if (r.length) {
          setRisks(r);
          return;
        }
      }
      const effects = new Set([...changed.map((k) => effect(placeOf(k))[0]), ...(company ? [NOW[0]] : [])]);
      if (company) {
        await call("POST", "/api/company", { ...company, version: org?.company.version });
        setCompany(undefined);
      }
      if (changed.length) {
        await call<SettingsResponse>("POST", "/api/settings", { values, version: s.version });
        setDraft({});
      }
      setRisks(undefined);
      // 違う時に反映されるものを一緒に保存したときは、言い切らない
      setSaved(effects.size === 1 ? [...effects][0] : "保存しました");
      void settings.reload();
    } catch (e) {
      setRisks(undefined);
      setError(errorText(e));
      setStale(e instanceof ApiError && e.stale);
    } finally {
      setSaving(false);
    }
  };
  const reset = () => {
    setDraft({});
    setCompany(undefined);
    setError(undefined);
    setStale(false);
    setRisks(undefined);
  };

  const phone = currentLayout() === "phone";
  return (
    <UnsavedContext.Provider value={tell}>
      <Sheet
        title={phone ? tabName(tab) : "設定"}
        onClose={nav.close}
        onBack={onBack}
        wide
        className="settings"
        contentRef={content}
        side={{
          id: tabsId,
          value: tab,
          // スマホでは、設定の一覧（PhoneApp）から分類ごとに1画面で開く
          nav: !phone && (
            <SideNav<Tab> id={tabsId} label="設定の分類" groups={groups()} value={tab} marked={marked} onChange={go} />
          ),
        }}
        footer={
          isKind(sub) ? (
            <div className="foot-slot" ref={setSlot} />
          ) : tab === "device" || sub ? undefined : risks ? (
            <>
              <span className="note-left foot-risk" role="alert">
                {risks.join("")}元に戻せません。
              </span>
              <button type="button" className="btn" disabled={saving} onClick={() => setRisks(undefined)}>
                キャンセル
              </button>
              <button type="button" className="btn danger-fill" disabled={saving} onClick={() => void save(true)}>
                保存する
              </button>
            </>
          ) : (
            <>
              {error ? (
                <span className="note-left foot-error" role="alert">
                  {error}
                  {stale && (
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => {
                        reset();
                        void settings.reload();
                      }}
                    >
                      最新の状態に更新
                    </button>
                  )}
                </span>
              ) : (
                <span className="note-left" aria-live="polite">
                  {saved ?? (count > 0 ? `${count}件の変更があります` : effect(tab)[1])}
                </span>
              )}
              <button type="button" className="btn" disabled={count === 0 || saving} onClick={reset}>
                元に戻す
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={count === 0 || saving}
                onClick={() => void save()}
              >
                保存
              </button>
            </>
          )
        }
      >
        <Notice text={settings.error} />
        {tab === "device" && (
          <>
            <section className="section device-tab">
              <h3>この端末</h3>
              <ThisDevice />
            </section>
            <section className="section">
              <SectionHead title="PCでだけ変更できる項目" note={PC_ONLY_NOTE} more={PC_ONLY_LIST} />
            </section>
          </>
        )}
        {s && tab === "stop" && (
          <>
            <ExternalStop value={value} set={set} />
            <PermissionStop value={value} set={set} />
          </>
        )}
        {sub && sub !== "installs" && (
          <button type="button" className="link tool-back" onClick={() => openSub(undefined)}>
            <Icon name="back" />
            {tabName(tab)}に戻る
          </button>
        )}
        {s && !sub && tab === "perm" && (
          <>
            <External value={value} set={set} onDest={() => openSub("dest")} />
            <PermissionMode value={value} set={set} />
            <CompanyRules />
            <FenceSetting value={value} set={set} />
          </>
        )}
        {s && sub === "dest" && <Destinations value={value} />}
        {s && !sub && tab === "tools" && <ToolsTab value={value} set={set} skills={skills} onOpen={openSub} />}
        {isKind(sub) && <CompanyTools key={sub} initial={sub} draft={skills} setDraft={setSkills} slot={slot} />}
        {sub === "installs" && <InstalledTools onBack={() => openSub(undefined)} />}
        {tab === "tools" && sub && !isKind(sub) && sub !== "installs" && <ToolView tool={sub as ToolId} />}
        {s && tab === "model" && <ModelTab value={value} set={set} />}
        {s && tab === "run" && <RunTab value={value} set={set} />}
        {tab === "company" && <CompanyTab form={company} setForm={setCompany} />}
        {s && tab === "look" && <LookTab value={value} set={set} />}
        {s && tab === "notify" && <NotifyTab value={value} set={set} />}
        {s && tab === "mobile" && <MobileTab value={value} set={set} />}
        {s && !sub && tab === "data" && <DataTab value={value} set={set} onOpen={openSub} />}
        {sub === "export" && <HistoryExport />}
        {sub === "delete" && <HistoryDelete />}
        {sub === "secrets" && <Secrets />}
        {sub === "backup" && <Backups />}
        {s && !sub && tab === "app" && (
          <>
            <ResidentSection value={value} set={set} />
            <VersionSection value={value} set={set} />
            {currentLayout() === "pc" && (
              <>
                <ConnSection />
                <Diagnostics />
              </>
            )}
            <section className="section">
              <h3>設定の変更履歴</h3>
              <OpenRow
                name="変更した日時、項目、端末"
                note={s.history[0] && `最後の変更：${when(s.history[0].changedAt)}`}
                label="設定の変更履歴を開く"
                k="log"
                onOpen={() => openSub("log")}
              />
            </section>
          </>
        )}
        {s && sub === "log" && <ChangeLog history={s.history} />}
      </Sheet>
    </UnsavedContext.Provider>
  );
}

/** 設定 › アプリの「設定の変更履歴」：いつ、何を、どの端末から変えたか */
function ChangeLog({ history }: { history: SettingsResponse["history"] }) {
  if (!history.length) return <p className="empty">まだ変更はありません。</p>;
  const who = (h: (typeof history)[number]) => [h.actorName, h.device].filter(Boolean).join("・");
  if (currentLayout() === "phone")
    return (
      <ul className="line-list">
        {history.map((h) => (
          <li key={`${h.version}-${h.key}`} className="log-row">
            <b>{SETTING_LABELS[h.key] ?? h.key}</b>
            <span>
              {show(h.key, h.previous ?? "")} → {show(h.key, h.value)}
            </span>
            <span className="muted small">
              版{h.version}・{when(h.changedAt)}・{who(h)}
            </span>
          </li>
        ))}
      </ul>
    );
  return (
    <section className="section">
      <h3>設定の変更履歴</h3>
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
          {history.map((h) => (
            <tr key={`${h.version}-${h.key}`}>
              <td className="num">{h.version}</td>
              <td className="nowrap">{when(h.changedAt)}</td>
              <td>{SETTING_LABELS[h.key] ?? h.key}</td>
              <td>
                {show(h.key, h.previous ?? "")} → {show(h.key, h.value)}
              </td>
              <td className="nowrap muted">{who(h)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

const NOTIFY_METHOD: [string, string][] = [
  ["push", "プッシュ通知とアプリ内通知"],
  ["app", "アプリ内通知のみ"],
];

/** 設定の値を画面の言葉にする */
function show(k: Key, v: string) {
  if (k === "notify.method") return NOTIFY_METHOD.find(([x]) => x === v)?.[1] ?? v;
  if (k.endsWith(".model")) return MODELS.find(([m]) => m === v)?.[1] ?? v;
  if (k.endsWith(".effort")) return EFFORTS.find(([m]) => m === v)?.[1] ?? v;
  if (k === "power.preventSleep") return v === "1" ? "防止する" : "防止しない";
  if (k === "app.resident") return v === "1" ? "常駐する" : "常駐しない";
  if (k === "app.updateCheck") return v === "1" ? "確認する" : "確認しない";
  if (k === "data.maskPatterns") return v === "1" ? "伏せ字にする" : "伏せ字にしない";
  if (k === "mobile.enabled") return v === "1" ? "有効" : "無効";
  if (k === "data.historyDays") return historyDaysText(v);
  if (k === "run.taskMinutes" || k === "run.totalMinutes") return `${v}分`;
  if (k === "run.onPause") return ON_PAUSE.find(([x]) => x === v)?.[1] ?? v;
  if (k === "run.resumeOnStart") return RESUME.find(([x]) => x === v)?.[1] ?? v;
  if (k === "run.showCost") return v === "1" ? "表示する" : "表示しない";
  if (k === "run.approvalHint") return v === "1" ? "あらかじめ選択する" : "選択しない";
  if (k === "run.workflowSize") return WORKFLOW_SIZE.find(([x]) => x === v)?.[1] ?? v;
  if (k === "office.names") return v === "hover" ? "マウスを重ねたとき" : "常に表示";
  if (k === "office.bubbles") return v === "1" ? "表示する" : "表示しない";
  if (k === "office.motion") return v === "1" ? "再生する" : "再生しない";
  if (k === "office.plate") return PLATE.find(([x]) => x === v)?.[1] ?? v;
  if (k === "office.start") return v === "all" ? "オフィス全体" : (departmentName?.(v) ?? "部署の部屋");
  if (k === "office.listFilter") return LIST_FILTER.find(([x]) => x === v)?.[1] ?? v;
  if (k === "access.folders") return foldersText(v);
  if (k === "access.capabilities") return capabilitiesText(v);
  if (k === "access.external") return externalText(v);
  if (k === "access.permissionMode") return permissionModeText(v);
  if (k === "access.fence") return fenceText(v);
  if (k === "access.claudeTools" || k === "access.claudeToolsOff") return toolsText(v);
  if (k === "access.policy") return v ? `${v.split("\n").filter(Boolean).length}行` : "なし";
  return v;
}

/** 部署の id から名前を引く（変更履歴の表示に使う。画面を開いたときに組織から決める） */
let departmentName: ((id: string) => string | undefined) | undefined;

const ON_PAUSE = [
  ["finish", "完了を待って停止", "作業の結果を受け取ってから止めます。"],
  ["now", "すぐに停止", "作業を途中で止めます。再開すると、止めたところから続けます。"],
] as const;
const RESUME = [
  ["auto", "自動で再開", "起動すると、続きから進めます。"],
  ["hold", "中断したまま待機", "「再開」を押すまで進めません。"],
] as const;
/** UltraCode の規模（Q127）。同時に動く数は WORKFLOW_MAX_CONCURRENT と合わせる */
const WORKFLOW_SIZE = [
  ["small", "小", `同時に${WORKFLOW_MAX_CONCURRENT.small}件まで`],
  ["medium", "中", `同時に${WORKFLOW_MAX_CONCURRENT.medium}件まで`],
  ["large", "大", `同時に${WORKFLOW_MAX_CONCURRENT.large}件まで`],
] as const;
const PLATE = [
  ["status", "部署名と進捗"],
  ["name", "部署名のみ"],
] as const;
export const LIST_FILTER = [
  ["active", "依頼中"],
  ["draft", "未依頼"],
  ["completed", "完了"],
  ["cancelled", "中止"],
  ["all", "すべて"],
] as const;

/** いくつかから1つを選ぶ設定 */
function Choice({
  k,
  options,
  help,
  more,
  value,
  set,
}: TabProps & {
  k: Key;
  options: readonly (readonly [string, string, string?])[];
  help?: string;
  more?: string;
}) {
  const id = useId();
  return (
    <Field label={SETTING_LABELS[k]} id={id} help={help} more={more}>
      <RadioList
        label={SETTING_LABELS[k]}
        options={options.map(([v, label, note]) => ({ value: v, label, note }))}
        value={value(k)}
        onChange={(v) => set(k, v)}
      />
    </Field>
  );
}

export type TabProps = { value(k: Key): string; set(k: Key, v: string): void };

/** 設定 › アプリの「Claude Code への接続」 */
function ConnSection() {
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
        <h3>Claude Code への接続</h3>
        <div className="status">
          <Row
            label="接続先"
            value={
              agent ? (agent.mode === "replay" ? "試験用の応答" : "インストール済みの Claude Code") : "確認しています…"
            }
            note={
              agent
                ? [agent.detail, agent.version && `バージョン ${agent.version}`].filter(Boolean).join("・")
                : undefined
            }
            bad={agent ? !agent.available : false}
          />
          <Row
            label="認証"
            value={usage.data ? authText(usage.data.auth) : usage.error ? "確認できません" : "確認しています…"}
            bad={Boolean(usage.error)}
          />
          {health.state.kind === "error" && (
            <Row label="AIDC 本体" value="接続できません" note={health.state.message} bad />
          )}
          {health.state.kind === "ok" && health.state.health.agentCheck && (
            <Row
              label="Claude Code の更新"
              value={`${health.state.health.agentCheck.previous} → ${health.state.health.agentCheck.version}`}
              note={`${when(health.state.health.agentCheck.checkedAt)}の起動で確認しました：${health.state.health.agentCheck.available ? "利用可能" : health.state.health.agentCheck.detail}`}
              bad={!health.state.health.agentCheck.available}
            />
          )}
        </div>
        <div className="test-row">
          <button type="button" className="btn" disabled={test.busy} onClick={() => void runTest()}>
            {test.busy ? "確認中…" : "接続テスト"}
          </button>
          <span className="muted" aria-live="polite">
            {test.status
              ? `${when(test.status.checkedAt)}に確認しました：${test.status.available ? "利用可能" : "利用できません"}`
              : "インストールとログインの状態を確認します。使用量は増えません。"}
          </span>
        </div>
        <Notice text={test.error} />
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

function NumberField({ k, help, more, value, set }: TabProps & { k: Key; help: string; more?: string }) {
  const id = useId();
  const [min, max, unit] = RANGES[k] ?? [0, 0, ""];
  const wrong = outOfRange(k, value(k));
  return (
    <Field label={SETTING_LABELS[k]} id={id} help={`${min}〜${max}${unit}。${help}`} more={more}>
      <div>
        <span className="with-unit">
          <input
            id={id}
            type="number"
            className="num-input"
            min={min}
            max={max}
            value={value(k)}
            aria-invalid={wrong || undefined}
            aria-describedby={wrong ? `${id}-e` : undefined}
            onChange={(e) => set(k, e.target.value)}
          />
          {unit}
        </span>
        {wrong && (
          <p className="need-text" id={`${id}-e`}>
            {min}〜{max}の数を入力してください
          </p>
        )}
      </div>
    </Field>
  );
}

function Toggle({ k, on, help, more, value, set }: TabProps & { k: Key; on: string; help: string; more?: string }) {
  const id = useId();
  return (
    <Field label={SETTING_LABELS[k]} id={id} help={help} more={more}>
      <label className="switch">
        <input
          id={id}
          type="checkbox"
          checked={value(k) === "1"}
          onChange={(e) => set(k, e.target.checked ? "1" : "0")}
        />
        {on}
      </label>
    </Field>
  );
}

/** 設定 › 通知 */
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
        <h3>通知方法</h3>
        <Choice
          k="notify.method"
          options={NOTIFY_METHOD}
          help="通知に表示するのは、部署名と依頼の種類だけです。"
          more="通知の対象は、部長・相談役からCEOへの依頼と、部署の部屋でのCEOへのメンションです。業務の内容は表示しません。スマホ・タブレットのプッシュ通知は、ホーム画面に追加したAIDCの「設定 › この端末」で有効にします。"
          value={value}
          set={set}
        />
      </section>
      <section className="section">
        <h3>通知を停止する時間帯</h3>
        <Field
          label="開始時刻"
          id={startId}
          help="開始と終了の両方を入力すると有効になります。"
          more="この時間帯は、スマホ・タブレットに通知を送りません。終了後に、件数だけをまとめて1回通知します。日付をまたぐ設定もできます。"
        >
          <input id={startId} type="time" value={start} onChange={(e) => set("notify.quietStart", e.target.value)} />
        </Field>
        <Field label="終了時刻" id={endId}>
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
              時間帯を解除
            </button>
          </div>
        )}
        <Field label="タイムゾーン" id={tzId} help="PCを別の地域で使っても、選んだ地域の時刻で判定します。">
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

function LookTab({ value, set }: TabProps) {
  const { org } = useApp();
  const startId = useId();
  const depts = (org?.departments ?? []).filter((d) => !d.dissolved);
  const start = value("office.start");
  const plan = (
    <section className="section">
      <h3>計画書の確認</h3>
      <Toggle
        k="run.approvalHint"
        on="あらかじめ選択する"
        help="計画書の確認画面で、部長が推奨したステップを最初から選択しておきます。"
        more="選択はいつでも外せます。計画の変更では、この設定に関係なく、前の版で選んだ未完了のステップを選択します。"
        value={value}
        set={set}
      />
    </section>
  );
  const cost = (
    <section className="section">
      <h3>使用量の画面</h3>
      <Toggle
        k="run.showCost"
        on="表示する"
        help="サブスクリプションの請求額ではありません。"
        more="APIで実行した場合の料金の目安です。使用量の画面に表示します。"
        value={value}
        set={set}
      />
    </section>
  );
  if (currentLayout() === "phone")
    return (
      <>
        {plan}
        {cost}
      </>
    );
  return (
    <>
      <section className="section">
        <h3>オフィス</h3>
        <Choice
          k="office.names"
          options={[
            ["always", "常に表示"],
            ["hover", "マウスを重ねたとき"],
          ]}
          help="選択中の社員の名前は、常に表示します。"
          value={value}
          set={set}
        />
        <Toggle
          k="office.bubbles"
          on="表示する"
          help="対応待ち・停止中の社員の上に、状態を表示します。"
          more="社員名を表示していないときに出ます。Messageのやり取りの吹き出しは、この設定に関係なく表示します。"
          value={value}
          set={set}
        />
        <Toggle
          k="office.motion"
          on="再生する"
          help="オフにすると、社員は席や窓口から動きません。"
          more="OSで「視差効果を減らす」を有効にしている場合は、この設定に関係なく再生しません。"
          value={value}
          set={set}
        />
        <Choice
          k="office.plate"
          options={PLATE}
          help="進捗には、進行中のステップと状態を表示します。"
          value={value}
          set={set}
        />
        <Field
          label={SETTING_LABELS["office.start"]}
          id={startId}
          help="部署の部屋を選ぶと、その部屋を拡大して表示します。"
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
      </section>
      <section className="section">
        <h3>プロジェクト一覧</h3>
        <Choice
          k="office.listFilter"
          options={LIST_FILTER}
          help="ツールバーから開いたときの絞り込みです。"
          value={value}
          set={set}
        />
      </section>
      {plan}
      {cost}
    </>
  );
}

/** 設定 › モデル */
function ModelTab({ value, set }: TabProps) {
  return (
    <section className="section">
      <SectionHead
        title="既定のモデルと effort レベル"
        note="役割に推奨値がない社員に適用します。"
        more="社員ごとに決めたモデルと effort レベルがあれば、そちらを優先します。利用可能なモデルは Fable・Opus・Sonnet・Haiku です。"
      />
      <ModelFields who="manager" label="部長" value={value} set={set} />
      <ModelFields who="member" label="メンバー" value={value} set={set} />
    </section>
  );
}

/** 設定 › 実行：同時に動かす数、止める時間、失敗や中断のときの動き */
function RunTab({ value, set }: TabProps) {
  return (
    <>
      <section className="section">
        <h3>同時実行数</h3>
        <NumberField
          k="run.concurrency"
          help="増やすと早く進みますが、使用制限に達しやすくなります。"
          more="部長とメンバーの作業を合わせた数です。既定は1件です。別のプロジェクトの作業や、同じプロジェクト内で並行できるステップを同時に実行します。"
          value={value}
          set={set}
        />
        <NumberField
          k="run.perProject"
          help="計画書に並行できるステップがあるときの上限です。"
          more="既定は3件です。1人の社員が同時に実行するのは1件だけです。"
          value={value}
          set={set}
        />
        <Choice
          k="run.workflowSize"
          options={WORKFLOW_SIZE}
          help="大きくすると、使用制限に達しやすくなります。"
          more="UltraCode の権限を持つ社員が、1回の作業の中でサブエージェントを並列に動かすときの目安です。件数は、UltraCode のワークフロー1つあたりの上限です。既定は「小」です。"
          value={value}
          set={set}
        />
      </section>
      <section className="section">
        <h3>作業の制限時間</h3>
        <NumberField
          k="run.taskMinutes"
          help="超えると停止し、失敗として扱います。"
          more="再試行はせず、その後の対応は部長が判断します。部長の作業の場合は、CEOが判断します。"
          value={value}
          set={set}
        />
        <NumberField
          k="run.totalMinutes"
          help="超えると中断し、受信箱に通知します。"
          more="AIの実行時間の合計です。定期プロジェクトでは、1回ごとに計測します。再開すると、0分から計測し直します。"
          value={value}
          set={set}
        />
      </section>
      <section className="section">
        <h3>失敗時のやり直し</h3>
        <NumberField
          k="run.retries"
          help="AIの実行が一時的な問題で止まったときの再試行です。"
          more="間隔を倍に延ばしながら再試行します。超えると、部長またはCEOに通知します。"
          value={value}
          set={set}
        />
        <NumberField
          k="run.corrections"
          help="計画書や報告の記入漏れを、AIに直させる回数です。"
          more="超えると、部長またはCEOに通知します。"
          value={value}
          set={set}
        />
      </section>
      <section className="section">
        <h3>中断・再開</h3>
        <Choice k="run.onPause" options={ON_PAUSE} value={value} set={set} />
        <Choice
          k="run.resumeOnStart"
          options={RESUME}
          help="前回の終了時に進行中だったプロジェクトの扱いです。"
          value={value}
          set={set}
        />
      </section>
    </>
  );
}

/** 設定 › 会社：会社名とCEOの名前・ID */
function CompanyTab({ form, setForm }: { form: CompanyForm | undefined; setForm(f: CompanyForm | undefined): void }) {
  const { org } = useApp();
  const ceo = org?.employees.find((e) => e.id === org.company.ceoId);
  if (!org || !ceo) return null;
  const v = form ?? { name: org.company.name, ceoName: ceo.name, ceoHandle: ceo.handle };
  const change = (k: keyof typeof v, val: string) => {
    const next = { ...v, [k]: val };
    const same = next.name === org.company.name && next.ceoName === ceo.name && next.ceoHandle === ceo.handle;
    setForm(same ? undefined : next);
  };
  return (
    <section className="section">
      <SectionHead
        title="会社情報"
        note="変更は、過去のメッセージも含むすべての表示に反映します。"
        more="CEOの見た目は、「人事 › 社員」のCEOの詳細で変更できます。"
      />
      <Field label="会社名" id="co-name" required>
        <input id="co-name" type="text" value={v.name} onChange={(e) => change("name", e.target.value)} />
      </Field>
      <Field label="CEOの名前" id="co-ceo" required>
        <input id="co-ceo" type="text" value={v.ceoName} onChange={(e) => change("ceoName", e.target.value)} />
      </Field>
      <Field
        label="CEOのID"
        id="co-handle"
        required
        help="半角の英小文字・数字・「.」「-」が使えます。"
        more="Messageでのメンションに使います。"
      >
        <input
          id="co-handle"
          type="text"
          value={v.ceoHandle}
          autoComplete="off"
          onChange={(e) => change("ceoHandle", e.target.value.replace(/^@/, ""))}
        />
      </Field>
    </section>
  );
}

/** 設定 › アプリの「常駐・スリープ」：この Mac で AIDC を動かし続けるための2つ */
function ResidentSection({ value, set }: TabProps) {
  return (
    <section className="section">
      <h3>常駐・スリープ</h3>
      <Toggle
        k="app.resident"
        on="常駐する"
        help="オフの場合、ウィンドウを閉じると作業も止まります。"
        more="オンの場合、ウィンドウを閉じてもAIDCは動き続け、メニューバーのアイコンから開けます。オフの場合は、ウィンドウを閉じるとAIDCも終了し、作業は次の起動時に続きから再開します。"
        value={value}
        set={set}
      />
      <Toggle
        k="power.preventSleep"
        on="防止する"
        help="ノートPCを閉じた場合や、電源を切った場合は防止できません。"
        more="AIの作業中だけ、PCをスリープさせません。"
        value={value}
        set={set}
      />
    </section>
  );
}

/** 設定 › アプリの「バージョン情報」 */
function VersionSection({ value, set }: TabProps) {
  const { nav } = useApp();
  const health = useHealth();
  const update = useUpdate();
  const version = health.state.kind === "ok" ? health.state.health.appVersion : undefined;
  return (
    <section className="section">
      <h3>バージョン情報</h3>
      <div className="status">
        <Row
          label="バージョン"
          value={version ?? "確認できません"}
          note={update ? `新しいバージョン ${update.latest} があります` : undefined}
        />
      </div>
      {currentLayout() === "pc" && (
        <div className="btns">
          <button type="button" className="btn" onClick={() => nav.open({ kind: "update" })}>
            アップデートを確認
          </button>
        </div>
      )}
      <Toggle
        k="app.updateCheck"
        on="確認する"
        help="新しいバージョンがあれば、画面の左上に表示します。"
        more="起動時と1日1回、GitHub で最新のバージョンを確認します。利用者の情報は送信しません。更新を選ぶまで、ダウンロードもインストールもしません。"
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

type CompanyForm = { name: string; ceoName: string; ceoHandle: string };

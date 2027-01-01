// 設定の項目と値の読み出し（設定の画面）。
// 権限や作業フォルダの確認からも読むため、ほかのモジュールに頼らない

import { existsSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  isBasicCapability,
  isToolCapability,
  type SettingsValues,
  WORKFLOW_SIZES,
  type WorkflowSize,
} from "@aidc/shared";
import { one } from "./util.ts";

type Key = keyof SettingsValues;

const MODELS = ["", "fable", "opus", "sonnet", "haiku"];
const EFFORTS = ["", "low", "medium", "high", "xhigh", "max"];

const int = (min: number, max: number) => (v: string) =>
  /^\d+$/.test(v) && Number(v) >= min && Number(v) <= max ? undefined : `${min}〜${max}の整数で指定してください`;
const oneOf = (list: string[]) => (v: string) =>
  list.includes(v) ? undefined : `${list.filter(Boolean).join("・")}から選んでください`;

const flag = oneOf(["0", "1"]);

/** 専用フォルダの範囲：PCの既存のフォルダの絶対パスの JSON 配列 */
function folderList(v: string) {
  let list: unknown;
  try {
    list = JSON.parse(v);
  } catch {
    return "フォルダの一覧を読めません";
  }
  if (!Array.isArray(list) || list.some((x) => typeof x !== "string")) return "フォルダの一覧を読めません";
  if (list.length > 20) return "登録できるのは20か所までです";
  for (const f of list as string[]) {
    if (!isAbsolute(f)) return `PCのフォルダを選んでください：${f}`;
    if (!existsSync(f) || !statSync(f).isDirectory()) return `フォルダが見つかりません：${f}`;
  }
  return undefined;
}

/** アプリ全体で実行できる操作：web・command・browser・ios・ultracode・install・github のカンマ区切り（空ならどれも使わない） */
const capabilitySet = (v: string) =>
  v === "" || v.split(",").every((c) => isBasicCapability(c) || c === "github")
    ? undefined
    : "WebSearch・WebFetch（web）・Bash（command）・ブラウザでの確認（browser）・iOS での確認（ios）・UltraCode（ultracode）・スキル・道具の導入（install）・GitHub（github）から選んでください";

/** 使わせてよいスキル・プラグイン・MCP（Q125）：skill:<名前> などの JSON の配列。300個まで */
function toolList(v: string) {
  let list: unknown;
  try {
    list = JSON.parse(v);
  } catch {
    return "ツールの一覧を読めません";
  }
  if (!Array.isArray(list) || list.some((x) => typeof x !== "string" || !isToolCapability(x)))
    return "ツールの一覧を読めません";
  return list.length > 300 ? "選べるのは300個までです" : undefined;
}

/** auto モードの拒否ルール（Q123）：1行に1つ、50行・4000文字まで */
const policyText = (v: string) =>
  v.length > 4000
    ? "Auto の拒否ルールは4000文字までにしてください"
    : v.split("\n").filter((l) => l.trim()).length > 50
      ? "Auto の拒否ルールは50行までにしてください"
      : undefined;

/** 最初に開くエリア：オフィス全体か部署の id */
const area = (v: string) => (/^(all|[A-Za-z0-9_-]{1,64})$/.test(v) ? undefined : "エリアを選んでください");

/** 時刻（HH:MM）。空なら使わない */
const clock = (v: string) =>
  v === "" || /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? undefined : "時刻は 22:00 の形で指定してください";

/** タイムゾーン（IANA の名前）。空ならPCのタイムゾーン */
function timeZone(v: string) {
  if (v === "") return undefined;
  try {
    new Intl.DateTimeFormat("en", { timeZone: v });
    return undefined;
  } catch {
    return `タイムゾーンが分かりません：${v}`;
  }
}

/** 項目ごとの既定値・確かめ方・画面と履歴に出す名前 */
export const SETTINGS: Record<Key, { default: string; check(v: string): string | undefined; label: string }> = {
  // 全体の上限8は M13 段階Bの利用枠の減り方を見てCEOが決めた（要件定義書 v0.89、開発計画の判断記録「同時に動かす数」）
  "run.concurrency": { default: "1", check: int(1, 8), label: "AIDC全体の同時実行数" },
  "run.perProject": { default: "3", check: int(1, 8), label: "プロジェクトごとの同時実行数" },
  "run.retries": { default: "2", check: int(0, 5), label: "失敗時の再試行回数" },
  "run.corrections": { default: "2", check: int(0, 5), label: "記入漏れの差し戻し回数" },
  "ai.manager.model": { default: "", check: oneOf(MODELS), label: "部長の既定モデル" },
  "ai.manager.effort": { default: "", check: oneOf(EFFORTS), label: "部長の既定の effort レベル" },
  "ai.member.model": { default: "", check: oneOf(MODELS), label: "メンバーの既定モデル" },
  "ai.member.effort": { default: "", check: oneOf(EFFORTS), label: "メンバーの既定の effort レベル" },
  "power.preventSleep": { default: "1", check: flag, label: "作業中のスリープ防止" },
  "app.resident": { default: "1", check: flag, label: "メニューバーに常駐" },
  "app.updateCheck": { default: "1", check: flag, label: "アップデートの自動確認" },
  "run.taskMinutes": { default: "30", check: int(5, 240), label: "作業1回の制限時間" },
  // 既定の「小」は CEO の決定（docs/proposals/ultracode.md 6-4）
  "run.workflowSize": { default: "small", check: oneOf([...WORKFLOW_SIZES]), label: "UltraCode の規模" },
  "run.totalMinutes": { default: "180", check: int(30, 1440), label: "プロジェクト1回の制限時間" },
  // 既定のオンは CEO の決定（docs/proposals/large-project-ui.md 3）
  "run.approvalHint": { default: "1", check: flag, label: "部長が推奨する承認ステップ" },
  "run.onPause": { default: "finish", check: oneOf(["finish", "now"]), label: "中断時の実行中の作業" },
  "run.resumeOnStart": { default: "auto", check: oneOf(["auto", "hold"]), label: "起動時の再開" },
  "run.showCost": { default: "0", check: flag, label: "参考料金の表示" },
  "office.names": { default: "always", check: oneOf(["always", "hover"]), label: "社員名の表示" },
  "office.bubbles": { default: "1", check: flag, label: "状態の吹き出し" },
  "office.motion": { default: "1", check: flag, label: "社員のアニメーション" },
  "office.plate": { default: "status", check: oneOf(["status", "name"]), label: "部署の表示内容" },
  "office.start": { default: "all", check: area, label: "起動時の表示エリア" },
  "office.listFilter": {
    default: "active",
    check: oneOf(["active", "draft", "completed", "cancelled", "all"]),
    label: "プロジェクト一覧の初期表示",
  },
  "access.folders": { default: "[]", check: folderList, label: "専用フォルダの範囲" },
  "access.capabilities": {
    default: "web,command,browser,install",
    check: capabilitySet,
    label: "社員に許可するツール",
  },
  "access.external": { default: "all", check: oneOf(["all", "read", "none"]), label: "外部送信の制限" },
  "access.permissionMode": { default: "auto", check: oneOf(["ask", "auto"]), label: "権限モード" },
  "access.policy": { default: "", check: policyText, label: "Auto の拒否ルール" },
  "access.fence": { default: "wide", check: oneOf(["standard", "wide"]), label: "サンドボックス" },
  "access.claudeTools": { default: "[]", check: toolList, label: "社員に許可する MCP" },
  "access.claudeToolsOff": { default: "[]", check: toolList, label: "社員に使わせないスキル・プラグイン" },
  "data.historyDays": {
    default: "0",
    check: oneOf(["0", "30", "90", "180", "365"]),
    label: "業務履歴の保存期間",
  },
  "mobile.enabled": { default: "1", check: flag, label: "スマホ・タブレットからの操作" },
  "data.maskPatterns": { default: "1", check: flag, label: "APIキーなどの自動検出" },
  "notify.method": { default: "push", check: oneOf(["push", "app"]), label: "承認・決裁の通知方法" },
  "notify.quietStart": { default: "", check: clock, label: "通知停止の開始時刻" },
  "notify.quietEnd": { default: "", check: clock, label: "通知停止の終了時刻" },
  "notify.timeZone": { default: "", check: timeZone, label: "通知停止のタイムゾーン" },
};

export const KEYS = Object.keys(SETTINGS) as Key[];

export function settingValue(db: DatabaseSync, key: Key): string {
  const value = one<{ value: string }>(db, "SELECT value FROM settings WHERE key = ?", key)?.value;
  // v0.133 で「完了・中止」を2つに分けた。前の版で選んでいたら「完了」で開く
  if (key === "office.listFilter" && value === "done") return "completed";
  return value ?? SETTINGS[key].default;
}

/** UltraCode の規模（Q127）。保存した値が分からなければ既定の小 */
export function workflowSize(db: DatabaseSync): WorkflowSize {
  const v = settingValue(db, "run.workflowSize");
  return (WORKFLOW_SIZES as readonly string[]).includes(v) ? (v as WorkflowSize) : "small";
}

export function settingsVersion(db: DatabaseSync): number {
  return one<{ v: number | null }>(db, "SELECT max(version) AS v FROM settings_history")?.v ?? 0;
}

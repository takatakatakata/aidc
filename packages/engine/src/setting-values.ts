// 設定の項目と値の読み出し（設定 › Claude Code・実行管理・オフィス表示・アクセス権限・データ管理）。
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

/** 専用フォルダに選べる場所：PCの既存のフォルダの絶対パスの JSON 配列 */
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

/** アプリ全体で実行できる操作：web・command・browser・ios・ultracode・github のカンマ区切り（空ならどれも使わない） */
const capabilitySet = (v: string) =>
  v === "" || v.split(",").every((c) => isBasicCapability(c) || c === "github")
    ? undefined
    : "WebSearch・WebFetch（web）・Bash（command）・ブラウザでの確認（browser）・iOS での確認（ios）・UltraCode（ultracode）・GitHub（github）から選んでください";

/** 使わせてよいスキル・プラグイン・MCP（Q125）：skill:<名前> などの JSON の配列。300個まで */
function toolList(v: string) {
  let list: unknown;
  try {
    list = JSON.parse(v);
  } catch {
    return "道具の一覧を読めません";
  }
  if (!Array.isArray(list) || list.some((x) => typeof x !== "string" || !isToolCapability(x)))
    return "道具の一覧を読めません";
  return list.length > 300 ? "選べる道具は300個までです" : undefined;
}

/** auto モードの拒否ルール（Q123）：1行に1つ、50行・4000文字まで */
const policyText = (v: string) =>
  v.length > 4000
    ? "auto モードの拒否ルールは4000文字までにしてください"
    : v.split("\n").filter((l) => l.trim()).length > 50
      ? "auto モードの拒否ルールは50行までにしてください"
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
  "run.concurrency": { default: "1", check: int(1, 8), label: "同時に動かす作業の数" },
  "run.perProject": { default: "3", check: int(1, 8), label: "1つのプロジェクトで同時に動かす作業の数" },
  "run.retries": { default: "2", check: int(0, 5), label: "一時的な失敗をやり直す回数" },
  "run.corrections": { default: "2", check: int(0, 5), label: "必須項目の不足を差し戻す回数" },
  "ai.manager.model": { default: "", check: oneOf(MODELS), label: "管理役の初期モデル" },
  "ai.manager.effort": { default: "", check: oneOf(EFFORTS), label: "管理役の初期の effort レベル" },
  "ai.member.model": { default: "", check: oneOf(MODELS), label: "実務役の初期モデル" },
  "ai.member.effort": { default: "", check: oneOf(EFFORTS), label: "実務役の初期の effort レベル" },
  "power.preventSleep": { default: "1", check: flag, label: "作業中はスリープを防ぐ" },
  "app.resident": { default: "1", check: flag, label: "メニューバーに常駐する" },
  "app.updateCheck": { default: "1", check: flag, label: "新しい版の確認" },
  "run.taskMinutes": { default: "30", check: int(5, 240), label: "1回の作業の時間の上限（分）" },
  // 既定の「小」は CEO の決定（docs/proposals/ultracode.md 6-4）
  "run.workflowSize": { default: "small", check: oneOf([...WORKFLOW_SIZES]), label: "UltraCode の規模" },
  "run.totalMinutes": { default: "180", check: int(30, 1440), label: "1回のプロジェクトの総実行時間の上限（分）" },
  // 既定のオンは CEO の決定（docs/proposals/large-project-ui.md 3）
  "run.approvalHint": { default: "1", check: flag, label: "部長が勧めるステップにはじめから承認の印を付ける" },
  "run.onPause": { default: "finish", check: oneOf(["finish", "now"]), label: "中断したときの実行中の作業" },
  "run.resumeOnStart": { default: "auto", check: oneOf(["auto", "hold"]), label: "起動したときの再開" },
  "run.showCost": { default: "0", check: flag, label: "参考の料金を表示する" },
  "office.names": { default: "always", check: oneOf(["always", "hover"]), label: "オフィスの名前の札" },
  "office.bubbles": { default: "1", check: flag, label: "社員の状態の吹き出し" },
  "office.motion": { default: "1", check: flag, label: "社員を動かす" },
  "office.plate": { default: "status", check: oneOf(["status", "name"]), label: "部署の札" },
  "office.start": { default: "all", check: area, label: "最初に開くエリア" },
  "office.listFilter": {
    default: "active",
    check: oneOf(["active", "draft", "completed", "cancelled", "all"]),
    label: "プロジェクト一覧の既定の絞り込み",
  },
  "access.folders": { default: "[]", check: folderList, label: "専用フォルダに選べる場所" },
  "access.capabilities": { default: "web,command,browser", check: capabilitySet, label: "実行できる操作" },
  "access.external": { default: "all", check: oneOf(["all", "read", "none"]), label: "外部への送信" },
  "access.permissionMode": { default: "auto", check: oneOf(["ask", "auto"]), label: "権限モード" },
  "access.policy": { default: "", check: policyText, label: "auto モードの拒否ルール" },
  "access.fence": { default: "wide", check: oneOf(["standard", "wide"]), label: "サンドボックス" },
  "access.claudeTools": { default: "[]", check: toolList, label: "社員に許可するスキル・プラグイン・MCP" },
  "data.historyDays": {
    default: "0",
    check: oneOf(["0", "30", "90", "180", "365"]),
    label: "業務履歴の保存期間（日。0は無期限）",
  },
  "mobile.enabled": { default: "1", check: flag, label: "スマホ・タブレットからの操作" },
  "data.maskPatterns": { default: "1", check: flag, label: "APIキーなどの決まった形も伏せる" },
  "notify.method": { default: "push", check: oneOf(["push", "app"]), label: "承認・決裁の通知方法" },
  "notify.quietStart": { default: "", check: clock, label: "通知を控える時間帯（開始）" },
  "notify.quietEnd": { default: "", check: clock, label: "通知を控える時間帯（終了）" },
  "notify.timeZone": { default: "", check: timeZone, label: "通知を控える時間帯のタイムゾーン" },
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

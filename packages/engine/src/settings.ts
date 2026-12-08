// 設定（設定 › AI接続・実行管理）。値は settings 表に文字列で保存し、保存のたびに版を1つ上げて変更を記録する。
// 実行記録には、その実行に使った設定の版を残す（要件「接続先・モデルの変更と記録」）。

import type { DatabaseSync } from "node:sqlite";
import type { SettingsChange, SettingsResponse, SettingsValues } from "@aidc/shared";
import { addHistory, type Ctx, ceoId } from "./ops.ts";
import { all, now, OperationError, one, run } from "./util.ts";

type Key = keyof SettingsValues;

const MODELS = ["", "opus", "sonnet", "haiku"];
const EFFORTS = ["", "low", "medium", "high", "xhigh", "max"];

const int = (min: number, max: number) => (v: string) =>
  /^\d+$/.test(v) && Number(v) >= min && Number(v) <= max ? undefined : `${min}〜${max}の整数で指定してください`;
const oneOf = (list: string[]) => (v: string) =>
  list.includes(v) ? undefined : `${list.filter(Boolean).join("・")}から選んでください`;

/** 項目ごとの既定値・確かめ方・画面と履歴に出す名前 */
export const SETTINGS: Record<Key, { default: string; check(v: string): string | undefined; label: string }> = {
  "run.concurrency": { default: "1", check: int(1, 4), label: "同時に動かす作業の数" },
  "run.retries": { default: "2", check: int(0, 5), label: "一時的な失敗をやり直す回数" },
  "run.corrections": { default: "2", check: int(0, 5), label: "必須項目の不足を差し戻す回数" },
  "ai.manager.model": { default: "", check: oneOf(MODELS), label: "管理役の初期モデル" },
  "ai.manager.effort": { default: "", check: oneOf(EFFORTS), label: "管理役の初期の推論強度" },
  "ai.member.model": { default: "", check: oneOf(MODELS), label: "実務役の初期モデル" },
  "ai.member.effort": { default: "", check: oneOf(EFFORTS), label: "実務役の初期の推論強度" },
  "power.preventSleep": { default: "1", check: oneOf(["0", "1"]), label: "作業中はスリープを防ぐ" },
  "app.resident": { default: "1", check: oneOf(["0", "1"]), label: "メニューバーに常駐する" },
  "office.names": { default: "always", check: oneOf(["always", "hover"]), label: "オフィスの名前の札" },
  "data.historyDays": {
    default: "0",
    check: oneOf(["0", "30", "90", "180", "365"]),
    label: "業務履歴の保存期間（日。0は無期限）",
  },
  "data.maskPatterns": { default: "1", check: oneOf(["0", "1"]), label: "APIキーなどの決まった形も伏せる" },
};

const KEYS = Object.keys(SETTINGS) as Key[];

export function settingValue(db: DatabaseSync, key: Key): string {
  return one<{ value: string }>(db, "SELECT value FROM settings WHERE key = ?", key)?.value ?? SETTINGS[key].default;
}

export function settingsVersion(db: DatabaseSync): number {
  return one<{ v: number | null }>(db, "SELECT max(version) AS v FROM settings_history")?.v ?? 0;
}

export function settingsOf(db: DatabaseSync): SettingsResponse {
  const values = Object.fromEntries(KEYS.map((k) => [k, settingValue(db, k)])) as unknown as SettingsValues;
  const history = all<{
    version: number;
    key: Key;
    value: string;
    previous: string | null;
    changed_at: string;
    actor: string | null;
    device: string | null;
  }>(
    db,
    `SELECT h.version, h.key, h.value, h.previous, h.changed_at, e.name AS actor, h.device
       FROM settings_history h LEFT JOIN employees e ON e.id = h.actor_id
      ORDER BY h.version DESC, h.key LIMIT 50`,
  ).map(
    (h): SettingsChange => ({
      version: h.version,
      key: h.key,
      value: h.value,
      previous: h.previous,
      changedAt: h.changed_at,
      actorName: h.actor,
      device: h.device,
    }),
  );
  return { version: settingsVersion(db), values, history };
}

/**
 * 設定を保存する。PCとスマホから同時に変えられるため、版が古ければ断る。
 * 実際に変わった項目だけを記録し、何も変わらなければ版を上げない
 */
export function updateSettings(
  ctx: Ctx,
  input: { values?: Record<string, unknown>; version?: unknown },
  who: { actorId?: string | null; device?: string | null } = {},
): SettingsResponse {
  const db = ctx.db;
  const actorId = who.actorId === undefined ? ceoId(ctx) : who.actorId;
  const values = input.values ?? {};
  const changes: { key: Key; value: string; previous: string }[] = [];
  for (const [k, raw] of Object.entries(values)) {
    if (!(k in SETTINGS)) throw new OperationError(`設定の項目「${k}」はありません`, 400);
    const key = k as Key;
    const value = typeof raw === "string" ? raw.trim() : typeof raw === "number" ? String(raw) : undefined;
    if (value === undefined) throw new OperationError(`${SETTINGS[key].label}の値がありません`, 400);
    const bad = SETTINGS[key].check(value);
    if (bad) throw new OperationError(`${SETTINGS[key].label}：${bad}`, 400);
    const previous = settingValue(db, key);
    if (previous !== value) changes.push({ key, value, previous });
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    const current = settingsVersion(db);
    if (input.version !== current) {
      throw new OperationError("設定がほかの画面で変更されています。最新の状態を読み直してください", 409, true);
    }
    if (changes.length > 0) {
      const version = current + 1;
      const at = now();
      for (const c of changes) {
        run(
          db,
          `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
          c.key,
          c.value,
          at,
        );
        run(
          db,
          "INSERT INTO settings_history (version, key, value, previous, changed_at, actor_id, device) VALUES (?, ?, ?, ?, ?, ?, ?)",
          version,
          c.key,
          c.value,
          c.previous,
          at,
          actorId,
          who.device ?? ctx.device ?? null,
        );
      }
      addHistory(ctx, {
        kind: "settings_changed",
        summary: `設定を変更（版${version}）：${changes.map((c) => `${SETTINGS[c.key].label} ${show(c.previous)} → ${show(c.value)}`).join("、")}`,
        actorId,
        device: who.device ?? ctx.device ?? null,
        data: { version, changes },
      });
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  if (changes.length > 0) {
    ctx.bus.emit({ topic: "settings" });
    ctx.kick();
  }
  return settingsOf(db);
}

const show = (v: string) => (v === "" ? "（指定なし）" : v);

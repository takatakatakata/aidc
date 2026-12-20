// 設定（設定 › AI接続・実行管理ほか）。値は settings 表に文字列で保存し、保存のたびに版を1つ上げて変更を記録する。
// 実行記録には、その実行に使った設定の版を残す（要件「接続先・モデルの変更と記録」）。

import type { DatabaseSync } from "node:sqlite";
import type { SettingsChange, SettingsResponse, SettingsValues } from "@aidc/shared";
import { addHistory, type Ctx, ceoId } from "./ops.ts";
import { KEYS, SETTINGS, settingsVersion, settingValue } from "./setting-values.ts";
import { all, now, OperationError, run } from "./util.ts";

export { SETTINGS, settingsVersion, settingValue } from "./setting-values.ts";

/** 外部への送信の広さ（すべて止める < 読むだけにする < 権限のとおり） */
const externalLevel = (v: string) => (v === "none" ? 0 : v === "read" ? 1 : 2);

type Key = keyof SettingsValues;

/** PCでだけ変える設定（項目の名前の始まりと、断るときの呼び名） */
const PC_ONLY: [string, string][] = [
  ["ai.", "AI接続"],
  ["access.", "アクセス権限"],
  ["data.", "データ管理"],
  ["mobile.", "スマホ・タブレットからの操作"],
];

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

type Change = { key: Key; value: string; previous: string };

/** 変わった項目を書き、変更の記録と業務履歴に残す（呼ぶ側の取引の中で動かす） */
function writeChanges(ctx: Ctx, changes: Change[], who: { actorId: string | null; device: string | null }) {
  const db = ctx.db;
  const version = settingsVersion(db) + 1;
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
      who.actorId,
      who.device,
    );
  }
  addHistory(ctx, {
    kind: "settings_changed",
    summary: `設定を変更（版${version}）：${changes.map((c) => `${SETTINGS[c.key].label} ${show(c.previous)} → ${show(c.value)}`).join("、")}`,
    actorId: who.actorId,
    device: who.device,
    data: { version, changes },
  });
}

/**
 * 依頼の承認にともなって設定を変える（置き場の追加。Q118）。承認の取引の中で呼ぶ。
 * 値の確かめは同じものを使い、PC からの操作かは呼ぶ側で確かめる
 */
export function applySetting(ctx: Ctx, key: Key, value: string) {
  const bad = SETTINGS[key].check(value);
  if (bad) throw new OperationError(`${SETTINGS[key].label}：${bad}`, 400);
  const previous = settingValue(ctx.db, key);
  if (previous === value) return;
  writeChanges(ctx, [{ key, value, previous }], { actorId: ceoId(ctx), device: ctx.device ?? null });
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
  const changes: Change[] = [];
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
  // AI接続・アクセス権限・データ管理・スマホからの操作は、乗っ取られたときの被害が大きいためPCでだけ変える（要件「スマホからの操作」）
  // ただし外部への送信を止める・下げる操作は、外出先で異変に気づいたときにすぐ止められるよう、スマホからも行える（Q114）
  const device = who.device ?? ctx.device;
  if (device && device !== "PC") {
    const what = changes
      .filter((c) => !(c.key === "access.external" && externalLevel(c.value) < externalLevel(c.previous)))
      // 権限モードを「Manual（毎回CEOに聞く）」に狭めるのもスマホから行える（Q123）
      .filter((c) => !(c.key === "access.permissionMode" && c.value === "ask"))
      // サンドボックスを「サンドボックス「作業フォルダだけ」」に狭めるのもスマホから行える（Q124）
      .filter((c) => !(c.key === "access.fence" && c.value === "standard"))
      .map((c) => PC_ONLY.find(([p]) => c.key.startsWith(p))?.[1])
      .find(Boolean);
    if (what) throw new OperationError(`${what}の変更はPCで行います`, 403);
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    const current = settingsVersion(db);
    if (input.version !== current) {
      throw new OperationError("設定がほかの画面で変更されています。最新の状態を読み直してください", 409, true);
    }
    if (changes.length > 0) writeChanges(ctx, changes, { actorId, device: who.device ?? ctx.device ?? null });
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

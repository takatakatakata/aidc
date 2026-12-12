import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { DEVICE_KIND_LABEL, type Device, type DeviceKind, type DevicePairing, type DeviceStatus } from "@aidc/shared";
import { addHistory, type Ctx } from "./ops.ts";
import { pcOnly } from "./personnel.ts";
import { all, newId, now, OperationError, one, run, tx } from "./util.ts";

// スマホ・タブレットからの操作の端末（要件「スマホ・タブレットからの操作」）。
// PCに使い捨てのQRコードを出す → 端末が読み取って名前を送る → PCで名前を確かめて許可すると、その端末だけの合言葉で操作できる。
// 合言葉とQRコードの値は、ハッシュだけを保存する。

/** QRコードを表示してから、読み取り・PCの許可までに使える時間 */
export const PAIRING_MS = 5 * 60_000;
/** 最後に接続した時刻を書き直す間隔（要求ごとに書かない） */
const TOUCH_MS = 60_000;
/** QRコードの読み取りの失敗がこれを超えたら、表示中のQRコードをすべて使えなくする（総当たりの対策） */
const MAX_FAILURES = 20;
const FAILURE_WINDOW_MS = 10 * 60_000;
const STALE = "端末の状態がほかの画面で変わっています。最新の状態を読み直してください";
const BAD_CODE = "このQRコードは使えません。PCの「設定 › スマホ・タブレットからの操作」で表示し直してください";

interface Row {
  id: string;
  name: string;
  kind: DeviceKind;
  status: DeviceStatus;
  pair_expires_at: string | null;
  credential_id: string | null;
  push_endpoint: string | null;
  version: number;
  created_at: string;
  approved_at: string | null;
  last_seen_at: string | null;
  revoked_at: string | null;
}

const hash = (v: string) => createHash("sha256").update(v).digest("hex");
const secret = () => randomBytes(32).toString("base64url");
const expired = (r: { pair_expires_at: string | null }) =>
  !r.pair_expires_at || Date.parse(r.pair_expires_at) < Date.now();

const toDevice = (r: Row): Device => ({
  id: r.id,
  name: r.name,
  kind: r.kind,
  status: r.status,
  hasPasskey: Boolean(r.credential_id),
  hasPush: Boolean(r.push_endpoint),
  version: r.version,
  createdAt: r.created_at,
  approvedAt: r.approved_at,
  lastSeenAt: r.last_seen_at,
  revokedAt: r.revoked_at,
});

const row = (db: DatabaseSync, id: string) => one<Row>(db, "SELECT * FROM devices WHERE id = ?", id);

/** 期限の切れたQRコードと、許可されなかった端末を消す */
function sweep(db: DatabaseSync) {
  run(
    db,
    "DELETE FROM devices WHERE status IN ('waiting', 'pending') AND (pair_expires_at IS NULL OR pair_expires_at < ?)",
    now(),
  );
}

/** 設定 › スマホからの操作 の端末の一覧（許可待ち・登録済み・解除したもの。QRコードを表示中のものは出さない） */
export function listDevices(db: DatabaseSync): Device[] {
  return all<Row>(
    db,
    `SELECT * FROM devices WHERE status != 'waiting' AND NOT (status = 'pending' AND pair_expires_at < ?)
     ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'active' THEN 1 ELSE 2 END, created_at DESC`,
    now(),
  ).map(toDevice);
}

export function deviceOf(db: DatabaseSync, id: string): Device | undefined {
  const r = row(db, id);
  return r ? toDevice(r) : undefined;
}

/** 登録用のQRコードを出す（PCでだけ） */
export function startPairing(ctx: Ctx): Omit<DevicePairing, "url"> {
  pcOnly(ctx, "端末の登録");
  const code = secret();
  const id = newId("dev");
  const expiresAt = new Date(Date.now() + PAIRING_MS).toISOString();
  tx(ctx.db, () => {
    sweep(ctx.db);
    run(
      ctx.db,
      "INSERT INTO devices (id, status, pair_code_hash, pair_expires_at) VALUES (?, 'waiting', ?, ?)",
      id,
      hash(code),
      expiresAt,
    );
  });
  ctx.bus.emit({ topic: "devices" });
  return { device: toDevice(row(ctx.db, id) as Row), code, expiresAt };
}

const failures: number[] = [];

/**
 * スマホがQRコードを読み取り、端末の名前を送る。PCの許可を待つ間と許可した後に使う合言葉を返す。
 * QRコードは1回しか使えない
 */
export function claimPairing(ctx: Ctx, input: { code?: unknown; name?: unknown; kind?: unknown; userAgent?: string }) {
  const code = typeof input.code === "string" ? input.code : "";
  const kind: DeviceKind = input.kind === "tablet" ? "tablet" : "phone";
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name) throw new OperationError("端末の名前を入力してください");
  if (name.length > 40) throw new OperationError("端末の名前は40文字までにしてください");
  const r = code
    ? one<Row>(ctx.db, "SELECT * FROM devices WHERE pair_code_hash = ? AND status = 'waiting'", hash(code))
    : undefined;
  if (!r || expired(r)) {
    const t = Date.now();
    failures.push(t);
    while (failures.length && (failures[0] ?? 0) < t - FAILURE_WINDOW_MS) failures.shift();
    if (failures.length > MAX_FAILURES) {
      run(ctx.db, "DELETE FROM devices WHERE status = 'waiting'");
      failures.length = 0;
      ctx.bus.emit({ topic: "devices" });
    }
    throw new OperationError(BAD_CODE, 404);
  }
  const token = secret();
  run(
    ctx.db,
    `UPDATE devices SET status = 'pending', name = ?, kind = ?, user_agent = ?, token_hash = ?, pair_code_hash = NULL,
       pair_expires_at = ?, version = version + 1 WHERE id = ?`,
    name,
    kind,
    (input.userAgent ?? "").slice(0, 300),
    hash(token),
    new Date(Date.now() + PAIRING_MS).toISOString(),
    r.id,
  );
  ctx.bus.emit({ topic: "devices" });
  return { device: toDevice(row(ctx.db, r.id) as Row), token };
}

/** 許可を待つスマホが、いまの状態を確かめる（許可されたら active、期限切れ・断られたら undefined） */
export function pairingStatus(db: DatabaseSync, token: string): Device | undefined {
  if (!token) return undefined;
  const r = one<Row>(db, "SELECT * FROM devices WHERE token_hash = ?", hash(token));
  if (!r || r.status === "revoked" || (r.status === "pending" && expired(r))) return undefined;
  return toDevice(r);
}

function current(ctx: Ctx, id: string, version: unknown): Row {
  const r = row(ctx.db, id);
  if (!r) throw new OperationError("端末が見つかりません", 404);
  if (typeof version !== "number" || version !== r.version) throw new OperationError(STALE, 409, true);
  return r;
}

/** PCで端末の名前を確かめて登録を許可する */
export function approveDevice(ctx: Ctx, id: string, version: unknown): Device {
  pcOnly(ctx, "端末の登録");
  tx(ctx.db, () => {
    const r = current(ctx, id, version);
    if (r.status !== "pending" || expired(r))
      throw new OperationError("この登録は期限が切れました。QRコードを表示し直してください", 409);
    run(
      ctx.db,
      `UPDATE devices SET status = 'active', approved_at = ?, pair_expires_at = NULL, version = version + 1 WHERE id = ?`,
      now(),
      id,
    );
    addHistory(ctx, {
      kind: "settings_device_added",
      summary: `${DEVICE_KIND_LABEL[r.kind]}「${r.name}」を登録しました`,
      device: ctx.device,
      data: { deviceId: id },
    });
  });
  ctx.bus.emit({ topic: "devices" });
  return toDevice(row(ctx.db, id) as Row);
}

/** QRコードの表示をやめる・許可しない（登録の途中の端末を消す） */
export function cancelPairing(ctx: Ctx, id: string) {
  pcOnly(ctx, "端末の登録");
  run(ctx.db, "DELETE FROM devices WHERE id = ? AND status IN ('waiting', 'pending')", id);
  ctx.bus.emit({ topic: "devices" });
}

/** 出しているQRコードと、許可を待つ申し込みをすべて取りやめる（スマホからの受け付けをやめたとき） */
export function cancelAllPairings(ctx: Ctx) {
  pcOnly(ctx, "端末の登録");
  run(ctx.db, "DELETE FROM devices WHERE status IN ('waiting', 'pending')");
  ctx.bus.emit({ topic: "devices" });
}

/** 登録を解除する。合言葉と本人確認の鍵を消し、以後その端末からは操作できない */
export function revokeDevice(ctx: Ctx, id: string, version: unknown): Device {
  pcOnly(ctx, "端末の登録の解除");
  tx(ctx.db, () => {
    const r = current(ctx, id, version);
    if (r.status !== "active") throw new OperationError("登録済みの端末ではありません", 409);
    run(
      ctx.db,
      `UPDATE devices SET status = 'revoked', revoked_at = ?, token_hash = NULL, credential_id = NULL, public_key = NULL,
         push_endpoint = NULL, push_p256dh = NULL, push_auth = NULL, version = version + 1 WHERE id = ?`,
      now(),
      id,
    );
    addHistory(ctx, {
      kind: "settings_device_revoked",
      summary: `${DEVICE_KIND_LABEL[r.kind]}「${r.name}」の登録を解除しました`,
      device: ctx.device,
      data: { deviceId: id },
    });
  });
  ctx.bus.emit({ topic: "devices" });
  return toDevice(row(ctx.db, id) as Row);
}

/** 操作の入口：合言葉から登録済みの端末を探す。最後に接続した時刻を残す */
export function authenticateDevice(
  db: DatabaseSync,
  token: string,
): { id: string; name: string; kind: DeviceKind } | undefined {
  if (!token) return undefined;
  const r = one<Row>(db, "SELECT * FROM devices WHERE token_hash = ? AND status = 'active'", hash(token));
  if (!r) return undefined;
  if (!r.last_seen_at || Date.now() - Date.parse(r.last_seen_at) > TOUCH_MS)
    run(db, "UPDATE devices SET last_seen_at = ? WHERE id = ?", now(), r.id);
  return { id: r.id, name: r.name, kind: r.kind };
}

/** その端末がいまも登録済みか（変更の通知を流し続けてよいか） */
export const deviceActive = (db: DatabaseSync, id: string) =>
  one<{ n: number }>(db, "SELECT count(*) AS n FROM devices WHERE id = ? AND status = 'active'", id)?.n === 1;

/** 本人確認の鍵（パスキー）。登録していなければ undefined */
export function passkeyOf(db: DatabaseSync, id: string): { credentialId: string; publicKey: string } | undefined {
  const r = one<{ credential_id: string | null; public_key: string | null }>(
    db,
    "SELECT credential_id, public_key FROM devices WHERE id = ? AND status = 'active'",
    id,
  );
  return r?.credential_id && r.public_key ? { credentialId: r.credential_id, publicKey: r.public_key } : undefined;
}

/**
 * 本人確認の鍵を登録する（その端末から、まだ鍵がないときだけ）。作り直すにはPCで登録を解除して登録し直す。
 * 鍵の値の確かめは実行サービス（webauthn.ts）で済ませてから呼ぶ。
 */
export function setPasskey(ctx: Ctx, id: string, key: { credentialId: string; publicKey: string }): Device {
  if (!ctx.device || ctx.device === "PC") throw new OperationError("パスキーは、スマホ・タブレットから登録します", 403);
  tx(ctx.db, () => {
    const r = row(ctx.db, id);
    if (r?.status !== "active") throw new OperationError("登録済みの端末ではありません", 409);
    if (r.credential_id)
      throw new OperationError(
        "この端末には本人確認の鍵がすでにあります。作り直すには、PCで登録を解除して登録し直してください",
        409,
      );
    run(
      ctx.db,
      "UPDATE devices SET credential_id = ?, public_key = ?, version = version + 1 WHERE id = ?",
      key.credentialId,
      key.publicKey,
      id,
    );
    addHistory(ctx, {
      kind: "settings_device_passkey",
      summary: `${DEVICE_KIND_LABEL[r.kind]}「${r.name}」でパスキー（本人確認の鍵）を登録しました`,
      device: ctx.device,
      data: { deviceId: id },
    });
  });
  ctx.bus.emit({ topic: "devices" });
  return toDevice(row(ctx.db, id) as Row);
}

export interface PushTarget {
  deviceId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** 通知の受け先を登録する・外す（その端末から）。受け先はブラウザが作る送り先の URL と暗号化の鍵 */
export function setPush(
  ctx: Ctx,
  id: string,
  sub: { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null,
) {
  if (!ctx.device || ctx.device === "PC")
    throw new OperationError("通知の受け先は、スマホ・タブレットから登録します", 403);
  if (sub) {
    const { endpoint, keys } = sub;
    if (typeof endpoint !== "string" || !/^https:\/\/[^/]+\//.test(endpoint) || endpoint.length > 1000)
      throw new OperationError("通知の受け先が読めません");
    if (
      typeof keys?.p256dh !== "string" ||
      typeof keys.auth !== "string" ||
      keys.p256dh.length > 200 ||
      keys.auth.length > 100
    )
      throw new OperationError("通知の受け先の鍵が読めません");
    run(
      ctx.db,
      "UPDATE devices SET push_endpoint = ?, push_p256dh = ?, push_auth = ? WHERE id = ? AND status = 'active'",
      endpoint,
      keys.p256dh,
      keys.auth,
      id,
    );
  } else {
    dropPush(ctx.db, id);
  }
  ctx.bus.emit({ topic: "devices" });
  return toDevice(row(ctx.db, id) as Row);
}

/** 受け先が無効になった（送り先が 404・410 を返した）ときに外す */
export function dropPush(db: DatabaseSync, id: string) {
  run(db, "UPDATE devices SET push_endpoint = NULL, push_p256dh = NULL, push_auth = NULL WHERE id = ?", id);
}

/** 通知を送る先：登録済みで受け先のある端末 */
export function pushTargets(db: DatabaseSync): PushTarget[] {
  return all<{ id: string; push_endpoint: string; push_p256dh: string; push_auth: string }>(
    db,
    "SELECT id, push_endpoint, push_p256dh, push_auth FROM devices WHERE status = 'active' AND push_endpoint IS NOT NULL",
  ).map((r) => ({ deviceId: r.id, endpoint: r.push_endpoint, p256dh: r.push_p256dh, auth: r.push_auth }));
}

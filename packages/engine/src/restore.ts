// 復元のあとの片付け（要件定義書 Q021・Q034）。
// バックアップより後の Claude Code の会話を続けないよう、部長・相談役・メンバーの会話を新しく始め直す。
// 部長と相談役には、AIDC の記録から引き継ぎを渡す（engine の runManager・runAdvisor）。

import { existsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type { RestoreReport } from "@aidc/shared";
import { advisorOf } from "./advisor.ts";
import { addHistory, type Ctx } from "./ops.ts";
import { company } from "./queries.ts";
import { newId, now, one, run } from "./util.ts";

/** 復元した時刻を残す設定の鍵。これより前のメンバーの会話は続けない */
export const RESTORED_AT_KEY = "data.restoredAt";

export function restoredAt(db: DatabaseSync): string | null {
  return one<{ value: string }>(db, "SELECT value FROM settings WHERE key = ?", RESTORED_AT_KEY)?.value ?? null;
}

export interface AfterRestoreInput {
  report: Omit<RestoreReport, "threadId" | "folders"> & {
    folders: { projectId: string; title: string; path: string }[];
  };
  /** 復元を頼んだ相談役のスレッドと、その依頼の文（復元した保存データにスレッドがなければ、新しいスレッドに残す） */
  threadId?: string;
  request?: string;
  /**
   * 復元の直前の端末の登録（devices の行）。復元しても、解除した端末が戻らず、登録した端末が消えないよう引き継ぐ。
   * 渡されなければ（ターミナルからの復元）、登録済みの端末をすべて解除し、PCで登録し直してもらう
   */
  devices?: Record<string, unknown>[];
}

/** 端末の登録は、バックアップの時点ではなく復元の直前の状態にそろえる（解除した端末を戻さない） */
function keepDevices(db: DatabaseSync, devices: Record<string, unknown>[] | undefined, at: string) {
  if (!devices) {
    run(
      db,
      `UPDATE devices SET status = 'revoked', revoked_at = ?, token_hash = NULL, credential_id = NULL, public_key = NULL,
         push_endpoint = NULL, push_p256dh = NULL, push_auth = NULL, version = version + 1 WHERE status = 'active'`,
      at,
    );
    run(db, "DELETE FROM devices WHERE status IN ('waiting', 'pending')");
    return;
  }
  run(db, "DELETE FROM devices");
  for (const d of devices) {
    const cols = Object.keys(d);
    db.prepare(`INSERT INTO devices (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(
      ...(cols.map((c) => d[c]) as never[]),
    );
  }
}

/**
 * 復元した保存データを開いた直後、実行管理を動かす前に呼ぶ。会話を始め直し、業務履歴と相談役の部屋に結果を残す
 */
export function afterRestore(ctx: Ctx, input: AfterRestoreInput): RestoreReport {
  const db = ctx.db;
  const at = now();
  const folders = input.report.folders.map((f) => ({ ...f, exists: existsSync(f.path) }));
  const report: RestoreReport = { ...input.report, folders };
  db.exec("BEGIN IMMEDIATE");
  try {
    keepDevices(db, input.devices, at);
    run(db, "UPDATE project_runs SET manager_session = NULL");
    run(db, "UPDATE advisor_threads SET session_id = NULL");
    run(
      db,
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      RESTORED_AT_KEY,
      at,
      at,
    );
    const ceo = company(db).ceoId;
    addHistory(ctx, {
      kind: "data_restored",
      summary: `バックアップ（${label(report.backup.createdAt)}・${REASON_LABEL[report.backup.reason]}）から復元しました。保存データの版 ${report.backup.schemaVersion}${report.schemaVersion !== report.backup.schemaVersion ? ` → ${report.schemaVersion}` : ""}`,
      actorId: ceo,
      device: ctx.device ?? null,
      data: report,
    });
    // 相談役の部屋に結果を返す。頼んだスレッドが復元したデータになければ、新しいスレッドに依頼の文と結果を残す
    const adv = advisorOf(db);
    let threadId =
      input.threadId && one<{ id: string }>(db, "SELECT id FROM advisor_threads WHERE id = ?", input.threadId)?.id;
    if (!threadId) {
      threadId = newId("th");
      run(db, "INSERT INTO advisor_threads (id, created_at, updated_at) VALUES (?, ?, ?)", threadId, at, at);
      if (input.request) {
        run(
          db,
          "INSERT INTO advisor_messages (id, thread_id, sender_id, kind, body, created_at, handled_at) VALUES (?, ?, ?, 'text', ?, ?, ?)",
          newId("am"),
          threadId,
          ceo,
          input.request,
          at,
          at,
        );
      }
    }
    run(
      db,
      "INSERT INTO advisor_messages (id, thread_id, sender_id, kind, body, created_at, handled_at) VALUES (?, ?, ?, 'system', ?, ?, ?)",
      newId("am"),
      threadId,
      adv?.id ?? ceo,
      restoreMessage(report),
      at,
      at,
    );
    run(db, "UPDATE advisor_threads SET updated_at = ? WHERE id = ?", at, threadId);
    db.exec("COMMIT");
    return { ...report, threadId };
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

export const REASON_LABEL = {
  update: "更新の前",
  daily: "毎日の自動",
  manual: "手動",
  restore: "復元の直前",
} as const;

const label = (iso: string) =>
  new Date(iso).toLocaleString("ja-JP", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });

/** 復元の結果を、相談役の部屋に出す文にする（復元した版・結果・つなぎ直しが要るもの） */
export function restoreMessage(r: RestoreReport): string {
  const lines = [
    `バックアップ（${label(r.backup.createdAt)}・${REASON_LABEL[r.backup.reason]}）から復元しました。`,
    `- 保存データの版：${r.backup.schemaVersion}${r.schemaVersion !== r.backup.schemaVersion ? ` → ${r.schemaVersion}（このアプリの版に移行）` : ""}`,
    `- 戻した内容：プロジェクト${r.backup.counts.projects}件、資料${r.backup.counts.documents}件、ファイル${r.backup.counts.files}個、設定の版${r.backup.settingsVersion}`,
    `- 復元の直前の状態は、バックアップ（${label(r.before.createdAt)}・復元の直前）に残しました。`,
  ];
  const reconnect: string[] = [];
  for (const f of r.folders) {
    reconnect.push(
      f.exists
        ? `- 専用フォルダ「${f.path}」（${f.title}）：見つかります。中身はバックアップに含まれないため、今の状態のままです。`
        : `- 専用フォルダ「${f.path}」（${f.title}）：見つかりません。フォルダを元の場所に戻すか、プロジェクトの専用フォルダを選び直してください。`,
    );
  }
  if (r.login && !r.login.ok) reconnect.push(`- Claude Code のログイン：${r.login.detail}`);
  lines.push("", "つなぎ直しが要るもの：", ...(reconnect.length ? reconnect : ["- ありません"]));
  lines.push(
    "",
    "部長・相談役・メンバーの会話は新しく始め直します（バックアップより後の会話を続けないため）。部長と相談役には記録から引き継ぎを渡します。",
  );
  return lines.join("\n");
}

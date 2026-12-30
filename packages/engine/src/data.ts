// 設定 › データ：業務履歴の出力（範囲を指定）と削除、診断ログ（要件定義書 Q019「設定 › データ」）。
// 記録は保存する時点で機密値を伏せているため、出力にも元の値は出ない。

import { arch, platform, release } from "node:os";
import type { DatabaseSync } from "node:sqlite";
import type { HistoryCategory } from "@aidc/shared";
import { HISTORY_CATEGORY_LABELS, historyCategory } from "./history.ts";
import { historyTexts } from "./history-text.ts";
import { renderer } from "./names.ts";
import { addHistory, type Ctx, ceoId } from "./ops.ts";
import { SETTINGS, settingsVersion, settingValue } from "./settings.ts";
import { all, OperationError, one } from "./util.ts";

export interface ExportRange {
  /** この日（YYYY-MM-DD、PCの時刻）から */
  from?: string;
  /** この日（YYYY-MM-DD）まで */
  to?: string;
  category?: string;
  departmentId?: string;
  format?: string;
}

export interface ExportFile {
  fileName: string;
  text: string;
  count: number;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** その日の始まり（PCの時刻）を ISO にする */
const dayStart = (d: string) => new Date(`${d}T00:00:00`).toISOString();
const nextDay = (d: string) => new Date(new Date(`${d}T00:00:00`).getTime() + 24 * 60 * 60_000).toISOString();

const localTime = (iso: string) => {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

const csvCell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);

/** 業務履歴を、期間・種類・部署を選んで CSV か JSON に書き出す */
export function exportHistory(db: DatabaseSync, r: ExportRange): ExportFile {
  const where: string[] = [];
  const args: string[] = [];
  if (r.from) {
    if (!DAY.test(r.from)) throw new OperationError("開始日は YYYY-MM-DD で指定してください");
    where.push("h.at >= ?");
    args.push(dayStart(r.from));
  }
  if (r.to) {
    if (!DAY.test(r.to)) throw new OperationError("終了日は YYYY-MM-DD で指定してください");
    where.push("h.at < ?");
    args.push(nextDay(r.to));
  }
  if (r.from && r.to && r.from > r.to) throw new OperationError("開始日は終了日より前にしてください");
  if (r.departmentId) {
    where.push("h.department_id = ?");
    args.push(r.departmentId);
  }
  const category = r.category && r.category in HISTORY_CATEGORY_LABELS ? (r.category as HistoryCategory) : undefined;
  const format = r.format === "json" ? "json" : "csv";
  const rows = all<{
    at: string;
    kind: string;
    summary: string;
    actor: string | null;
    dept: string | null;
    title: string | null;
    device: string | null;
    data: string;
    run_id: string | null;
    task_id: string | null;
  }>(
    db,
    `SELECT h.at, h.kind, h.summary, e.name AS actor, d.name AS dept, p.title, h.device, h.data, h.run_id, h.task_id
       FROM history h
       LEFT JOIN employees e ON e.id = h.actor_id
       LEFT JOIN departments d ON d.id = h.department_id
       LEFT JOIN projects p ON p.id = h.project_id
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY h.id`,
    ...args,
  ).filter((x) => !category || historyCategory(x.kind) === category);
  const text = historyTexts(db);
  const items = rows.map((x) => ({
    at: x.at,
    category: HISTORY_CATEGORY_LABELS[historyCategory(x.kind)],
    department: x.dept ?? "",
    project: x.title ?? "",
    actor: x.actor ?? "",
    device: x.device ?? "",
    summary: text(x),
  }));
  const range = `${r.from ?? "最初"}_${r.to ?? "今日"}`.replaceAll("-", "");
  if (format === "json") {
    return {
      fileName: `AIDC業務履歴_${range}.json`,
      text: `${JSON.stringify({ exportedAt: new Date().toISOString(), range: r, items }, null, 2)}\n`,
      count: items.length,
    };
  }
  const head = ["日時", "種類", "部署", "プロジェクト", "担当", "端末", "内容"];
  const lines = items.map((i) =>
    [localTime(i.at), i.category, i.department, i.project, i.actor, i.device, i.summary].map(csvCell).join(","),
  );
  // 表計算ソフトで文字化けしないよう、先頭に BOM を付ける
  return {
    fileName: `AIDC業務履歴_${range}.csv`,
    text: `﻿${[head.join(","), ...lines].join("\r\n")}\r\n`,
    count: items.length,
  };
}

/** この日（YYYY-MM-DD）より前の業務履歴の件数 */
export function historyCountBefore(db: DatabaseSync, before: string): number {
  if (!DAY.test(before)) throw new OperationError("日付は YYYY-MM-DD で指定してください");
  return one<{ n: number }>(db, "SELECT count(*) AS n FROM history WHERE at < ?", dayStart(before))?.n ?? 0;
}

/** この日（YYYY-MM-DD）より前の業務履歴を消す。消したという記録は残す */
export function deleteHistoryBefore(ctx: Ctx, before: string): number {
  const n = historyCountBefore(ctx.db, before);
  ctx.db.prepare("DELETE FROM history WHERE at < ?").run(dayStart(before));
  addHistory(ctx, {
    kind: "data_history_deleted",
    summary: `${before.replaceAll("-", "/")}より前の業務履歴${n}件を削除しました`,
    actorId: ceoId(ctx),
    device: ctx.device ?? null,
    data: { before, n },
  });
  ctx.bus.emit({ topic: "data" });
  return n;
}

export interface DiagnosticsInput {
  appVersion: string;
  agent: unknown;
  backups: { id: string; reason: string; schemaVersion: number; bytes: number }[];
  dataDir: string;
}

/**
 * 診断ログ。不具合を調べるための情報だけを集める（機密値の登録・照合用の値、合言葉、本文は含めない）。
 * 失敗した実行の理由は記録のまま（保存する時点で機密値を伏せている）
 */
export function diagnostics(db: DatabaseSync, input: DiagnosticsInput): ExportFile {
  const count = (sql: string) => one<{ n: number }>(db, sql)?.n ?? 0;
  const byStatus = (table: string) =>
    Object.fromEntries(
      all<{ status: string; n: number }>(db, `SELECT status, count(*) AS n FROM ${table} GROUP BY status`).map((r) => [
        r.status,
        r.n,
      ]),
    );
  const body = {
    generatedAt: new Date().toISOString(),
    app: {
      version: input.appVersion,
      schemaVersion: (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version,
    },
    system: {
      platform: platform(),
      release: release(),
      arch: arch(),
      node: process.versions.node,
      electron: process.versions.electron ?? null,
    },
    agent: input.agent,
    settings: {
      version: settingsVersion(db),
      values: Object.fromEntries(Object.keys(SETTINGS).map((k) => [k, settingValue(db, k as keyof typeof SETTINGS)])),
    },
    counts: {
      employees: count("SELECT count(*) AS n FROM employees WHERE dismissed_at IS NULL"),
      departments: count("SELECT count(*) AS n FROM departments WHERE status = 'active'"),
      projects: byStatus("projects"),
      runs: count("SELECT count(*) AS n FROM project_runs"),
      agentRuns: byStatus("agent_runs"),
      documents: count("SELECT count(*) AS n FROM documents"),
      history: count("SELECT count(*) AS n FROM history"),
      secrets: count("SELECT count(*) AS n FROM secrets"),
    },
    usage: one(db, "SELECT status, windows, fetched_at, limited_until FROM usage_state") ?? null,
    recentFailures: all(
      db,
      `SELECT started_at, ended_at, purpose, status, reason, model, connector, settings_version, substr(error, 1, 500) AS error
         FROM agent_runs WHERE status <> 'completed' ORDER BY started_at DESC LIMIT 30`,
    ),
    recentData: all(
      db,
      "SELECT at, kind, summary FROM history WHERE kind LIKE 'data_%' OR kind IN ('recovered', 'agent_version_changed') ORDER BY id DESC LIMIT 30",
    ),
    backups: input.backups,
    dataDir: input.dataDir,
  };
  const stamp = body.generatedAt.replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  return { fileName: `AIDC診断ログ_${stamp}.json`, text: `${JSON.stringify(body, null, 2)}\n`, count: 1 };
}

import { rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { TrashCheck, TrashItem } from "@aidc/shared";
import { addHistory, type Ctx, ceoId } from "./ops.ts";
import { pcOnly } from "./personnel.ts";
import { ACTIVE_PHASES } from "./queries.ts";
import { all, now, OperationError, one, run, tx } from "./util.ts";

// 資料の削除とゴミ箱（要件「資料の削除とゴミ箱」）。資料の削除はCEOだけが行い、ゴミ箱に移す。
// 30日たつと自動で削除する。元に戻す・完全に削除する・ゴミ箱を空にするはPCで行う

export const TRASH_DAYS = 30;
const DAY = 24 * 60 * 60 * 1000;

interface Row {
  id: string;
  title: string;
  kind: string;
  department_id: string | null;
  run_id: string | null;
  folder: string;
  trashed_at: string | null;
  trashed_from: string;
}

// 読み込みの順番（queries と personnel の循環）に左右されないよう、使うときに組み立てる
const active = () => ACTIVE_PHASES.map((p) => `'${p}'`).join(", ");

/** ゴミ箱に移せない理由（移せるなら undefined） */
function blocker(db: DatabaseSync, d: Row): string | undefined {
  if (d.kind === "application") return "外部ツール・サービスの利用申請書は、承認の記録のため移せません";
  const ref = one<{ title: string }>(
    db,
    `SELECT p.title FROM project_refs r JOIN projects p ON p.id = r.project_id
      WHERE r.document_id = ? AND p.deleted_at IS NULL AND (p.status = 'draft' OR p.status = 'requested')
        AND EXISTS (SELECT 1 FROM project_runs x WHERE x.project_id = p.id AND x.phase IN (${active()}))`,
    d.id,
  );
  if (ref) return `依頼済みで完了していないプロジェクト「${ref.title}」が参考資料に指定しています`;
  if (d.run_id) {
    const r = one<{ phase: string; title: string }>(
      db,
      `SELECT r.phase, p.title FROM project_runs r JOIN projects p ON p.id = r.project_id WHERE r.id = ?`,
      d.run_id,
    );
    if (r && ACTIVE_PHASES.includes(r.phase as never)) return `進行中のプロジェクト「${r.title}」の作業の資料です`;
  }
  return undefined;
}

/** 記録として使われている資料（移せるが、確認画面で示す） */
function recordNote(db: DatabaseSync, d: Row): string | undefined {
  if (d.kind === "record") return "プロジェクト実績書です。業務履歴の記録は残りますが、本文は読めなくなります";
  const sub = one<{ n: number }>(db, "SELECT count(*) AS n FROM task_submissions WHERE document_id = ?", d.id);
  if (sub?.n) return "提出された成果物です。報告からこの資料を開けなくなります";
  return undefined;
}

const rowOf = (db: DatabaseSync, id: string) =>
  one<Row>(
    db,
    "SELECT id, title, kind, department_id, run_id, folder, trashed_at, trashed_from FROM documents WHERE id = ?",
    id,
  );

/** ゴミ箱に移す前の確認：移せる資料、移せない資料と理由、記録として使われている資料 */
export function trashCheck(db: DatabaseSync, ids: string[]): TrashCheck {
  const out: TrashCheck = { movable: [], blocked: [], records: [] };
  for (const id of ids) {
    const d = rowOf(db, id);
    if (!d || d.trashed_at) continue;
    const why = blocker(db, d);
    if (why) {
      out.blocked.push({ id, title: d.title, reason: why });
      continue;
    }
    out.movable.push({ id, title: d.title });
    const note = recordNote(db, d);
    if (note) out.records.push({ id, title: d.title, note });
  }
  return out;
}

/** 資料をゴミ箱に移す（スマホからも行える）。移す前の置き場所を覚えておき、元に戻すときに使う */
export function moveToTrash(ctx: Ctx, ids: string[], opts: { quiet?: boolean } = {}) {
  return tx(ctx.db, () => {
    const check = trashCheck(ctx.db, ids);
    if (!opts.quiet && check.blocked.length && !check.movable.length)
      throw new OperationError(check.blocked.map((b) => `「${b.title}」：${b.reason}`).join("\n"), 409);
    const at = now();
    for (const m of check.movable) {
      const d = rowOf(ctx.db, m.id);
      if (!d) continue;
      run(
        ctx.db,
        "UPDATE documents SET trashed_at = ?, trashed_from = ? WHERE id = ?",
        at,
        JSON.stringify({ departmentId: d.department_id, folder: d.folder }),
        m.id,
      );
      addHistory(ctx, {
        kind: "document_trashed",
        summary: `資料「${d.title}」をゴミ箱に移しました`,
        actorId: ceoId(ctx),
        departmentId: d.department_id,
      });
    }
    if (check.movable.length) ctx.bus.emit({ topic: "library" }, { topic: "projects" });
    return check;
  });
}

/** ゴミ箱の資料。移した日時、元の場所、自動で削除されるまでの日数 */
export function trashItems(db: DatabaseSync, at = Date.now()): TrashItem[] {
  return all<Row & { dept: string | null; dissolved: string | null }>(
    db,
    `SELECT d.id, d.title, d.kind, d.department_id, d.run_id, d.folder, d.trashed_at, d.trashed_from,
        p.name AS dept, p.dissolved_at AS dissolved
      FROM documents d LEFT JOIN departments p ON p.id = d.department_id
      WHERE d.trashed_at IS NOT NULL ORDER BY d.trashed_at DESC`,
  ).map((d) => {
    const left = Math.max(0, Math.ceil((Date.parse(d.trashed_at ?? "") + TRASH_DAYS * DAY - at) / DAY));
    return {
      id: d.id,
      title: d.title,
      kind: d.kind as TrashItem["kind"],
      trashedAt: d.trashed_at ?? "",
      from: d.department_id
        ? d.dissolved
          ? `会社の資料室・旧${d.dept}（部署は解体済み）`
          : `${d.dept}の資料室`
        : d.folder
          ? `会社の資料室・${d.folder}`
          : "会社の資料室",
      daysLeft: left,
    };
  });
}

/** ゴミ箱から元に戻す（PCだけ）。元の部署が解体されていれば、会社の資料室の「旧〇〇部」に戻す */
export function restoreFromTrash(ctx: Ctx, id: string) {
  pcOnly(ctx, "ゴミ箱からの復元");
  return tx(ctx.db, () => {
    const d = rowOf(ctx.db, id);
    if (!d?.trashed_at) throw new OperationError("ゴミ箱にない資料です", 404);
    const dept = d.department_id
      ? one<{ name: string; dissolved_at: string | null }>(
          ctx.db,
          "SELECT name, dissolved_at FROM departments WHERE id = ?",
          d.department_id,
        )
      : undefined;
    if (dept?.dissolved_at) {
      run(
        ctx.db,
        "UPDATE documents SET trashed_at = NULL, trashed_from = '', department_id = NULL, folder = ? WHERE id = ?",
        `旧${dept.name}`,
        id,
      );
    } else {
      run(ctx.db, "UPDATE documents SET trashed_at = NULL, trashed_from = '' WHERE id = ?", id);
    }
    addHistory(ctx, {
      kind: "document_restored",
      summary: `資料「${d.title}」をゴミ箱から元に戻しました${dept?.dissolved_at ? `（会社の資料室「旧${dept.name}」へ）` : ""}`,
      actorId: ceoId(ctx),
      departmentId: dept?.dissolved_at ? null : d.department_id,
    });
    ctx.bus.emit({ topic: "library" }, { topic: "projects" });
  });
}

/** 資料を完全に削除する。ファイルと版の記録を消す。業務履歴は残す */
function purge(ctx: Ctx, d: Row) {
  run(ctx.db, "UPDATE messages SET document_id = NULL WHERE document_id = ?", d.id);
  run(ctx.db, "DELETE FROM task_submissions WHERE document_id = ?", d.id);
  run(ctx.db, "DELETE FROM project_refs WHERE document_id = ?", d.id);
  run(ctx.db, "DELETE FROM document_uses WHERE document_id = ?", d.id);
  const paths = all<{ path: string }>(ctx.db, "SELECT path FROM document_versions WHERE document_id = ?", d.id);
  run(ctx.db, "DELETE FROM document_versions WHERE document_id = ?", d.id);
  run(ctx.db, "DELETE FROM documents WHERE id = ?", d.id);
  // 版ごとのフォルダ（libraries/<置き場所>/<資料のid>/<版>/）を資料のフォルダごと消す
  const dirs = new Set(paths.map((p) => join(p.path, "..", "..")));
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
}

/** ゴミ箱の資料を完全に削除する（PCだけ。元に戻せない） */
export function deleteForever(ctx: Ctx, id: string) {
  pcOnly(ctx, "資料の完全な削除");
  tx(ctx.db, () => {
    const d = rowOf(ctx.db, id);
    if (!d?.trashed_at) throw new OperationError("ゴミ箱にない資料です", 404);
    purge(ctx, d);
    addHistory(ctx, {
      kind: "document_deleted",
      summary: `資料「${d.title}」を完全に削除しました`,
      actorId: ceoId(ctx),
    });
  });
  ctx.bus.emit({ topic: "library" });
}

/** ゴミ箱を空にする（PCだけ。元に戻せない） */
export function emptyTrash(ctx: Ctx) {
  pcOnly(ctx, "ゴミ箱を空にする操作");
  const n = tx(ctx.db, () => {
    const rows = all<Row>(ctx.db, "SELECT * FROM documents WHERE trashed_at IS NOT NULL");
    for (const d of rows) purge(ctx, d);
    if (rows.length)
      addHistory(ctx, {
        kind: "trash_emptied",
        summary: `ゴミ箱を空にしました（${rows.length}件）`,
        actorId: ceoId(ctx),
      });
    return rows.length;
  });
  ctx.bus.emit({ topic: "library" });
  return n;
}

/** 30日を過ぎたゴミ箱の資料を自動で削除する（実行管理が起動時と1時間ごとに呼ぶ） */
export function purgeExpiredTrash(ctx: Ctx, at = Date.now()) {
  const limit = new Date(at - TRASH_DAYS * DAY).toISOString();
  const rows = all<Row>(ctx.db, "SELECT * FROM documents WHERE trashed_at IS NOT NULL AND trashed_at <= ?", limit);
  if (!rows.length) return 0;
  tx(ctx.db, () => {
    for (const d of rows) purge(ctx, d);
    addHistory(ctx, {
      kind: "trash_expired",
      summary: `ゴミ箱に移して${TRASH_DAYS}日たった資料${rows.length}件を自動で削除しました（${rows.map((r) => `「${r.title}」`).join("")}）`,
    });
  });
  ctx.bus.emit({ topic: "library" });
  return rows.length;
}

/** プロジェクトの資料（ゴミ箱に移すかを選ぶ確認画面に出す） */
export function projectDocuments(db: DatabaseSync, projectId: string) {
  const ids = all<{ id: string }>(
    db,
    "SELECT id FROM documents WHERE project_id = ? AND trashed_at IS NULL ORDER BY created_at",
    projectId,
  ).map((r) => r.id);
  return { count: ids.length, ...trashCheck(db, ids) };
}

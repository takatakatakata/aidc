import type { FormDraft, FormDraftInput, FormDraftKind } from "@aidc/shared";
import type { Ctx } from "./ops.ts";
import { all, newId, now, OperationError, one, run, tx } from "./util.ts";

// 作成の下書き（Q106）。プロジェクトの作成・部署の作成・新規雇用の入力の途中を、実行サービスに残す。
// 画面ではなくここに置くので、スマホ（M9）からも同じ下書きを開ける。下書きの保存と削除は業務履歴に残さない。

const KINDS: readonly FormDraftKind[] = ["project", "department", "hire"];
/** 下書き1件の内容の上限（見た目の生成の条件を含めても十分な大きさ） */
const MAX_DATA = 256 * 1024;
const MAX_TITLE = 200;
const STALE_DRAFT = "ほかの端末でこの下書きが保存されています。最新の内容を読み込み直してください";

interface Row {
  id: string;
  kind: FormDraftKind;
  title: string;
  data: string;
  version: number;
  created_at: string;
  updated_at: string;
}

const toDraft = (r: Row): FormDraft => {
  let data: Record<string, unknown> = {};
  try {
    const v = JSON.parse(r.data);
    if (v && typeof v === "object" && !Array.isArray(v)) data = v;
  } catch {
    // 読めない内容は空として扱う（入力欄が空の下書きとして開く）
  }
  return {
    id: r.id,
    kind: r.kind,
    title: r.title,
    data,
    version: r.version,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
};

const readKind = (v: unknown): FormDraftKind => {
  if (!KINDS.includes(v as FormDraftKind)) throw new OperationError("下書きの種類が正しくありません");
  return v as FormDraftKind;
};

/** 下書きの一覧（新しく保存した順） */
export function listFormDrafts(db: Ctx["db"], kind?: unknown): FormDraft[] {
  const rows =
    kind === undefined
      ? all<Row>(db, "SELECT * FROM form_drafts ORDER BY updated_at DESC, rowid DESC")
      : all<Row>(db, "SELECT * FROM form_drafts WHERE kind = ? ORDER BY updated_at DESC, rowid DESC", readKind(kind));
  return rows.map(toDraft);
}

export function formDraft(db: Ctx["db"], id: string): FormDraft | undefined {
  const r = one<Row>(db, "SELECT * FROM form_drafts WHERE id = ?", id);
  return r && toDraft(r);
}

/** 下書きを保存する。id がなければ新しく作り、あれば版を確かめて上書きする */
export function saveFormDraft(ctx: Ctx, input: FormDraftInput, id?: string): FormDraft {
  const kind = readKind(input?.kind);
  const data = input?.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new OperationError("下書きの内容がありません");
  const text = JSON.stringify(data);
  if (text.length > MAX_DATA) throw new OperationError("下書きの内容が大きすぎます");
  const title = (typeof input?.title === "string" ? input.title.trim() : "").slice(0, MAX_TITLE);
  return tx(ctx.db, () => {
    if (id === undefined) {
      const nid = newId("drf");
      const t = now();
      run(
        ctx.db,
        "INSERT INTO form_drafts (id, kind, title, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        nid,
        kind,
        title,
        text,
        t,
        t,
      );
      ctx.bus.emit({ topic: "drafts" });
      return formDraft(ctx.db, nid) as FormDraft;
    }
    const cur = formDraft(ctx.db, id);
    if (!cur) throw new OperationError("下書きが見つかりません（ほかの端末で削除されたか、作成を終えています）", 404);
    if (cur.kind !== kind) throw new OperationError("下書きの種類が違います");
    if (input.version !== cur.version) throw new OperationError(STALE_DRAFT, 409, true);
    run(
      ctx.db,
      "UPDATE form_drafts SET title = ?, data = ?, version = version + 1, updated_at = ? WHERE id = ?",
      title,
      text,
      now(),
      id,
    );
    ctx.bus.emit({ topic: "drafts" });
    return formDraft(ctx.db, id) as FormDraft;
  });
}

/** 下書きを削除する（確認のうえ、1件ずつ） */
export function deleteFormDraft(ctx: Ctx, id: string, version: unknown) {
  const cur = formDraft(ctx.db, id);
  if (!cur) throw new OperationError("下書きが見つかりません（ほかの端末で削除されたか、作成を終えています）", 404);
  if (version !== cur.version) throw new OperationError(STALE_DRAFT, 409, true);
  run(ctx.db, "DELETE FROM form_drafts WHERE id = ?", id);
  ctx.bus.emit({ topic: "drafts" });
}

/**
 * 作成と、その元になった下書きの削除を一緒に行う。作成に失敗したら下書きは残す。
 * 下書きがもうない（ほかの端末で削除した・作成を終えた）ときも、作成はそのまま行う
 */
export function createFromDraft<T>(ctx: Ctx, draftId: unknown, kind: FormDraftKind, create: () => T): T {
  return tx(ctx.db, () => {
    const r = create();
    if (typeof draftId === "string" && draftId) {
      const d = run(ctx.db, "DELETE FROM form_drafts WHERE id = ? AND kind = ?", draftId, kind);
      if (Number(d.changes) > 0) ctx.bus.emit({ topic: "drafts" });
    }
    return r;
  });
}

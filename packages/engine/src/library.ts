import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type {
  ApplicationData,
  ApplicationSummary,
  DocumentDetail,
  DocumentFileType,
  DocumentInfo,
  DocumentPlace,
  DocumentVersionInfo,
  ProjectRefDoc,
} from "@aidc/shared";
import { applicationType } from "@aidc/shared";
import { addHistory, type Ctx, ceoId, markForCeo, projectFolder, safeFileName, saveDocument } from "./ops.ts";
import { pcOnly } from "./personnel.ts";
import { all, OperationError, one, run } from "./util.ts";
import { callerDir } from "./workspaces.ts";

// 資料室（要件「資料室」「資料の閲覧」「部署間の連携」）。
// 資料は部署ごと（回のない資料は会社の資料室）に版ごとのファイルで持ち、記録は SQLite に置く。
// 部長とメンバーが読めるのは、自部署の資料室・会社の資料室・プロジェクトの参考資料（他部署の資料は指定した時点の版）だけ

const TYPES: Record<string, DocumentFileType> = {
  ".md": "markdown",
  ".markdown": "markdown",
  ".txt": "text",
  ".csv": "text",
  ".json": "text",
  ".html": "text",
  ".pdf": "pdf",
  ".mp4": "video",
  ".mov": "video",
  ".webm": "video",
  ".m4v": "video",
  ".png": "image",
  ".jpg": "image",
  ".jpeg": "image",
  ".gif": "image",
  ".webp": "image",
  ".svg": "svg",
  ".vtt": "subtitle",
  ".srt": "subtitle",
};

export const fileTypeOf = (name: string): DocumentFileType => TYPES[extname(name).toLowerCase()] ?? "other";

export const MIME: Record<string, string> = {
  ".md": "text/markdown; charset=utf-8",
  ".markdown": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  // 資料のHTMLは画面で動かさない（スクリプトを実行させない）。文字として返す
  ".html": "text/plain; charset=utf-8",
  ".pdf": "application/pdf",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  // 図の中のスクリプトは、配信の指定（CSP）で止める。画面では img で出すため動かない
  ".svg": "image/svg+xml",
  ".vtt": "text/vtt; charset=utf-8",
  ".srt": "text/plain; charset=utf-8",
};

/** 画面で本文として出す形式 */
const isText = (t: DocumentFileType) => t === "markdown" || t === "text" || t === "subtitle";
/** 部長とメンバーが文字として読む形式（図は文字で書いた絵のため、中身を読める） */
const readsAsText = (t: DocumentFileType) => isText(t) || t === "svg";

interface DocRow {
  id: string;
  title: string;
  kind: DocumentInfo["kind"];
  department_id: string | null;
  run_id: string | null;
  project_id: string | null;
  author_id: string | null;
  version: number;
  folder: string;
  created_at: string;
  updated_at: string;
  trashed_at: string | null;
  /** 作業フォルダの中の場所（documents.path。場所のない資料は ''） */
  path: string;
  for_ceo: number;
  /** 最新の版のファイル（document_versions.path） */
  file_path: string;
  size: number;
  project_title: string | null;
  run_seq: number | null;
}

const SELECT = `SELECT d.*, v.path AS file_path, v.size, p.title AS project_title, r.seq AS run_seq
  FROM documents d
  JOIN document_versions v ON v.document_id = d.id AND v.version = d.version
  LEFT JOIN projects p ON p.id = d.project_id
  LEFT JOIN project_runs r ON r.id = d.run_id`;

const sizeOf = (path: string, size: number) => {
  if (size > 0) return size;
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
};

const fileName = (path: string) => path.split(/[\\/]/).pop() ?? "";

function info(d: DocRow): DocumentInfo {
  const name = fileName(d.file_path);
  return {
    id: d.id,
    title: d.title,
    kind: d.kind,
    departmentId: d.department_id,
    runId: d.run_id,
    projectId: d.project_id,
    projectTitle: d.project_title,
    runSeq: d.run_seq,
    folder: d.folder,
    path: d.path,
    forCeo: d.for_ceo === 1,
    authorId: d.author_id,
    version: d.version,
    createdAt: d.created_at,
    updatedAt: d.updated_at,
    fileName: name,
    fileType: fileTypeOf(name),
    size: sizeOf(d.file_path, d.size),
    trashedAt: d.trashed_at,
  };
}

/** 資料室の置き場所の一覧（部署・会社）。解体した部署の資料は会社の資料室の「旧〇〇部」にある */
export function places(db: DatabaseSync): DocumentPlace[] {
  const depts = all<{ id: string; name: string; n: number }>(
    db,
    `SELECT p.id, p.name, (SELECT count(*) FROM documents d WHERE d.department_id = p.id AND d.trashed_at IS NULL) AS n
      FROM departments p WHERE p.dissolved_at IS NULL ORDER BY p.room IS NULL, p.room, p.created_at`,
  );
  const company = one<{ n: number }>(
    db,
    "SELECT count(*) AS n FROM documents WHERE department_id IS NULL AND trashed_at IS NULL",
  );
  return [
    ...depts.map((d) => ({ id: d.id, name: d.name, count: d.n })),
    { id: "company", name: "会社の資料室", count: company?.n ?? 0 },
  ];
}

/** 置き場所（部署の id か company）の資料。プロジェクトの回が新しい順 */
export function documentsIn(db: DatabaseSync, place: string): DocumentInfo[] {
  return all<DocRow>(
    db,
    `${SELECT} WHERE d.trashed_at IS NULL AND ${place === "company" ? "d.department_id IS NULL" : "d.department_id = ?"}
      ORDER BY d.updated_at DESC`,
    ...(place === "company" ? [] : [place]),
  ).map(info);
}

/** 回の資料（プロジェクトの詳細に出す） */
export function documentsOfRun(db: DatabaseSync, runId: string): DocumentInfo[] {
  return all<DocRow>(db, `${SELECT} WHERE d.run_id = ? AND d.trashed_at IS NULL ORDER BY d.created_at`, runId).map(
    info,
  );
}

export function documentInfo(db: DatabaseSync, id: string): DocumentInfo | undefined {
  const d = one<DocRow>(db, `${SELECT} WHERE d.id = ?`, id);
  return d ? info(d) : undefined;
}

const SELECT_AT = `SELECT d.*, v.path AS file_path, v.size, p.title AS project_title, r.seq AS run_seq
  FROM documents d
  JOIN document_versions v ON v.document_id = d.id AND v.version = ?
  LEFT JOIN projects p ON p.id = d.project_id
  LEFT JOIN project_runs r ON r.id = d.run_id
  WHERE d.id = ? AND d.trashed_at IS NULL`;

/**
 * 添えた資料（報告で提出した版、CEOへの依頼に添えた版）。版は指定したもの。ゴミ箱の資料は除く。
 * メッセージと依頼のカードで、CEO向けの資料だけを出し、ほかを畳むのに使う（要件 Q129 (4)）
 */
export function documentsAt(db: DatabaseSync, list: readonly { id: string; version: number }[]): DocumentInfo[] {
  const out: DocumentInfo[] = [];
  const seen = new Set<string>();
  for (const x of list) {
    if (seen.has(x.id)) continue;
    seen.add(x.id);
    const d = one<DocRow>(db, SELECT_AT, x.version, x.id);
    if (d) out.push({ ...info(d), version: x.version });
  }
  return out;
}

/** CEOが資料の画面で「CEO向け」の印を付け外しする（要件 Q129 (3)） */
export function setForCeo(ctx: Ctx, id: string, forCeo: unknown) {
  if (typeof forCeo !== "boolean") throw new OperationError("forCeo（CEO向けか）を true か false で指定してください");
  const d = one<{ id: string }>(ctx.db, "SELECT id FROM documents WHERE id = ? AND trashed_at IS NULL", id);
  if (!d) throw new OperationError("資料が見つかりません", 404);
  markForCeo(ctx, [id], forCeo);
}

/** 版のファイル（画面の表示とダウンロード）。版を省くと最新 */
export function versionFile(db: DatabaseSync, id: string, version?: number) {
  const v = one<{ path: string; version: number }>(
    db,
    version
      ? "SELECT path, version FROM document_versions WHERE document_id = ? AND version = ?"
      : "SELECT v.path, v.version FROM document_versions v JOIN documents d ON d.id = v.document_id AND d.version = v.version WHERE d.id = ?",
    ...(version ? [id, version] : [id]),
  );
  if (!v || !existsSync(v.path)) return undefined;
  const ext = extname(v.path).toLowerCase();
  return { path: v.path, version: v.version, mime: MIME[ext] ?? "application/octet-stream", name: fileName(v.path) };
}

/** 資料の詳細：版の一覧、利用状況（参考資料への指定と、作業で読まれた記録）、本文（文字の資料） */
export function documentDetail(db: DatabaseSync, id: string, version?: number): DocumentDetail | undefined {
  const d = documentInfo(db, id);
  if (!d) return undefined;
  const versions = all<{ version: number; path: string; size: number; author_id: string | null; created_at: string }>(
    db,
    "SELECT version, path, size, author_id, created_at FROM document_versions WHERE document_id = ? ORDER BY version DESC",
    id,
  ).map(
    (v): DocumentVersionInfo => ({
      version: v.version,
      authorId: v.author_id,
      createdAt: v.created_at,
      fileName: fileName(v.path),
      fileType: fileTypeOf(v.path),
      size: sizeOf(v.path, v.size),
    }),
  );
  const shown = versions.find((v) => v.version === (version ?? d.version)) ?? versions[0];
  const file = shown ? versionFile(db, id, shown.version) : undefined;
  const refs = all<{ id: string; title: string; version: number; status: string }>(
    db,
    `SELECT p.id, p.title, r.version, p.status FROM project_refs r JOIN projects p ON p.id = r.project_id
      WHERE r.document_id = ? AND p.deleted_at IS NULL ORDER BY r.added_at DESC`,
    id,
  );
  const uses = all<{
    employee_id: string | null;
    version: number;
    at: string;
    title: string | null;
    seq: number | null;
  }>(
    db,
    `SELECT u.employee_id, u.version, u.at, p.title, r.seq FROM document_uses u
      LEFT JOIN project_runs r ON r.id = u.run_id LEFT JOIN projects p ON p.id = r.project_id
      WHERE u.document_id = ? ORDER BY u.at DESC LIMIT 20`,
    id,
  );
  const submissions = all<{
    version: number;
    created_at: string;
    assignee_id: string;
    requester_id: string;
    attempt: number;
    status: string;
    review: string;
  }>(
    db,
    `SELECT s.version, s.created_at, t.assignee_id, t.requester_id, t.attempt, t.status, t.review
      FROM task_submissions s JOIN tasks t ON t.id = s.task_id WHERE s.document_id = ? ORDER BY s.created_at DESC`,
    id,
  );
  return {
    ...d,
    submissions: submissions.map((x) => ({
      version: x.version,
      submittedAt: x.created_at,
      submitterId: x.assignee_id,
      reviewerId: x.requester_id,
      attempt: x.attempt,
      result: x.status === "accepted" ? "accepted" : x.status === "returned" ? "returned" : "pending",
      comment: x.status === "accepted" || x.status === "returned" ? x.review : "",
    })),
    shownVersion: shown?.version ?? d.version,
    versions,
    body: file && isText(fileTypeOf(file.path)) ? readFileSync(file.path, "utf8") : undefined,
    referencedBy: refs.map((r) => ({ projectId: r.id, title: r.title, version: r.version, status: r.status })),
    uses: uses.map((u) => ({
      employeeId: u.employee_id,
      version: u.version,
      at: u.at,
      projectTitle: u.title,
      runSeq: u.seq,
    })),
  };
}

/**
 * 部署の利用申請書（資料室 › 利用申請書）。承認はプロジェクトの回の間だけ有効で、回が終わると期限切れとする。
 * 利用実績は、その回でサービスを使わせた作業の数
 */
export function applicationsIn(db: DatabaseSync, departmentId: string): ApplicationSummary[] {
  const rows = all<{
    id: string;
    data: string;
    decided_at: string | null;
    run_id: string;
    phase: string;
    seq: number;
    title: string;
    project_id: string;
  }>(
    db,
    `SELECT q.id, q.data, q.decided_at, q.run_id, r.phase, r.seq, p.title, p.id AS project_id
      FROM ceo_requests q JOIN project_runs r ON r.id = q.run_id JOIN projects p ON p.id = r.project_id
      WHERE q.kind = 'application' AND q.status = 'approved' AND r.department_id = ?
      ORDER BY q.decided_at DESC`,
    departmentId,
  );
  // CEOの準備（ログインなど。Q138 (5)）は、社員が使えるようになった道具ではないため、ここには並べない
  const used = rows.filter((q) => applicationType(JSON.parse(q.data) as ApplicationData) !== "prepare");
  return used.map((q) => {
    const a = JSON.parse(q.data) as ApplicationData;
    const used = one<{ n: number }>(
      db,
      // 利用申請はプロジェクトの間、部員が使える（Q110）。その権限を持って動いた作業の数を数える
      `SELECT count(DISTINCT a.task_id) AS n FROM agent_runs a, json_each(a.permissions) g
        WHERE a.run_id = ? AND a.task_id IS NOT NULL AND lower(g.value) = lower(?)`,
      q.run_id,
      `service:${a.service}`,
    );
    const doc = one<{ id: string }>(
      db,
      "SELECT id FROM documents WHERE run_id = ? AND kind = 'application' AND title = ?",
      q.run_id,
      `利用申請書：${a.service}`,
    );
    return {
      requestId: q.id,
      type: applicationType(a),
      service: a.service,
      purpose: a.purpose,
      scope: a.approvedScope ?? "",
      period: a.period,
      approvedAt: q.decided_at,
      projectId: q.project_id,
      projectTitle: q.title,
      runSeq: q.seq,
      // この Mac への導入（と前の版の置き場の追加）は、プロジェクトが終わっても続く
      expired: applicationType(a) === "service" && (q.phase === "completed" || q.phase === "cancelled"),
      uses: used?.n ?? 0,
      documentId: doc?.id ?? null,
    };
  });
}

// ── CEOの操作 ─────────────────────────────

/** CEOが資料を追加する（本文を書くか、PCのファイルを選ぶ）。ファイルを選ぶのはPCだけ */
export function addDocument(
  ctx: Ctx,
  input: { place?: unknown; title?: unknown; body?: unknown; path?: unknown },
): { id: string; version: number } {
  const place = typeof input?.place === "string" ? input.place : "";
  const departmentId = place === "company" ? null : place;
  if (departmentId !== null) {
    const d = one<{ dissolved_at: string | null }>(
      ctx.db,
      "SELECT dissolved_at FROM departments WHERE id = ?",
      departmentId,
    );
    if (!d) throw new OperationError("資料を置く部署が見つかりません", 404);
    if (d.dissolved_at) throw new OperationError("解体した部署の資料室には追加できません", 409);
  }
  const path = typeof input?.path === "string" ? input.path.trim() : "";
  const body = typeof input?.body === "string" ? input.body : "";
  if (path) {
    pcOnly(ctx, "PCのファイルからの資料の追加");
    if (!existsSync(path) || !statSync(path).isFile()) throw new OperationError("ファイルが見つかりません", 400);
  } else if (!body.trim()) throw new OperationError("本文を入力するか、ファイルを選んでください");
  const title = (typeof input?.title === "string" && input.title.trim()) || (path ? safeFileName(path) : "");
  if (!title) throw new OperationError("資料の名前を入力してください");
  const doc = saveDocument(ctx, {
    departmentId,
    runId: null,
    title,
    kind: "reference",
    authorId: ceoId(ctx),
    ...(path ? { file: path } : { body }),
  });
  addHistory(ctx, {
    kind: "document_added",
    summary: `資料「${title}」（第${doc.version}版）を${departmentId ? "部署の" : "会社の"}資料室に追加`,
    actorId: ceoId(ctx),
    departmentId,
  });
  return { id: doc.id, version: doc.version };
}

/** プロジェクトの参考資料を決める。新しく指定した資料は、いまの版で固定する（すでに指定済みの資料は版を変えない） */
export function setProjectRefs(ctx: Ctx, projectId: string, ids: unknown) {
  const list = Array.isArray(ids) ? [...new Set(ids.filter((x): x is string => typeof x === "string"))] : [];
  const current = new Map(
    all<{ document_id: string; version: number }>(
      ctx.db,
      "SELECT document_id, version FROM project_refs WHERE project_id = ?",
      projectId,
    ).map((r) => [r.document_id, r.version]),
  );
  run(ctx.db, "DELETE FROM project_refs WHERE project_id = ?", projectId);
  for (const id of list) {
    const d = one<{ version: number; trashed_at: string | null }>(
      ctx.db,
      "SELECT version, trashed_at FROM documents WHERE id = ?",
      id,
    );
    if (!d) throw new OperationError("参考資料に指定した資料が見つかりません", 400);
    if (d.trashed_at && !current.has(id)) throw new OperationError("ゴミ箱の資料は参考資料に指定できません", 400);
    run(
      ctx.db,
      "INSERT INTO project_refs (project_id, document_id, version) VALUES (?, ?, ?)",
      projectId,
      id,
      current.get(id) ?? d.version,
    );
  }
}

export function projectRefs(db: DatabaseSync, projectId: string): ProjectRefDoc[] {
  return all<{
    id: string;
    title: string;
    version: number;
    department_id: string | null;
    folder: string;
    dept: string | null;
  }>(
    db,
    `SELECT d.id, d.title, r.version, d.department_id, d.folder, p.name AS dept FROM project_refs r
      JOIN documents d ON d.id = r.document_id LEFT JOIN departments p ON p.id = d.department_id
      WHERE r.project_id = ? ORDER BY r.added_at, d.title`,
    projectId,
  ).map((r) => ({
    id: r.id,
    title: r.title,
    version: r.version,
    departmentId: r.department_id,
    place: r.dept ?? (r.folder ? `会社の資料室・${r.folder}` : "会社の資料室"),
  }));
}

// ── 部長・メンバーが読める資料 ─────────────────────────────

export interface Readable {
  id: string;
  title: string;
  kind: DocumentInfo["kind"];
  /** 読ませる版（他部署の参考資料は指定した時点の版。ほかは最新） */
  version: number;
  place: string;
  ref: boolean;
  /** 他部署の参考資料（指定した版だけ読める） */
  pinned: boolean;
  path: string;
  projectTitle: string | null;
  runSeq: number | null;
}

/** 回の作業で読める資料：自部署の資料室、会社の資料室、プロジェクトの参考資料（他部署は指定した版） */
export function readableDocuments(db: DatabaseSync, runId: string): Readable[] {
  const r = one<{ department_id: string; project_id: string }>(
    db,
    "SELECT department_id, project_id FROM project_runs WHERE id = ?",
    runId,
  );
  if (!r) return [];
  const own = all<DocRow & { dept: string | null }>(
    db,
    `${SELECT.replace("SELECT d.*", "SELECT d.*, dp.name AS dept")} LEFT JOIN departments dp ON dp.id = d.department_id
      WHERE d.trashed_at IS NULL AND (d.department_id = ? OR d.department_id IS NULL) ORDER BY d.updated_at DESC`,
    r.department_id,
  );
  const refs = all<{ id: string; version: number }>(
    db,
    "SELECT document_id AS id, version FROM project_refs WHERE project_id = ?",
    r.project_id,
  );
  const refIds = new Set(refs.map((x) => x.id));
  const out: Readable[] = own.map((d) => ({
    id: d.id,
    title: d.title,
    kind: d.kind,
    version: d.version,
    place: d.department_id ? `${d.dept}の資料室` : d.folder ? `会社の資料室・${d.folder}` : "会社の資料室",
    ref: refIds.has(d.id),
    pinned: false,
    path: d.file_path,
    projectTitle: d.project_title,
    runSeq: d.run_seq,
  }));
  for (const ref of refs) {
    if (out.some((o) => o.id === ref.id)) continue;
    const d = one<DocRow & { dept: string | null; vpath: string }>(
      db,
      `SELECT d.*, v.path AS vpath, dp.name AS dept, p.title AS project_title, rr.seq AS run_seq FROM documents d
        JOIN document_versions v ON v.document_id = d.id AND v.version = ?
        LEFT JOIN departments dp ON dp.id = d.department_id LEFT JOIN projects p ON p.id = d.project_id
        LEFT JOIN project_runs rr ON rr.id = d.run_id WHERE d.id = ?`,
      ref.version,
      ref.id,
    );
    if (!d) continue;
    out.push({
      id: d.id,
      title: d.title,
      kind: d.kind,
      version: ref.version,
      place: d.dept ? `${d.dept}の資料室` : "会社の資料室",
      ref: true,
      pinned: true,
      path: d.vpath,
      projectTitle: d.project_title,
      runSeq: d.run_seq,
    });
  }
  return out;
}

const KIND_LABEL: Record<DocumentInfo["kind"], string> = {
  deliverable: "成果物",
  working: "途中資料",
  record: "実績書",
  application: "利用申請書",
  reference: "参考資料",
};

const line = (d: Readable) =>
  `- 「${d.title}」（${d.place}・${KIND_LABEL[d.kind]}・第${d.version}版${
    d.projectTitle ? `・プロジェクト「${d.projectTitle}」${d.runSeq && d.runSeq > 1 ? `第${d.runSeq}回` : ""}` : ""
  }${d.ref ? "・参考資料に指定" : ""}）`;

/** list_documents：読める資料の一覧 */
export function listForAgent(db: DatabaseSync, runId: string, keyword: string) {
  const docs = readableDocuments(db, runId).filter((d) => !keyword || d.title.includes(keyword));
  if (!docs.length) return keyword ? `「${keyword}」を含む資料はありません。` : "読める資料はありません。";
  return ["読める資料（自部署の資料室・会社の資料室・プロジェクトの参考資料）：", ...docs.slice(0, 60).map(line)].join(
    "\n",
  );
}

/** 依頼文で指定された資料を、読める資料から探す（見つからない名前は返す） */
export function findReadable(db: DatabaseSync, runId: string, titles: string[]) {
  const docs = readableDocuments(db, runId);
  const found: Readable[] = [];
  const missing: string[] = [];
  for (const t of titles) {
    const d = docs.find((x) => x.title === t) ?? docs.filter((x) => x.title.includes(t)).at(0);
    if (d) found.push(d);
    else missing.push(t);
  }
  return { found, missing };
}

const tidyRef = (s: string) =>
  s
    .trim()
    .replace(/\\/g, "/")
    .replace(/^(\.\/|\/)+/, "");

/**
 * 回の資料を、作業フォルダの中の場所か資料名で探す（CEO向けの印と、CEOへの依頼に添える資料。要件 Q129 (3)）。
 * 場所・名前が同じもの、場所の末尾が同じもの、名前を含むものの順に探す
 */
export function findRunDocuments(db: DatabaseSync, runId: string, refs: string[]) {
  const docs = all<{ id: string; version: number; title: string; path: string }>(
    db,
    "SELECT id, version, title, path FROM documents WHERE run_id = ? AND trashed_at IS NULL ORDER BY updated_at DESC",
    runId,
  );
  const found: { id: string; version: number; title: string }[] = [];
  const missing: string[] = [];
  for (const raw of refs) {
    const ref = tidyRef(raw);
    if (!ref) continue;
    const d =
      docs.find((x) => tidyRef(x.path) === ref || x.title === ref) ??
      docs.find((x) => x.path && tidyRef(x.path).endsWith(`/${ref}`)) ??
      docs.find((x) => x.title.includes(ref));
    if (!d) missing.push(raw.trim());
    else if (!found.some((f) => f.id === d.id)) found.push(d);
  }
  return { found, missing };
}

/**
 * read_document で1回に返す本文の上限（字）。Claude Code は MCP の道具の結果が大きいと切り詰める
 * （既定 25,000 トークン）ため、日本語でも十分に収まる大きさにする（要件 Q006、v0.124）
 */
export const READ_LIMIT = 12_000;
/** 範囲を省いて長い資料を読んだときに添える見出しの一覧の上限（字） */
const OUTLINE_LIMIT = 4_000;

export interface ReadRange {
  /** 読み始める行（1から） */
  fromLine?: number;
  /** 読み終わる行（その行を含む） */
  toLine?: number;
  /** 本文ではなく見出しの一覧（行番号付き）を返す */
  outline?: boolean;
}

interface Heading {
  line: number;
  level: number;
  text: string;
}

/** Markdown の見出し（# から始まる行。コードの囲みの中は除く）を行番号付きで取り出す */
export function headingsOf(lines: string[]): Heading[] {
  const out: Heading[] = [];
  let fence = "";
  lines.forEach((l, i) => {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(l)?.[1];
    if (f) {
      if (!fence) fence = f;
      else if (f[0] === fence[0] && f.length >= fence.length) fence = "";
      return;
    }
    if (fence) return;
    const h = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(l);
    if (h?.[1] && h[2]) out.push({ line: i + 1, level: h[1].length, text: h[2] });
  });
  return out;
}

/** 見出しの一覧を上限に収める。収まらなければ深い見出しから省き、それでも収まらなければ途中で切る */
function outlineText(hs: Heading[], limit: number): string {
  const row = (h: Heading) => `${h.line}行目 ${"#".repeat(h.level)} ${h.text}`;
  const deepest = Math.max(...hs.map((h) => h.level));
  for (let level = deepest; level >= 1; level--) {
    const rows = hs.filter((h) => h.level <= level).map(row);
    const text = rows.join("\n");
    if (rows.length && text.length <= limit)
      return level === deepest ? text : `${text}\n（見出しが多いため、${"#".repeat(level)} までを示しました）`;
  }
  const top = Math.min(...hs.map((h) => h.level));
  const kept: string[] = [];
  let len = 0;
  for (const h of hs.filter((x) => x.level === top)) {
    const r = row(h);
    if (len + r.length + 1 > limit) break;
    kept.push(r);
    len += r.length + 1;
  }
  const last = hs.filter((x) => x.level === top)[kept.length];
  return `${kept.join("\n")}\n（見出しが多いため、ここまで。続きは outline: true と from_line: ${last?.line ?? ""} で見られます）`;
}

/** from 行目から to 行目までを、上限に収まる所（行の区切り）まで取る。1行目だけで上限を超えるときは、その行を途中で切る */
function takeLines(lines: string[], from: number, to: number, limit: number) {
  const kept: string[] = [];
  let len = 0;
  let end = from - 1;
  for (let i = from; i <= to; i++) {
    const l = lines[i - 1] ?? "";
    if (len + l.length + 1 > limit) {
      if (!kept.length) return { text: l.slice(0, limit), to: i, cutLine: true };
      break;
    }
    kept.push(l);
    len += l.length + 1;
    end = i;
  }
  return { text: kept.join("\n"), to: end, cutLine: false };
}

const chars = (n: number) => `${n.toLocaleString("ja-JP")}字`;

/**
 * 文字の資料の本文を、行の範囲・見出しの一覧に合わせて返す（要件 Q006、v0.124）。
 * 範囲を省いて上限より長いときは、全体の行数・字数、見出しの一覧、先頭の一部を返し、範囲を決めて読み直すよう案内する
 */
export function readText(
  body: string,
  range: ReadRange = {},
  limit = READ_LIMIT,
): { ok: true; text: string } | { ok: false; text: string } {
  const lines = body.split("\n");
  if (lines.length > 1 && lines.at(-1) === "") lines.pop();
  const total = lines.length;
  const size = `全${total.toLocaleString("ja-JP")}行・${chars(body.length)}`;
  const ranged = range.fromLine !== undefined || range.toLine !== undefined;
  const from = range.fromLine ?? 1;
  const to = Math.min(range.toLine ?? total, total);
  if (from < 1) return { ok: false, text: "from_line は1以上にしてください" };
  if (from > total) return { ok: false, text: `この資料は${size}です。from_line は${total}以下にしてください` };
  if (to < from) return { ok: false, text: "to_line は from_line 以上にしてください" };
  const where = ranged ? `${from}〜${to}行目の` : "";

  if (range.outline) {
    const hs = headingsOf(lines).filter((h) => h.line >= from && h.line <= to);
    if (!hs.length)
      return {
        ok: true,
        text: `${size}。${where}見出しはありません。from_line・to_line で行の範囲を決めて読んでください。`,
      };
    return {
      ok: true,
      text: `${size}。${where}見出しの一覧（行番号付き）：\n${outlineText(hs, limit)}\n\n要る節を from_line・to_line で読んでください。`,
    };
  }

  if (!ranged) {
    if (body.length <= limit) return { ok: true, text: body };
    const hs = headingsOf(lines);
    const outline = hs.length
      ? `見出しの一覧（行番号付き）：\n${outlineText(hs, OUTLINE_LIMIT)}`
      : "見出しはありません。";
    const part = takeLines(lines, 1, total, Math.max(limit - outline.length - 600, Math.floor(limit / 4)));
    return {
      ok: true,
      text: [
        `長い資料のため（${size}。1回に返すのは${chars(limit)}まで）、見出しの一覧と先頭の${part.to}行だけを返します。続きは from_line・to_line で行の範囲を決めて読んでください。見出しだけを見るときは outline: true を付けます。`,
        "",
        outline,
        "",
        `--- 1〜${part.to}行目 ---`,
        part.text,
        `--- ${part.cutLine ? `${part.to}行目の途中まで（長い行のため）` : `${part.to}行目まで`}。続きは from_line: ${part.to + 1} ---`,
      ].join("\n"),
    };
  }

  const part = takeLines(lines, from, to, limit);
  const notes: string[] = [];
  if (part.cutLine) notes.push(`${part.to}行目は長いため、先頭の${chars(limit)}だけを返しました。`);
  if (part.to < to)
    notes.push(
      `1回に返すのは${chars(limit)}までのため、${part.to}行目までを返しました。続きは from_line: ${part.to + 1} で読めます。`,
    );
  else if (to < total) notes.push(`この資料は${total}行目まであります。`);
  else notes.push("資料の最後まで返しました。");
  return {
    ok: true,
    text: `${from}〜${part.to}行目（${size}）：\n${part.text}\n\n（${notes.join("")}）`,
  };
}

/**
 * read_document：読める資料の本文を返す。文字の資料は本文を、PDF・画像・動画などは
 * 作業フォルダの「参考資料」にコピーして置き場所を返す（Claude Code の Read で読める）。読んだ記録を残す
 */
export function readForAgent(
  ctx: Ctx,
  caller: { runId: string; employeeId: string; taskId?: string },
  title: string,
  version?: number,
  range: ReadRange = {},
): { ok: true; text: string } | { ok: false; text: string } {
  const docs = readableDocuments(ctx.db, caller.runId);
  const d = docs.find((x) => x.title === title) ?? docs.filter((x) => x.title.includes(title)).at(0);
  if (!title || !d)
    return {
      ok: false,
      text: `「${title}」は読める資料にありません。list_documents で確かめてください。他部署の資料は、CEOがプロジェクトの参考資料に指定したものだけ読めます`,
    };
  let path = d.path;
  let v = d.version;
  if (version && version !== d.version) {
    // 他部署の参考資料は指定した版だけを読ませる
    if (d.pinned) return { ok: false, text: `「${d.title}」は参考資料に指定された第${d.version}版だけ読めます` };
    if (version > d.version) return { ok: false, text: `「${d.title}」の最新は第${d.version}版です` };
    const p = one<{ path: string }>(
      ctx.db,
      "SELECT path FROM document_versions WHERE document_id = ? AND version = ?",
      d.id,
      version,
    );
    if (!p) return { ok: false, text: `「${d.title}」に第${version}版はありません` };
    path = p.path;
    v = version;
  }
  if (!existsSync(path)) return { ok: false, text: "資料のファイルが見つかりませんでした" };
  const head = `資料「${d.title}」（${d.place}・第${v}版）`;
  const type = fileTypeOf(path);
  const res = readsAsText(type) ? readText(readFileSync(path, "utf8"), range) : undefined;
  if (res && !res.ok) return res;
  // 長い資料を何度かに分けて読んでも、利用状況には1回として残す
  run(
    ctx.db,
    `INSERT INTO document_uses (document_id, version, employee_id, run_id)
      SELECT ?1, ?2, ?3, ?4 WHERE NOT EXISTS (SELECT 1 FROM document_uses
        WHERE document_id = ?1 AND version = ?2 AND employee_id = ?3 AND run_id = ?4)`,
    d.id,
    v,
    caller.employeeId,
    caller.runId,
  );
  if (res) return { ok: true, text: `${head}\n\n${res.text}` };
  // 専用フォルダ（利用者が用意したコードのコピーなど）では、中身と混ざらないよう .aidc/参考資料 に置く
  const sub = projectFolder(ctx.db, caller.runId) ? join(".aidc", "参考資料") : "参考資料";
  const dir = join(callerDir(ctx, caller), sub);
  mkdirSync(dir, { recursive: true });
  const name = safeFileName(`${d.title}_第${v}版${extname(path)}`);
  copyFileSync(path, join(dir, name));
  const how =
    type === "pdf" || type === "image"
      ? "Read で読めます"
      : type === "video"
        ? "動画は中身を読めません。題名・長さなどの情報や、同じ名前の字幕の資料を使ってください"
        : "中身の形式によっては読めません";
  return { ok: true, text: `${head}\n作業フォルダの「${join(sub, name)}」に置きました。${how}。` };
}

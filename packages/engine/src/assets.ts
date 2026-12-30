import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  statfsSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type {
  AssetDownload,
  AssetInput,
  AssetKind,
  AssetShelf,
  AssetState,
  ProjectAsset,
  ProjectStatus,
} from "@aidc/shared";
import { CACHE_DIR } from "./devenv.ts";
import { addHistory, type Ctx, ceoId } from "./ops.ts";
import { pcOnly } from "./personnel.ts";
import { all, newId, now, OperationError, one, run, STALE_MESSAGE } from "./util.ts";

// 素材棚（要件 Q126、開発計画 M21）。CEO が素材を会社に一度登録し、プロジェクトで使うものを選ぶ。
// 元のファイルは読むだけで書き換えない。社員は選ばれた素材だけを名前で指定し、AIDC が作業フォルダへ写す。
// .unitypackage は道具の一時置き場に写して Unity に取り込ませ、終わったら消す（作業フォルダにも git にも残さない）

/** Unity がアセットストアの素材をダウンロードする場所（ホームフォルダから） */
export const ASSET_STORE_DIR = join("Library", "Unity", "Asset Store-5.x");
/** .unitypackage を取り込む間だけ写す場所（作業フォルダの道具の一時置き場の中） */
export const ASSET_IMPORT_DIR = `${CACHE_DIR}/asset-import`;
/** フォルダの大きさを数えるときと、一覧・写すときに扱うファイルの数の上限 */
const MAX_FILES = 100_000;
/** 写したあとに残す Mac の空き（Unity を動かす下限と同じ） */
const KEEP_FREE = 5 * 1024 ** 3;

export class AssetError extends Error {}

interface AssetRow {
  id: string;
  name: string;
  kind: AssetKind;
  path: string;
  source: string;
  license: string;
  memo: string;
  category: string;
  size: number;
  mtime: string;
  version: number;
}

/** 元の大きさと更新日時。フォルダは中のファイルを合わせる（リンクはたどらない）。見つからなければ undefined */
export function measure(path: string, kind: AssetKind): { size: number; mtime: string } | undefined {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st || st.isSymbolicLink()) return undefined;
  if (kind === "unitypackage") return st.isFile() ? { size: st.size, mtime: st.mtime.toISOString() } : undefined;
  if (!st.isDirectory()) return undefined;
  let size = 0;
  let latest = st.mtimeMs;
  let count = 0;
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (++count > MAX_FILES) return;
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) {
        const s = lstatSync(p);
        size += s.size;
        latest = Math.max(latest, s.mtimeMs);
      }
    }
  };
  try {
    walk(path);
  } catch {
    return undefined;
  }
  return { size, mtime: new Date(latest).toISOString() };
}

function stateOf(r: Pick<AssetRow, "path" | "kind" | "size" | "mtime">): AssetState {
  const m = measure(r.path, r.kind);
  if (!m) return "missing";
  return m.size !== r.size || m.mtime !== r.mtime ? "changed" : "ok";
}

/** 画面に出す場所（ホームフォルダは ~） */
export function placeText(path: string, home = homedir()) {
  return path === home || path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path;
}

/** Unity でダウンロード済みの .unitypackage（発行元/種類/名前.unitypackage）。中身は読まない */
export function findDownloads(home = homedir()): AssetDownload[] {
  const given = join(home, ASSET_STORE_DIR);
  // 棚の素材は実際の場所で持つので、同じ形にそろえる
  const root = existsSync(given) ? realpathSync(given) : given;
  const out: AssetDownload[] = [];
  const walk = (dir: string, depth: number) => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory() && depth < 3) walk(p, depth + 1);
      else if (e.isFile() && e.name.endsWith(".unitypackage")) {
        const st = lstatSync(p);
        const parts = relative(root, p).split(sep);
        out.push({
          path: p,
          name: basename(e.name, ".unitypackage"),
          publisher: parts.length > 1 ? (parts[0] ?? "") : "",
          category: parts.length > 2 ? parts.slice(1, -1).join(" / ") : "",
          size: st.size,
          mtime: st.mtime.toISOString(),
        });
      }
    }
  };
  walk(root, 0);
  return out.sort((a, b) => a.name.localeCompare(b.name, "ja"));
}

function rows(db: DatabaseSync) {
  return all<AssetRow>(
    db,
    "SELECT id, name, kind, path, source, license, memo, category, size, mtime, version FROM assets ORDER BY name COLLATE NOCASE",
  );
}

function usedBy(db: DatabaseSync, assetId: string) {
  return all<{ id: string; title: string; status: ProjectStatus }>(
    db,
    `SELECT p.id, p.title, p.status FROM project_assets a JOIN projects p ON p.id = a.project_id
      WHERE a.asset_id = ? AND p.deleted_at IS NULL ORDER BY p.created_at`,
    assetId,
  );
}

/** 素材棚（登録した素材と、まだ棚にない Unity のダウンロード） */
export function assetShelf(db: DatabaseSync, home = homedir()): AssetShelf {
  const list = rows(db);
  const registered = new Set(list.map((r) => r.path));
  return {
    assets: list.map((r) => ({
      id: r.id,
      name: r.name,
      kind: r.kind,
      place: placeText(r.path, home),
      source: r.source,
      license: r.license,
      memo: r.memo,
      category: r.category,
      size: r.size,
      state: stateOf(r),
      projects: usedBy(db, r.id),
      version: r.version,
    })),
    downloads: findDownloads(home).filter((d) => !registered.has(d.path)),
  };
}

const text = (v: unknown, max: number, label: string) => {
  const s = typeof v === "string" ? v.trim() : "";
  if (s.length > max) throw new OperationError(`${label}は${max}字までにしてください`);
  return s;
};

/** 分類（キャラクター・背景・効果・音・UI など。自由に書ける。要件 Q126 (7)） */
function readCategory(v: unknown) {
  const s = text(v, 40, "分類");
  if (/[\n\r]/.test(s)) throw new OperationError("分類は1行にしてください");
  return s;
}

function readName(db: DatabaseSync, v: unknown, self?: string) {
  const name = text(v, 80, "名前");
  if (!name) throw new OperationError("素材の名前を入れてください");
  if (/[\n\r]/.test(name)) throw new OperationError("名前は1行にしてください");
  const dup = one<{ id: string }>(db, "SELECT id FROM assets WHERE name = ? COLLATE NOCASE", name);
  if (dup && dup.id !== self)
    throw new OperationError(`「${name}」という素材はもう棚にあります。別の名前にしてください`);
  return name;
}

/** 素材を棚に入れる（PCだけ） */
export function addAsset(ctx: Ctx, input: AssetInput, home = homedir()) {
  pcOnly(ctx, "素材の登録");
  const given = typeof input?.path === "string" ? input.path : "";
  if (!given || !isAbsolute(given)) throw new OperationError("素材のファイルかフォルダを選んでください");
  const st = lstatSync(given, { throwIfNoEntry: false });
  if (!st) throw new OperationError("選んだ場所が見つかりません");
  if (st.isSymbolicLink())
    throw new OperationError("リンク（エイリアス）ではなく、元のファイルかフォルダを選んでください");
  const path = realpathSync(given);
  let kind: AssetKind;
  if (st.isDirectory()) kind = "folder";
  else if (st.isFile() && extname(path) === ".unitypackage") kind = "unitypackage";
  else throw new OperationError("登録できるのは、.unitypackage のファイルかフォルダです");
  // 比べる場所は実際の場所にそろえる（/var と /private/var のような別名で、守りを抜けさせない）
  const real = (p: string) => (existsSync(p) ? realpathSync(p) : p);
  const h = real(home);
  const data = real(ctx.dataDir);
  if (path === h || path === "/" || h.startsWith(path + sep))
    throw new OperationError("ホームフォルダやその上のフォルダは、素材として登録できません");
  if (path === data || path.startsWith(data + sep) || data.startsWith(path + sep))
    throw new OperationError("AIDC のデータの置き場は、素材として登録できません");
  if (one(ctx.db, "SELECT 1 FROM assets WHERE path = ?", path)) throw new OperationError("この素材はもう棚にあります");
  const m = measure(path, kind);
  if (!m) throw new OperationError("選んだ場所を読めません");
  const fromStore = path.startsWith(join(h, ASSET_STORE_DIR) + sep);
  const name = readName(ctx.db, input?.name || basename(path, ".unitypackage"));
  const publisher = fromStore ? (relative(join(h, ASSET_STORE_DIR), path).split(sep)[0] ?? "") : "";
  const source =
    text(input?.source, 400, "入手先") ||
    (fromStore ? `Unity アセットストア${publisher ? `（${publisher}）` : ""}` : "");
  const id = newId("ast");
  run(
    ctx.db,
    `INSERT INTO assets (id, name, kind, path, source, license, memo, category, size, mtime, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    name,
    kind,
    path,
    source,
    text(input?.license, 2000, "ライセンス"),
    text(input?.memo, 2000, "用途のメモ"),
    readCategory(input?.category),
    m.size,
    m.mtime,
    now(),
    now(),
  );
  addHistory(ctx, {
    kind: "asset_added",
    summary: `素材「${name}」を素材棚に追加した`,
    actorId: ceoId(ctx),
    device: ctx.device ?? null,
  });
  ctx.bus.emit({ topic: "library" });
  return id;
}

function assetRow(db: DatabaseSync, id: string) {
  return one<AssetRow>(
    db,
    "SELECT id, name, kind, path, source, license, memo, category, size, mtime, version FROM assets WHERE id = ?",
    id,
  );
}

/** 素材の情報を直す。recheck で元の大きさと日時の控えを新しくする（PCだけ） */
export function updateAsset(ctx: Ctx, id: string, input: AssetInput) {
  pcOnly(ctx, "素材の編集");
  const cur = assetRow(ctx.db, id);
  if (!cur) throw new OperationError("素材が見つかりません", 404);
  if (input?.version !== cur.version) throw new OperationError(STALE_MESSAGE, 409, true);
  const name = input.name === undefined ? cur.name : readName(ctx.db, input.name, id);
  let { size, mtime } = cur;
  if (input.recheck === true) {
    const m = measure(cur.path, cur.kind);
    if (!m) throw new OperationError("元のファイルが見つかりません");
    ({ size, mtime } = m);
  }
  run(
    ctx.db,
    `UPDATE assets SET name = ?, source = ?, license = ?, memo = ?, category = ?, size = ?, mtime = ?, updated_at = ?,
       version = version + 1 WHERE id = ?`,
    name,
    input.source === undefined ? cur.source : text(input.source, 400, "入手先"),
    input.license === undefined ? cur.license : text(input.license, 2000, "ライセンス"),
    input.memo === undefined ? cur.memo : text(input.memo, 2000, "用途のメモ"),
    input.category === undefined ? cur.category : readCategory(input.category),
    size,
    mtime,
    now(),
    id,
  );
  ctx.bus.emit({ topic: "library" });
  ctx.bus.emit({ topic: "projects" });
}

/** 素材を棚から外す。元のファイルは消さない。完了・中止していないプロジェクトが使っていれば外さない（PCだけ） */
export function removeAsset(ctx: Ctx, id: string, version: unknown) {
  pcOnly(ctx, "素材を棚から外すこと");
  const cur = assetRow(ctx.db, id);
  if (!cur) throw new OperationError("素材が見つかりません", 404);
  if (version !== cur.version) throw new OperationError(STALE_MESSAGE, 409, true);
  const active = usedBy(ctx.db, id).filter((p) => p.status !== "completed" && p.status !== "cancelled");
  if (active.length)
    throw new OperationError(
      `「${active.map((p) => p.title).join("」「")}」が使っているため外せません。先にプロジェクトの「使う素材」から外してください`,
      409,
    );
  run(ctx.db, "DELETE FROM project_assets WHERE asset_id = ?", id);
  run(ctx.db, "DELETE FROM assets WHERE id = ?", id);
  addHistory(ctx, {
    kind: "asset_removed",
    summary: `素材「${cur.name}」を素材棚から外した（元のファイルは残す）`,
    actorId: ceoId(ctx),
    device: ctx.device ?? null,
  });
  ctx.bus.emit({ topic: "library" });
  ctx.bus.emit({ topic: "projects" });
}

/** プロジェクトで使う素材を決める（作成・編集と、依頼したあとの変更） */
export function setProjectAssets(ctx: Ctx, projectId: string, ids: unknown) {
  const list = Array.isArray(ids) ? [...new Set(ids.filter((x): x is string => typeof x === "string"))] : [];
  for (const id of list)
    if (!one(ctx.db, "SELECT 1 FROM assets WHERE id = ?", id))
      throw new OperationError("使う素材に選んだ素材が棚にありません", 400);
  const before = new Set(projectAssets(ctx.db, projectId).map((a) => a.id));
  run(ctx.db, "DELETE FROM project_assets WHERE project_id = ?", projectId);
  for (const id of list) run(ctx.db, "INSERT INTO project_assets (project_id, asset_id) VALUES (?, ?)", projectId, id);
  return list.length !== before.size || list.some((id) => !before.has(id));
}

/** 依頼したあとに、プロジェクトの詳細から使う素材を変える（PCだけ。完了・中止したものは変えない） */
export function changeProjectAssets(ctx: Ctx, projectId: string, input: { assets?: unknown; version?: unknown }) {
  pcOnly(ctx, "使う素材の変更");
  const p = one<{ title: string; status: ProjectStatus; version: number; deleted_at: string | null }>(
    ctx.db,
    "SELECT title, status, version, deleted_at FROM projects WHERE id = ?",
    projectId,
  );
  if (!p || p.deleted_at) throw new OperationError("プロジェクトが見つかりません", 404);
  if (input?.version !== p.version) throw new OperationError(STALE_MESSAGE, 409, true);
  if (p.status === "completed" || p.status === "cancelled")
    throw new OperationError("完了・中止したプロジェクトの使う素材は変えられません", 409);
  if (!setProjectAssets(ctx, projectId, input?.assets)) return;
  run(ctx.db, "UPDATE projects SET version = version + 1, updated_at = ? WHERE id = ?", now(), projectId);
  const names = projectAssets(ctx.db, projectId).map((a) => `「${a.name}」`);
  addHistory(ctx, {
    kind: "project_assets",
    summary: `プロジェクト「${p.title}」の使う素材を変えた：${names.join("") || "なし"}`,
    actorId: ceoId(ctx),
    projectId,
    device: ctx.device ?? null,
  });
  ctx.bus.emit({ topic: "projects", projectId });
  ctx.bus.emit({ topic: "library" });
}

export function projectAssets(db: DatabaseSync, projectId: string): ProjectAsset[] {
  return all<AssetRow>(
    db,
    `SELECT a.id, a.name, a.kind, a.path, a.size, a.mtime FROM project_assets p JOIN assets a ON a.id = p.asset_id
      WHERE p.project_id = ? ORDER BY a.name COLLATE NOCASE`,
    projectId,
  ).map((r) => ({ id: r.id, name: r.name, kind: r.kind, state: stateOf(r) }));
}

export function sizeText(n: number) {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))}KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)}MB`;
  return `${(n / 1024 ** 3).toFixed(2)}GB`;
}

const KIND_TEXT: Record<AssetKind, string> = { unitypackage: "Unity のパッケージ", folder: "フォルダ" };

/** 指示文に載せる、プロジェクトで使う素材（なければ空） */
export function assetsBlock(db: DatabaseSync, projectId: string) {
  const list = all<AssetRow>(
    db,
    `SELECT a.id, a.name, a.kind, a.path, a.source, a.license, a.memo, a.size, a.mtime FROM project_assets p
      JOIN assets a ON a.id = p.asset_id WHERE p.project_id = ? ORDER BY a.name COLLATE NOCASE`,
    projectId,
  );
  if (!list.length) return "";
  const line = (r: AssetRow) => {
    const state = stateOf(r);
    return [
      `- 「${r.name}」（${KIND_TEXT[r.kind]}・${sizeText(r.size)}${state === "missing" ? "・元のファイルが見つからない" : ""}）`,
      r.source && `入手先：${r.source}`,
      `ライセンス：${r.license || "（CEO の記入なし。素材に同梱の規約を確認する）"}`,
      r.memo && `用途：${r.memo}`,
    ]
      .filter(Boolean)
      .join("／");
  };
  return [
    "使う素材（CEO が素材棚から選んだもの。これ以外の素材棚の素材は使えません）：",
    ...list.map(line),
    "Unity のパッケージは run_unity の import で asset に名前を書いて取り込み、フォルダは use_asset で中を見てから作業フォルダへ写します（メンバー）。元のファイルは AIDC が読むだけで、作業フォルダにも git にも残りません。ライセンスと入手先を成果の資料に記録します。",
  ].join("\n");
}

// ── 社員が使う ─────────────────────────────

/** 回のプロジェクトで使う素材が選ばれているか */
export function runHasAssets(db: DatabaseSync, runId: string) {
  return Boolean(
    one(
      db,
      "SELECT 1 FROM project_runs r JOIN project_assets p ON p.project_id = r.project_id WHERE r.id = ? LIMIT 1",
      runId,
    ),
  );
}

/** 回のプロジェクトで選ばれた素材を名前で探す（ほかの素材は断る） */
export function assetForRun(db: DatabaseSync, runId: string, name: unknown): AssetRow {
  const n = typeof name === "string" ? name.trim() : "";
  if (!n) throw new AssetError("asset に素材の名前を書いてください");
  const list = all<AssetRow>(
    db,
    `SELECT a.id, a.name, a.kind, a.path, a.source, a.license, a.memo, a.size, a.mtime, a.version
       FROM project_runs r JOIN project_assets p ON p.project_id = r.project_id JOIN assets a ON a.id = p.asset_id
      WHERE r.id = ? ORDER BY a.name COLLATE NOCASE`,
    runId,
  );
  const hit = list.find((a) => a.name === n) ?? list.find((a) => a.name.toLowerCase() === n.toLowerCase());
  if (!hit)
    throw new AssetError(
      list.length
        ? `「${n}」は、このプロジェクトの使う素材にありません。使える素材：${list.map((a) => `「${a.name}」`).join("")}。ほかの素材が要るときは、部長からCEOに頼みます（CEO がプロジェクトの「使う素材」に足す）`
        : "このプロジェクトには使う素材が選ばれていません。素材が要るときは、部長からCEOに頼みます（CEO が素材棚に追加し、プロジェクトの「使う素材」で選ぶ）",
    );
  if (!measure(hit.path, hit.kind))
    throw new AssetError(`「${hit.name}」の元のファイルが見つかりません。部長からCEOに知らせてください`);
  return hit;
}

/**
 * .unitypackage を取り込むために、作業フォルダの道具の一時置き場へ写す（APFS では中身を複製しない写し方）。
 * 返した場所は、作業フォルダからの相対。done で消す
 */
export function stageUnityPackage(root: string, asset: AssetRow): { rel: string; done: () => void } {
  if (asset.kind !== "unitypackage")
    throw new AssetError(`「${asset.name}」はフォルダの素材です。use_asset で作業フォルダへ写してください`);
  const dir = join(realpathSync(root), ASSET_IMPORT_DIR);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${asset.id}.unitypackage`);
  copyFileSync(asset.path, file, constants.COPYFILE_FICLONE);
  return {
    rel: relative(realpathSync(root), file),
    done: () => rmSync(file, { force: true }),
  };
}

function insideWorkspace(root: string, given: string, writeArea?: string[]) {
  const real = realpathSync(root);
  const rel = given.replace(/^\.\//, "").replace(/\/+$/, "");
  if (!rel || rel === "." || rel.startsWith("/") || rel.split("/").some((x) => x === "..") || /[\n\r\\]/.test(rel))
    throw new AssetError("to には、作業フォルダの中の写す先のフォルダを書いてください（例：Assets/ThirdParty/足音）");
  const parts = rel.split("/");
  if (parts.some((p) => p === ".git" || p === ".aidc" || p === CACHE_DIR))
    throw new AssetError(`to に ${given} は使えません`);
  let at = real;
  for (const p of parts) {
    at = join(at, p);
    const st = lstatSync(at, { throwIfNoEntry: false });
    if (!st) break;
    if (st.isSymbolicLink()) throw new AssetError(`to の途中にリンクがあります：${given}`);
    if (!st.isDirectory()) throw new AssetError(`to の途中にファイルがあります：${given}`);
  }
  const target = join(real, ...parts);
  if (writeArea?.length && !writeArea.some((a) => target === a || target.startsWith(a + sep)))
    throw new AssetError("to が、このステップで書いてよい場所の外です");
  return target;
}

/** 素材の中の場所（part）。.. やリンクを使わせない */
function partOf(asset: AssetRow, part: unknown) {
  const rel = typeof part === "string" ? part.replace(/^\.\//, "").replace(/\/+$/, "") : "";
  if (!rel || rel === ".") return asset.path;
  if (rel.startsWith("/") || rel.split("/").some((x) => x === ".."))
    throw new AssetError("part には、素材の中の場所を書いてください");
  let at = asset.path;
  for (const p of rel.split("/")) {
    at = join(at, p);
    const st = lstatSync(at, { throwIfNoEntry: false });
    if (!st) throw new AssetError(`素材の中に ${rel} がありません`);
    if (st.isSymbolicLink()) throw new AssetError(`素材の中の ${rel} はリンクです`);
  }
  return at;
}

interface FileEntry {
  rel: string;
  size: number;
}

/** フォルダの中のファイル（リンクは飛ばす） */
function filesIn(dir: string): { files: FileEntry[]; skipped: number; truncated: boolean } {
  const files: FileEntry[] = [];
  let skipped = 0;
  let truncated = false;
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (files.length >= MAX_FILES) {
        truncated = true;
        return;
      }
      const p = join(d, e.name);
      if (e.isSymbolicLink()) skipped++;
      else if (e.isDirectory()) walk(p);
      else if (e.isFile()) files.push({ rel: relative(dir, p), size: lstatSync(p).size });
    }
  };
  walk(dir);
  return { files, skipped, truncated };
}

export interface UseAssetInput {
  action: "list" | "copy";
  part?: string;
  to?: string;
  replace?: boolean;
}

/** 道具「素材を使う」：フォルダの素材の中を見る・作業フォルダへ写す */
export function useAsset(
  asset: AssetRow,
  root: string,
  input: Record<string, unknown>,
  writeArea?: string[],
): { text: string; copied?: number } {
  const action = input.action === "copy" ? "copy" : input.action === "list" ? "list" : undefined;
  if (!action) throw new AssetError("action は list（中を見る）か copy（作業フォルダへ写す）です");
  if (asset.kind === "unitypackage")
    throw new AssetError(
      `「${asset.name}」は Unity のパッケージです。run_unity の import で、asset に名前を書いて取り込んでください`,
    );
  const from = partOf(asset, input.part);
  const st = lstatSync(from);
  if (action === "list") {
    if (!st.isDirectory()) return { text: `${basename(from)}（${sizeText(st.size)}）はファイルです` };
    const { files, skipped } = filesIn(from);
    const total = files.reduce((a, f) => a + f.size, 0);
    const shown = files.slice(0, 300).map((f) => `${f.rel}（${sizeText(f.size)}）`);
    return {
      text: [
        `「${asset.name}」${input.part ? ` の ${input.part}` : ""}：ファイル ${files.length}個・${sizeText(total)}${skipped ? `（リンク ${skipped}個は飛ばす）` : ""}`,
        ...shown,
        files.length > shown.length &&
          `…ほか ${files.length - shown.length}個（part で中のフォルダを指定すると絞れます）`,
      ]
        .filter(Boolean)
        .join("\n"),
    };
  }
  const to = insideWorkspace(root, typeof input.to === "string" ? input.to : "", writeArea);
  const list = st.isDirectory()
    ? filesIn(from)
    : { files: [{ rel: basename(from), size: st.size }], skipped: 0, truncated: false };
  if (list.truncated) throw new AssetError(`ファイルが ${MAX_FILES}個より多いため、part で一部を指定してください`);
  const base = st.isDirectory() ? from : dirname(from);
  const conflicts = list.files.filter((f) => existsSync(join(to, f.rel)));
  if (conflicts.length && input.replace !== true)
    throw new AssetError(
      `写す先に同じ名前のファイルが ${conflicts.length}個あります（例：${conflicts[0]?.rel}）。置き換えるときは replace を true にしてください`,
    );
  const total = list.files.reduce((a, f) => a + f.size, 0);
  const fs = statfsSync(realpathSync(root));
  if (fs.bavail * fs.bsize - total < KEEP_FREE)
    throw new AssetError(
      `写すと Mac の空きが5GBを切ります（素材 ${sizeText(total)}）。part で一部だけを写してください`,
    );
  for (const f of list.files) {
    const dst = join(to, f.rel);
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(join(base, f.rel), dst, constants.COPYFILE_FICLONE);
  }
  const rel = relative(realpathSync(root), to);
  return {
    text: `「${asset.name}」${input.part ? ` の ${input.part}` : ""}を ${rel}/ に写しました（ファイル ${list.files.length}個・${sizeText(total)}${list.skipped ? `。リンク ${list.skipped}個は飛ばした` : ""}）。ライセンスと入手先を成果の資料に記録してください。`,
    copied: list.files.length,
  };
}

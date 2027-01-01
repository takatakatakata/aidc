// 機密値の伏せ字（要件定義書 Q018・Q019）。
// 設定 › データで登録した機密値と、APIキーなどの決まった形の値を、記録や資料室の資料に保存する時点で
// 「［機密：登録名］」「［機密］」に置き換え、元の値を残さない。登録した値そのものも保存せず、
// 照合用の要約値（HMAC-SHA256）・長さ・前後2文字だけを残す。

import { createHmac, randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { SecretItem } from "@aidc/shared";
import type { Store } from "@aidc/store";
import {
  backupsDir,
  DB_FILE,
  listBackups,
  MANAGED_DIRS,
  openStore,
  textOf as storeTextOf,
  TOOL_DIRS,
} from "@aidc/store";
import { addHistory, type Ctx, ceoId } from "./ops.ts";
import { newId, now, OperationError, one, all as rows, run } from "./util.ts";

/** 決まった形の値（取り違えの少ないものだけ）。名前は設定の画面に出す */
export const SECRET_PATTERNS: { label: string; re: RegExp }[] = [
  { label: "Anthropic のAPIキー", re: /sk-ant-[A-Za-z0-9_-]{20,}/g },
  { label: "OpenAI のAPIキー", re: /sk-(?:proj-)?[A-Za-z0-9_-]{32,}/g },
  { label: "GitHub のトークン", re: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/g },
  { label: "AWS のアクセスキー", re: /\bAKIA[0-9A-Z]{16}\b/g },
  { label: "Google のAPIキー", re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { label: "Slack のトークン", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { label: "Stripe の秘密キー", re: /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}/g },
  {
    label: "秘密鍵",
    re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  },
  { label: "JWT", re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
];

export const MASK_PATTERN = "［機密］";
export const maskLabel = (name: string) => `［機密：${name}］`;

/** 照合用の鍵（インストールごと）。要約値から値を推し量りにくくする */
const SALT_KEY = "data.secretSalt";
/** 決まった形も伏せるか（設定 › データ） */
export const MASK_PATTERNS_KEY = "data.maskPatterns";
/** 機密値の最短の長さ。前後2文字を残すため、短い値は登録できない */
export const SECRET_MIN_LENGTH = 8;

interface SecretRow {
  id: string;
  name: string;
  hash: string;
  length: number;
  head: string;
  tail: string;
  created_at: string;
}

const setting = (db: DatabaseSync, key: string) =>
  one<{ value: string }>(db, "SELECT value FROM settings WHERE key = ?", key)?.value;

function salt(db: DatabaseSync): string {
  let s = setting(db, SALT_KEY);
  if (!s) {
    s = randomBytes(16).toString("hex");
    run(db, "INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)", SALT_KEY, s);
    s = setting(db, SALT_KEY) ?? s;
  }
  return s;
}

const digest = (salt: string, value: string) => createHmac("sha256", salt).update(value).digest("hex");

/** 伏せる関数を作る。登録した値、決まった形の順に置き換える */
export function buildMasker(db: DatabaseSync): ((text: string) => string) | null {
  const secrets = rows<SecretRow>(db, "SELECT * FROM secrets ORDER BY length DESC");
  const patterns = (setting(db, MASK_PATTERNS_KEY) ?? "1") === "1";
  if (!secrets.length && !patterns) return null;
  const key = secrets.length ? salt(db) : "";
  return (text: string) => {
    let out = text;
    for (const s of secrets) {
      if (out.length < s.length) continue;
      let from = 0;
      for (;;) {
        const i = out.indexOf(s.head, from);
        if (i < 0 || i + s.length > out.length) break;
        const cand = out.slice(i, i + s.length);
        if (cand.endsWith(s.tail) && digest(key, cand) === s.hash) {
          const label = maskLabel(s.name);
          out = out.slice(0, i) + label + out.slice(i + s.length);
          from = i + label.length;
        } else {
          from = i + 1;
        }
      }
    }
    if (patterns) for (const p of SECRET_PATTERNS) out = out.replace(p.re, MASK_PATTERN);
    return out;
  };
}

/**
 * 外へ送る前に、登録した機密値と決まった形の値が入っていないかを調べる（安全対策「送信前の機密情報チェック」。Q113）。
 * 記録の伏せ字の設定（決まった形も伏せるか）にかかわらず、決まった形も調べる。見つけたものの名前を返す（値は返さない）
 */
export function findSecrets(db: DatabaseSync, text: string): string[] {
  const found = new Set<string>();
  const secrets = rows<SecretRow>(db, "SELECT * FROM secrets ORDER BY length DESC");
  if (secrets.length) {
    const key = salt(db);
    for (const s of secrets) {
      let from = 0;
      for (;;) {
        const i = text.indexOf(s.head, from);
        if (i < 0 || i + s.length > text.length) break;
        const cand = text.slice(i, i + s.length);
        if (cand.endsWith(s.tail) && digest(key, cand) === s.hash) {
          found.add(`機密値「${s.name}」`);
          break;
        }
        from = i + 1;
      }
    }
  }
  for (const p of SECRET_PATTERNS) {
    p.re.lastIndex = 0;
    if (p.re.test(text)) found.add(p.label);
    p.re.lastIndex = 0;
  }
  return [...found];
}

/** 保存データに伏せる関数を付け直す（起動時と、登録・削除・設定の変更のとき） */
export function installMasker(store: Store) {
  store.setMasker(buildMasker(store.db));
}

/** 文字列を伏せる（保存データに付けた関数を使う。付いていなければそのまま） */
export function maskWith(store: Pick<Store, "masker">, text: string): string {
  return store.masker()?.(text) ?? text;
}

export function secretsOf(db: DatabaseSync): SecretItem[] {
  return rows<SecretRow>(db, "SELECT * FROM secrets ORDER BY created_at, rowid").map((s) => ({
    id: s.id,
    name: s.name,
    hint: `${s.head}…${s.tail}（${s.length}文字）`,
    createdAt: s.created_at,
  }));
}

/** 文章として扱えるファイルか（伏せ字にする対象）。大きすぎるものは扱わない */
export function textOf(buf: Buffer): string | undefined {
  return buf.length > 20 * 1024 * 1024 ? undefined : storeTextOf(buf);
}

/** フォルダの中の文章のファイルを伏せる（書き換えは別名に書いてから置き換える）。伏せたファイルの数を返す */
export function maskTree(dir: string, mask: (t: string) => string): number {
  if (!existsSync(dir)) return 0;
  let n = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (!TOOL_DIRS.has(e.name)) n += maskTree(p, mask);
    } else if (e.isFile() && statSync(p).size <= 20 * 1024 * 1024) {
      const text = textOf(readFileSync(p));
      if (text === undefined) continue;
      const masked = mask(text);
      if (masked === text) continue;
      writeFileSync(`${p}.aidc-mask`, masked);
      renameSync(`${p}.aidc-mask`, p);
      n++;
    }
  }
  return n;
}

/** 伏せる対象の列（移行 版12・版13 のトリガーと同じ） */
export const MASKED_COLUMNS: Record<string, string[]> = {
  role_skills: ["body"],
  employees: ["skill", "profile"],
  employee_skills: ["body"],
  departments: ["domain", "policy"],
  projects: ["title", "body", "goal", "refs", "notes"],
  plans: ["summary", "comment"],
  plan_steps: ["title", "detail", "deliverable", "check_method", "refs", "needs"],
  tasks: ["instruction", "report", "review", "blocker", "resume_note"],
  manager_events: ["body", "error"],
  agent_runs: ["result", "error"],
  messages: ["body"],
  history: ["summary", "data"],
  permission_requests: ["reason", "comment"],
  ceo_requests: ["title", "body", "comment", "options", "data"],
  advisor_threads: ["title"],
  advisor_messages: ["body"],
  proposals: ["ops", "result"],
  schedule_slots: ["reason"],
  form_drafts: ["title", "data"],
  tool_installs: ["research", "report", "note"],
};

/** すでに保存した記録を伏せる。伏せた行の数を返す */
export function maskRecords(db: DatabaseSync): number {
  let n = 0;
  for (const [t, all] of Object.entries(MASKED_COLUMNS)) {
    // 古い版の保存データ（バックアップ）では、ない表・列がある
    const have = new Set((db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name));
    const cols = all.filter((c) => have.has(c));
    if (!cols.length) continue;
    const changed = cols.map((c) => `aidc_mask(${c}) IS NOT ${c}`).join(" OR ");
    const r = db
      .prepare(`UPDATE ${t} SET ${cols.map((c) => `${c} = aidc_mask(${c})`).join(", ")} WHERE ${changed}`)
      .run();
    n += Number(r.changes);
  }
  return n;
}

export interface MaskResult {
  records: number;
  files: number;
  backups: number;
}

/**
 * すでに保存したものを伏せる（機密値を登録したとき・決まった形を伏せるようにしたとき）。
 * 保存データの記録、資料室と作業フォルダのファイル、バックアップの中身
 */
export function maskEverywhere(store: Store, dataDir: string): MaskResult {
  const mask = store.masker();
  if (!mask) return { records: 0, files: 0, backups: 0 };
  const records = maskRecords(store.db);
  let files = 0;
  for (const d of MANAGED_DIRS) files += maskTree(join(dataDir, d), mask);
  let backups = 0;
  for (const b of listBackups(dataDir)) {
    const root = join(backupsDir(dataDir), b.id);
    const copy = openStore(join(root, DB_FILE), undefined, { noMigrate: true });
    try {
      copy.setMasker(mask);
      const n = maskRecords(copy.db) + maskTree(join(root, "files"), mask);
      if (n > 0) backups++;
    } finally {
      copy.close();
    }
  }
  return { records, files, backups };
}

/** 機密値を登録し、すでに保存したものからも伏せる */
export function registerSecret(
  ctx: Ctx,
  store: Store,
  input: { name?: unknown; value?: unknown },
): { item: SecretItem; masked: MaskResult } {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const value = typeof input.value === "string" ? input.value.trim() : "";
  if (!name) throw new OperationError("登録名を入力してください");
  if (name.length > 30 || /["\\\n]/.test(name))
    throw new OperationError('登録名は30文字までで、「"」「\\」と改行は使えません');
  if (value.length < SECRET_MIN_LENGTH)
    throw new OperationError(`機密値は${SECRET_MIN_LENGTH}文字以上で登録してください`);
  if (/\s/.test(value)) throw new OperationError("機密値に空白や改行は含められません");
  const db = ctx.db;
  const hash = digest(salt(db), value);
  if (one(db, "SELECT id FROM secrets WHERE hash = ?", hash))
    throw new OperationError("この値はすでに登録しています", 409);
  const id = newId("sec");
  run(
    db,
    "INSERT INTO secrets (id, name, hash, length, head, tail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    id,
    name,
    hash,
    value.length,
    value.slice(0, 2),
    value.slice(-2),
    now(),
  );
  installMasker(store);
  const masked = maskEverywhere(store, ctx.dataDir);
  addHistory(ctx, {
    kind: "data_secret_registered",
    summary: `機密値「${name}」を登録し、保存済みの記録${masked.records}件・ファイル${masked.files}個・バックアップ${masked.backups}件から伏せました`,
    actorId: ceoId(ctx),
    device: ctx.device ?? null,
    data: { id, name, ...masked },
  });
  ctx.bus.emit({ topic: "data" });
  const item = secretsOf(db).find((s) => s.id === id) as SecretItem;
  return { item, masked };
}

/** 登録を消す。すでに伏せたものは元に戻らない */
export function deleteSecret(ctx: Ctx, store: Store, id: string) {
  const s = one<SecretRow>(ctx.db, "SELECT * FROM secrets WHERE id = ?", id);
  if (!s) throw new OperationError("登録した機密値が見つかりません", 404);
  run(ctx.db, "DELETE FROM secrets WHERE id = ?", id);
  installMasker(store);
  addHistory(ctx, {
    kind: "data_secret_deleted",
    summary: `機密値「${s.name}」の登録を削除しました（伏せた記録は元に戻りません）`,
    actorId: ceoId(ctx),
    device: ctx.device ?? null,
  });
  ctx.bus.emit({ topic: "data" });
}

/** 保存データに付けた関数で、文字列を伏せる（実行管理の外からも使える） */
export function maskText(db: DatabaseSync, text: string): string {
  return (db.prepare("SELECT aidc_mask(?) AS v").get(text) as { v: string }).v;
}

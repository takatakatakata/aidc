// 接続（要件定義書 Q112「接続（外部ツールの操作）」）。初版は GitHub の接続を1つ持つ。
// 認証情報（トークン）は保存データに置かず、保存庫（Mac のキーチェーンで暗号化したもの。SecretVault）に置く。
// ここでは保存データにある設定（リポジトリごとの段階の上限・リリースの扱い・回数の上限）と確かめた結果を扱う。

import type { DatabaseSync } from "node:sqlite";
import {
  type Capability,
  type ConnectionLimits,
  GITHUB_LEVELS,
  type GithubLevel,
  type GithubRepoSetting,
  type GithubStatus,
  githubCapability,
  isGithubLevel,
  isRepoName,
  splitGithubCapability,
} from "@aidc/shared";
import { settingValue } from "./setting-values.ts";
import { one } from "./util.ts";

/** 認証情報の保存庫。AIDC のメインが Electron の safeStorage（キーチェーン）で用意する。試験では memoryVault */
export interface SecretVault {
  /** 使えるか（使えなければ登録させない） */
  available(): boolean;
  get(key: string): string | undefined;
  set(key: string, value: string): void;
  delete(key: string): void;
}

/** 試験用の保存庫（プロセスの中だけ） */
export function memoryVault(): SecretVault {
  const m = new Map<string, string>();
  return {
    available: () => true,
    get: (k) => m.get(k),
    set: (k, v) => void m.set(k, v),
    delete: (k) => void m.delete(k),
  };
}

/** 回数の上限の既定（接続ごとに設定で変えられる。Q113） */
export const SAFETY_LIMITS = { tagsPerDay: 3, writesPerHour: 30 } as const;

export const GITHUB_ID = "github";
/** 保存庫での GitHub のトークンの名前 */
export const GITHUB_TOKEN_KEY = "connection.github.token";

export interface GithubConfig {
  repos: GithubRepoSetting[];
  limits: ConnectionLimits;
}

interface Row {
  config: string;
  status: string;
  token_hint: string;
  version: number;
}

const levelIndex = (l: GithubLevel) => GITHUB_LEVELS.indexOf(l);
export const minLevel = (a: GithubLevel, b: GithubLevel): GithubLevel => (levelIndex(a) <= levelIndex(b) ? a : b);
export const atLeast = (l: GithubLevel | undefined, need: GithubLevel) =>
  l !== undefined && levelIndex(l) >= levelIndex(need);

const posInt = (v: unknown, fallback: number, max: number) =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max ? v : fallback;

/** 保存した設定を読む（形の崩れたものは除く） */
export function normalizeConfig(v: unknown): GithubConfig {
  const o = (v && typeof v === "object" ? v : {}) as { repos?: unknown; limits?: Partial<ConnectionLimits> };
  const seen = new Set<string>();
  const repos = (Array.isArray(o.repos) ? o.repos : []).flatMap((r): GithubRepoSetting[] => {
    const x = (r ?? {}) as Partial<GithubRepoSetting>;
    if (!isRepoName(x.repo) || !isGithubLevel(x.max)) return [];
    const repo = x.repo.toLowerCase();
    if (seen.has(repo)) return [];
    seen.add(repo);
    return [{ repo, max: x.max, release: x.release === "auto" ? "auto" : "approve" }];
  });
  return {
    repos,
    limits: {
      tagsPerDay: posInt(o.limits?.tagsPerDay, SAFETY_LIMITS.tagsPerDay, 100),
      writesPerHour: posInt(o.limits?.writesPerHour, SAFETY_LIMITS.writesPerHour, 1000),
    },
  };
}

function row(db: DatabaseSync): Row | undefined {
  return one<Row>(db, "SELECT config, status, token_hint, version FROM connections WHERE id = ?", GITHUB_ID);
}

/** GitHub の接続（登録していなければ undefined） */
export function githubConnection(
  db: DatabaseSync,
): (GithubConfig & { status: GithubStatus; tokenHint: string; version: number }) | undefined {
  const r = row(db);
  if (!r) return undefined;
  let status: GithubStatus = {};
  try {
    status = JSON.parse(r.status) as GithubStatus;
  } catch {}
  let config: unknown = {};
  try {
    config = JSON.parse(r.config);
  } catch {}
  return { ...normalizeConfig(config), status, tokenHint: r.token_hint, version: r.version };
}

/** リポジトリの設定（登録していなければ undefined） */
export function repoSetting(db: DatabaseSync, repo: string): GithubRepoSetting | undefined {
  return githubConnection(db)?.repos.find((r) => r.repo === repo.toLowerCase());
}

/**
 * GitHub をアプリ全体で使わせるか（設定 › アクセス権限の「アプリ全体で使える操作」。Q112）。
 * 外すとトークンと設定は残したまま、GitHub の操作をすべて止める
 */
export function githubEnabled(db: DatabaseSync): boolean {
  return settingValue(db, "access.capabilities").split(",").includes("github");
}

/**
 * 接続の権限を、設定 › アクセス権限の GitHub の設定（使わせるか、リポジトリごとの上限）と外部への送信のスイッチで抑える。
 * 使えなければ undefined。mode が read（読むだけにする）なら「読む」に下げ、none（すべて止める）なら使わせない（Q114）
 */
export function capGithub(db: DatabaseSync, c: Capability, mode: "all" | "read" | "none"): Capability | undefined {
  const g = splitGithubCapability(c);
  if (!g || mode === "none" || !githubEnabled(db)) return undefined;
  const setting = repoSetting(db, g.repo);
  if (!setting) return undefined;
  const level = minLevel(minLevel(g.level, setting.max), mode === "read" ? "read" : "release");
  return githubCapability(g.repo, level);
}

/** 権限の一覧から、リポジトリごとの一番高い段階を取り出す（実行に渡す道具を決める） */
export function githubLevels(caps: Capability[]): Record<string, GithubLevel> {
  const out: Record<string, GithubLevel> = {};
  for (const c of caps) {
    const g = splitGithubCapability(c);
    if (!g) continue;
    const cur = out[g.repo];
    if (!cur || levelIndex(g.level) > levelIndex(cur)) out[g.repo] = g.level;
  }
  return out;
}

/** 回数の上限に使う、接続の操作の件数（ok のものだけ） */
export function opCount(db: DatabaseSync, ops: string[], sinceIso: string): number {
  return (
    one<{ n: number }>(
      db,
      `SELECT count(*) AS n FROM connection_ops WHERE kind = 'github' AND result = 'ok' AND created_at >= ?
        AND op IN (${ops.map(() => "?").join(", ")})`,
      sinceIso,
      ...ops,
    )?.n ?? 0
  );
}

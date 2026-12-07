import { join } from "node:path";

export interface PathInputs {
  isPackaged: boolean;
  /** app.getAppPath()。開発時は apps/desktop */
  appPath: string;
  /** app.getPath("userData") */
  userData: string;
  env: NodeJS.ProcessEnv;
}

/**
 * 利用者のデータ領域。アプリ本体とは分ける（要件定義書「配布と初回起動」）。
 * AIDC_DATA_DIR があればそれを使う（試験用）。開発中はリポジトリ直下の .aidc-dev を使う。
 */
export function resolveDataDir(p: PathInputs): string {
  if (p.env.AIDC_DATA_DIR) return p.env.AIDC_DATA_DIR;
  return p.isPackaged ? p.userData : join(p.appPath, "..", "..", ".aidc-dev");
}

/** AIの接続方式。開発中は試験用の応答を、配布版では Claude Code を既定にする */
export function resolveAgentMode(p: Pick<PathInputs, "isPackaged" | "env">): "replay" | "claude-code" {
  const v = p.env.AIDC_AGENT;
  if (v === "replay" || v === "claude-code") return v;
  return p.isPackaged ? "claude-code" : "replay";
}

/** 画面から中継してよいAPIのパスか */
export function isAllowedApiPath(path: unknown): path is string {
  return typeof path === "string" && /^\/api\/[A-Za-z0-9\-_/?=&.%]*$/.test(path) && !path.includes("..");
}

import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

export interface LocateInputs {
  env: NodeJS.ProcessEnv;
  home: string;
  /** 実行できるファイルか（試験で差し替える） */
  isExecutable: (path: string) => boolean;
}

const defaultIsExecutable = (path: string) => {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/**
 * Claude Code のコマンドの場所を探す。
 * Finder から開いたアプリは PATH が短く（/usr/bin など）、公式の手順で入れた場所が含まれないため、
 * PATH に加えて公式の手順で入る場所も探す。
 *  - ネイティブのインストーラー：~/.local/bin/claude
 *  - Homebrew：/opt/homebrew/bin/claude（Apple シリコン）、/usr/local/bin/claude（Intel）
 * AIDC_CLAUDE_PATH があればそれを優先する。
 */
export function locateClaude(
  inputs: LocateInputs = { env: process.env, home: homedir(), isExecutable: defaultIsExecutable },
): string | undefined {
  const { env, home, isExecutable } = inputs;
  if (env.AIDC_CLAUDE_PATH) return isExecutable(env.AIDC_CLAUDE_PATH) ? env.AIDC_CLAUDE_PATH : undefined;
  const fromPath = (env.PATH ?? "").split(delimiter).filter(Boolean);
  const known = [join(home, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"];
  for (const dir of [...fromPath, ...known]) {
    const candidate = join(dir, "claude");
    if (isExecutable(candidate)) return candidate;
  }
  return undefined;
}

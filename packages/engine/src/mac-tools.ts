import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";

// この Mac に入っている道具（M15 段階B）。
// Finder から開いたアプリは PATH が短く（/usr/bin など）、Homebrew や Volta・nvm で入れた道具が見えない。
// 利用者のシェルが使う PATH を読み、社員のコマンドと、CEO が道具を入れたあとの確かめに使う。

/** よくある置き場所（シェルの設定に書かれていなくても探す） */
const KNOWN_DIRS = (home: string) => [
  "/opt/homebrew/bin",
  "/opt/homebrew/sbin",
  "/usr/local/bin",
  "/usr/local/go/bin",
  join(home, ".local", "bin"),
  join(home, ".cargo", "bin"),
  join(home, ".volta", "bin"),
  join(home, ".bun", "bin"),
  join(home, ".deno", "bin"),
];

const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};
const isExecutable = (p: string) => {
  try {
    accessSync(p, constants.X_OK);
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

const MARK = "__AIDC_PATH__";

/**
 * 引き継がない環境の値。AIDC を Volta の node・pnpm から起動すると目印が付き、その中で動かした Volta の道具が
 * 「Node is not available」で止まる（undefined は、起動するときに渡さないことを表す）
 */
export const CLEAN_ENV = { _VOLTA_TOOL_RECURSION: undefined };

/** 利用者のシェルを対話の形で起動し、PATH だけを読む（設定の書き方は問わない。読めなければ空） */
function shellPath(): Promise<string> {
  const shell = userInfo().shell || "/bin/zsh";
  if (!/\/(zsh|bash)$/.test(shell)) return Promise.resolve("");
  return new Promise((done) => {
    const child = execFile(
      shell,
      ["-ilc", `printf '${MARK}%s${MARK}' "$PATH"`],
      { cwd: homedir(), timeout: 5_000, killSignal: "SIGKILL", env: { ...process.env, ...CLEAN_ENV, TERM: "dumb" } },
      (_e, stdout) => done(stdout.split(MARK)[1] ?? ""),
    );
    child.stdin?.end();
  });
}

/** 場所の並びをまとめる（重なり・相対の場所・無い場所を除く） */
export function mergePath(parts: string[], exists: (p: string) => boolean = isDir): string {
  const all = parts.flatMap((p) => p.split(delimiter)).map((p) => p.replace(/(.)\/+$/, "$1"));
  return [...new Set(all)].filter((p) => isAbsolute(p) && exists(p)).join(delimiter);
}

const CACHE_MS = 60_000;
let cached: { at: number; path: Promise<string> } | undefined;

/** 社員のコマンドに渡す PATH。fresh は、CEO が道具を入れた直後など、読み直すとき */
export function userPath(fresh = false): Promise<string> {
  if (!fresh && cached && Date.now() - cached.at < CACHE_MS) return cached.path;
  const path = shellPath().then((p) => mergePath([p, process.env.PATH ?? "", ...KNOWN_DIRS(homedir())]));
  cached = { at: Date.now(), path };
  return path;
}

/**
 * 入ったかを確かめるコマンドの一覧。AIDC が動かすのはここに書いたものだけで、AIの書いたコマンドは動かさない。
 * ここに無い道具は、実行ファイルがあるかだけを見る（動かさない）
 */
const VERSION_ARGS: Record<string, string[]> = {
  node: ["--version"],
  npm: ["--version"],
  pnpm: ["--version"],
  yarn: ["--version"],
  bun: ["--version"],
  deno: ["--version"],
  python3: ["--version"],
  uv: ["--version"],
  poetry: ["--version"],
  go: ["version"],
  java: ["-version"],
  javac: ["-version"],
  mvn: ["--version"],
  gradle: ["--version"],
  ruby: ["--version"],
  bundle: ["--version"],
  rustc: ["--version"],
  cargo: ["--version"],
  php: ["--version"],
  composer: ["--version"],
  dotnet: ["--version"],
  swift: ["--version"],
  xcodebuild: ["-version"],
  ffmpeg: ["-version"],
  git: ["--version"],
};

export const TOOL_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,39}$/;

export interface ToolCheck {
  found: boolean;
  /** 実行ファイルの場所 */
  path?: string;
  /** 版の表示（一覧にある道具だけ） */
  version?: string;
  /** 見つからない・動かないとき、CEO に示す説明 */
  problem?: string;
}

/** 道具が入っているかを確かめる */
export async function checkTool(command: string, path?: string): Promise<ToolCheck> {
  if (!TOOL_NAME.test(command)) return { found: false, problem: "コマンドの名前が正しくありません" };
  const dirs = (path ?? (await userPath(true))).split(delimiter).filter(Boolean);
  const file = dirs.map((d) => join(d, command)).find(isExecutable);
  if (!file)
    return {
      found: false,
      problem: `「${command}」が見つかりません（あなたのシェルの PATH と、Homebrew などのよくある置き場所を探しました）。入れ終わっているか、新しいターミナルで「${command}」が動くかを確かめてから、もう一度押してください。`,
    };
  const args = Object.hasOwn(VERSION_ARGS, command) ? VERSION_ARGS[command] : undefined;
  if (!args) return { found: true, path: file };
  return new Promise((done) => {
    const child = execFile(
      file,
      args,
      {
        cwd: tmpdir(),
        timeout: 20_000,
        killSignal: "SIGKILL",
        env: { ...process.env, ...CLEAN_ENV, PATH: dirs.join(delimiter) },
      },
      (e, stdout, stderr) => {
        const first = `${stdout}\n${stderr}`
          .split("\n")
          .map((l) => l.trim())
          .find(Boolean)
          ?.slice(0, 200);
        // macOS には、中身の無い案内用のコマンドがある（/usr/bin/java など）。動かして失敗したら、入っていない扱いにする
        if (e)
          done({ found: false, path: file, problem: `「${command}」はありますが動きません：${first ?? e.message}` });
        else done({ found: true, path: file, ...(first && { version: first }) });
      },
    );
    child.stdin?.end();
  });
}

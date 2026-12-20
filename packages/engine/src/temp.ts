import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// 一時フォルダ（Q124、v0.113）。サンドボックス「広い」では社員のコマンドが Mac の一時フォルダに書けるため、
// AIDC 自身の一時ファイル（GitHub への送信の準備、ブラウザでの確認の Chrome、動かしてみる、iOS での確認、アップデートの展開）は
// その中の AIDC 専用のフォルダにまとめ、そこは社員に書かせない

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

/** AIDC 自身の一時ファイルを置くフォルダ（なければ作る。macOS は古い一時ファイルを消すため、使うたびに確かめる） */
export function ownTmpDir(): string {
  const d = join(real(tmpdir()), "aidc-own");
  mkdirSync(d, { recursive: true, mode: 0o700 });
  return d;
}

/** AIDC 専用のフォルダの中に、使い捨てのフォルダを作る */
export const ownTmp = (prefix: string): string => mkdtempSync(join(ownTmpDir(), prefix));

let mac: string | undefined;
/**
 * Mac の決まった一時フォルダ（getconf DARWIN_USER_TEMP_DIR）。Claude Code はサンドボックスの中の TMPDIR を別の場所に向けるが、
 * Godot などはそれを見ずにここへ書く（技術検証 M19 t2）。取れなければ AIDC の一時フォルダ
 */
export function macTempDir(): string {
  if (mac) return mac;
  let d = "";
  try {
    d = execFileSync("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"], { encoding: "utf8", timeout: 5000 }).trim();
  } catch {}
  mac = real(d || tmpdir()).replace(/\/$/, "");
  return mac;
}

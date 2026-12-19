import { mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// 試験の一時フォルダ：試験が作る一時ファイル（os.tmpdir() の下）を、試験ごとの1つのフォルダにまとめ、終わったら消す。
// 単体試験（vitest）と画面の試験（Playwright）の globalSetup から使う。TMPDIR を替えると、あとから起動する
// 試験の実行・Electron のアプリ・コマンドも同じフォルダを使う。止められて消せなかったものは、次の試験で1日たったら消す

const PREFIX = "aidc-test-";
const DAY = 24 * 60 * 60 * 1000;

export default function setup() {
  const base = realpathSync(tmpdir());
  for (const name of readdirSync(base)) {
    if (!name.startsWith(PREFIX)) continue;
    const p = join(base, name);
    try {
      if (Date.now() - statSync(p).mtimeMs > DAY) rmSync(p, { recursive: true, force: true });
    } catch {
      // ほかの試験が消した
    }
  }
  const dir = mkdtempSync(join(base, PREFIX));
  const before = process.env.TMPDIR;
  process.env.TMPDIR = dir;
  return () => {
    process.env.TMPDIR = before;
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
}

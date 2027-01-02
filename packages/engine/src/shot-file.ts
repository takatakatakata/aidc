import { existsSync, lstatSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { CACHE_DIR } from "./devenv.ts";

const inside = (root: string, p: string) => {
  const r = relative(root, p);
  return r === "" || (!r.startsWith("..") && !isAbsolute(r));
};

/**
 * 画面の写しを書く場所。AIDC は sandbox の外で書くため、社員が置いたリンクをたどって
 * 作業フォルダの外に書かないことを確かめる
 */
export function shotFile(root: string, dir: string, name: string): { path: string; rel: string } {
  const real = realpathSync(root);
  const outside = new Error(`${dir}/ が作業フォルダの外を指しているため、スクリーンショットを置けません`);
  // 1段ずつ作って確かめる（途中のフォルダがリンクで外を指していたら、その先に何も作らない）
  let at = real;
  for (const part of dir.split("/")) {
    const next = join(at, part);
    if (!lstatSync(next, { throwIfNoEntry: false })) mkdirSync(next);
    try {
      at = realpathSync(next);
    } catch {
      throw outside;
    }
    if (!inside(real, at)) throw outside;
  }
  const path = join(at, name);
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw outside;
  // 一時ファイルの置き場は、作業フォルダが git のリポジトリでも commit されないようにする（commandEnv と同じ）
  const ignore = join(real, CACHE_DIR, ".gitignore");
  if (dir.startsWith(`${CACHE_DIR}/`) && !existsSync(ignore)) writeFileSync(ignore, "*\n");
  return { path, rel: `${dir}/${name}` };
}

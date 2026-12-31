// 書き込み先（要件 Q045・Q115、開発計画 M13 段階C）。メンバーの実行に渡す場所と、Bash に書かせない場所を決める。
// ファイルの道具は許可の決まり（場所ごとの Edit(…)）で止め、sandbox の中の Bash は場所の外にあるものを並べて止める
// （「作業フォルダを禁止して場所だけ許す」は sandbox ではできないため。技術検証 c-area）。

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { concurrentWith, parseArea } from "@aidc/shared";
import { CACHE_DIR } from "./devenv.ts";
import { parseDeps } from "./queries.ts";
import { all, one } from "./util.ts";

/** ステップの書き込み先と、同時に進みうるまだ終わっていないほかのステップの場所（どちらも作業フォルダからの相対） */
export function stepArea(db: DatabaseSync, stepId: string): { paths: string[]; others: string[] } {
  const s = one<{ seq: number; plan_id: string; area: string }>(
    db,
    "SELECT seq, plan_id, area FROM plan_steps WHERE id = ?",
    stepId,
  );
  if (!s) return { paths: [], others: [] };
  const read = (v: string, seq: number) => {
    const p = parseArea(v, seq);
    return "error" in p ? [] : p.paths;
  };
  const paths = read(s.area, s.seq);
  if (paths.length === 0) return { paths, others: [] };
  const steps = all<{ seq: number; depends_on: string; area: string; status: string }>(
    db,
    "SELECT seq, depends_on, area, status FROM plan_steps WHERE plan_id = ? ORDER BY seq",
    s.plan_id,
  );
  const flow = steps.map((x) => ({ seq: x.seq, after: parseDeps(x.depends_on) }));
  const others = concurrentWith(s.seq, flow).flatMap((n) => {
    const x = steps.find((y) => y.seq === n);
    return x && x.status !== "done" ? read(x.area, x.seq) : [];
  });
  return { paths, others };
}

/**
 * 書き込み先に、AIDC が決めた一時的な置き場（npm などの取り置き・確認用のもの・スクリーンショット）を足す。
 * 指示文はここを使うよう伝えるため、足さないと、書き込み先を絞ったステップでライブラリを入れられずに止まる（M25 の F5）
 */
export const areaWithCache = (paths: string[]) => [...new Set([...paths, `${CACHE_DIR}/`])];

/**
 * 作業フォルダの中で、書き込み先の外にあるもの（いまあるもの）の相対パス。場所に向かう途中のフォルダは中を見る。
 * .git は commit のために除く（コードの仕事は作業場所を分けて守る）
 */
export function outsideEntries(cwd: string, paths: string[], dir = ""): string[] {
  const inArea = (rel: string) =>
    paths.some((p) => rel === p.replace(/\/$/, "") || rel.startsWith(p.endsWith("/") ? p : `${p}/`));
  const onTheWay = (rel: string) => paths.some((p) => p.startsWith(`${rel}/`));
  const here = join(cwd, dir);
  if (!existsSync(here)) return [];
  const out: string[] = [];
  for (const e of readdirSync(here, { withFileTypes: true })) {
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (rel === ".git") continue;
    if (inArea(rel)) continue;
    if (e.isDirectory() && onTheWay(rel)) out.push(...outsideEntries(cwd, paths, rel));
    else out.push(rel);
  }
  return out;
}

/** 道具がコマンドの実行中に作るフォルダ（ライブラリ・一時ファイル）。成果ではないため、部長のコマンドにも書かせる */
const TOOL_DIRS = new Set([
  CACHE_DIR,
  "node_modules",
  ".venv",
  ".expo",
  ".next",
  ".vite",
  ".turbo",
  ".gradle",
  "target",
  "__pycache__",
  ".pytest_cache",
]);
const MAX_ENTRIES = 1_000;
/** ライブラリを入れる場所の目印になるファイル */
const MANIFESTS = new Set([
  "package.json",
  "pyproject.toml",
  "requirements.txt",
  "go.mod",
  "Cargo.toml",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "Gemfile",
]);

/**
 * 部長のコマンドに書かせないもの（作業フォルダにいまある成果。Q120）の相対パス。部長はコマンドを確かめるためだけに使い、
 * 直しはメンバーに差し戻す。ライブラリと一時ファイルのフォルダだけを除き、それらを置く場所（アプリのフォルダ）は中のものを1つずつ並べる。
 * .git も止める（commit や、過去の版への書き戻しをさせない）。新しく作るファイルまでは止められない
 */
export function resultEntries(cwd: string): string[] {
  const list = (dir: string) => {
    try {
      return readdirSync(join(cwd, dir), { withFileTypes: true });
    } catch {
      return [];
    }
  };
  // 中にライブラリを置く場所があれば、並べたもの（すべて止めるもの）。なければ undefined（フォルダごと止める）
  const walk = (dir: string, depth: number): string[] | undefined => {
    const entries = list(dir);
    let open = entries.some((e) => (e.isDirectory() ? TOOL_DIRS.has(e.name) : MANIFESTS.has(e.name)));
    const out: string[] = [];
    for (const e of entries) {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory() && TOOL_DIRS.has(e.name)) continue;
      const inner = e.isDirectory() && e.name !== ".git" && depth < 6 ? walk(rel, depth + 1) : undefined;
      if (inner) {
        open = true;
        out.push(...inner);
      } else out.push(rel);
    }
    return open ? out : undefined;
  };
  const out = walk("", 0);
  // 並べるものが多すぎるとき（起動の引数の長さに上限がある）は、成果を守るほうを優先し、上の階層ごと止める
  if (out && out.length <= MAX_ENTRIES) return out;
  return list("").flatMap((e) => (e.isDirectory() && TOOL_DIRS.has(e.name) ? [] : [e.name]));
}

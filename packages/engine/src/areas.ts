// 書いてよい場所（要件 Q045・Q115、開発計画 M13 段階C）。メンバーの実行に渡す場所と、Bash に書かせない場所を決める。
// ファイルの道具は許可の決まり（場所ごとの Edit(…)）で止め、sandbox の中の Bash は場所の外にあるものを並べて止める
// （「作業フォルダを禁止して場所だけ許す」は sandbox ではできないため。技術検証 c-area）。

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { concurrentWith, parseArea } from "@aidc/shared";
import { parseDeps } from "./queries.ts";
import { all, one } from "./util.ts";

/** ステップの書いてよい場所と、同時に進みうるまだ終わっていないほかのステップの場所（どちらも作業フォルダからの相対） */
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
 * 作業フォルダの中で、書いてよい場所の外にあるもの（いまあるもの）の相対パス。場所に向かう途中のフォルダは中を見る。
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

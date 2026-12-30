// コードの仕事の作業場所（開発計画 M13 段階C、判断記録「コードの作業場所の作り方」）。
// 専用フォルダが git のリポジトリで、同時に進みうるステップは、専用フォルダの写し（git clone --local）の
// 作業用ブランチで作業する。写しは専用フォルダの .aidc/work/<ステップ> に置き（部長が Read で読めるように）、
// ステップを先に終えるステップとする統合のステップを始めるときに、AIDC がブランチを取り込む。
// 利用者の git の設定は変えない（作者は写しの中だけに設定し、AIDC 自身の commit は環境変数で作者を渡す）。
// AIDC が commit するのは社員の変更だけ（CEOの決定。判断記録「作業場所を分けるときの commit」）。専用フォルダで作業する
// メンバーの実行の前後で変わったファイルを社員の名前で commit し、もとから commit されていなかった利用者の変更は
// commit せず、写しにも入れない。

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { concurrentWith, stepList } from "@aidc/shared";
import { type Ctx, workspaceDir } from "./ops.ts";
import { parseDeps } from "./queries.ts";
import { all, one, run } from "./util.ts";

/** 作業場所を置く場所（専用フォルダからの相対） */
export const WORK_DIR = ".aidc/work";
/** AIDC 自身の commit の作者（個人を指さないアドレス。.invalid は使われないことが決まっている名前） */
const AIDC_ID = { name: "AIDC", email: "aidc@aidc.invalid" };

export class GitError extends Error {}

type Who = { name: string; email: string };

function git(cwd: string, args: string[], who?: Who, env?: Record<string, string>): string {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 120_000,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        ...(who && {
          GIT_AUTHOR_NAME: who.name,
          GIT_AUTHOR_EMAIL: who.email,
          GIT_COMMITTER_NAME: who.name,
          GIT_COMMITTER_EMAIL: who.email,
        }),
        ...env,
      },
    });
  } catch (e) {
    const err = e as { stderr?: string; message: string };
    throw new GitError((err.stderr || err.message).trim().split("\n").slice(0, 3).join(" "));
  }
}

const ok = (cwd: string, args: string[]) => {
  try {
    git(cwd, args);
    return true;
  } catch {
    return false;
  }
};

/** git のリポジトリか（専用フォルダの直下に .git がある） */
export const isRepo = (dir: string) => existsSync(join(dir, ".git"));

/** 社員の commit の作者（名前と、個人を指さないアドレス） */
export const memberIdentity = (e: { name: string; handle: string }): Who => ({
  name: e.name,
  email: `${e.handle}@aidc.invalid`,
});

/**
 * メンバーの実行に渡す git の作者（環境変数）。専用フォルダで順に進むステップでも、メンバーの commit が
 * このPCの利用者の名前にならないようにする（利用者の git の設定は変えない。M13 段階C）
 */
export function identityEnv(e: { name: string; handle: string }): Record<string, string> {
  const who = memberIdentity(e);
  return {
    GIT_AUTHOR_NAME: who.name,
    GIT_AUTHOR_EMAIL: who.email,
    GIT_COMMITTER_NAME: who.name,
    GIT_COMMITTER_EMAIL: who.email,
  };
}

/** .aidc/ を git に含めない（リポジトリの .gitignore は変えず、手元だけの除外に足す） */
function excludeAidc(dir: string) {
  const file = join(resolve(dir, git(dir, ["rev-parse", "--git-dir"]).trim()), "info", "exclude");
  mkdirSync(dirname(file), { recursive: true });
  const cur = existsSync(file) ? readFileSync(file, "utf8") : "";
  // 社員の道具が作るライブラリと一時ファイル（M15）も、社員の変更として commit しない
  const add = ["/.aidc/", "/.aidc-cache/", "node_modules/", ".venv/", "__pycache__/"].filter(
    (x) => !cur.split("\n").includes(x),
  );
  if (add.length) appendFileSync(file, `${cur && !cur.endsWith("\n") ? "\n" : ""}${add.join("\n")}\n`);
}

/** 取り込みの途中でぶつかったままのファイル */
const unmerged = (dir: string) => git(dir, ["diff", "--name-only", "--diff-filter=U"]).split("\n").filter(Boolean);

/**
 * まだ commit されていない変更をまとめて commit する。ぶつかったまま直していないファイルがあれば commit しない。
 * who を省くと、その場所の git の設定（写しに設定した社員）を使う
 */
export function commitPending(dir: string, message: string, who?: Who): { committed: boolean; unmerged: string[] } {
  const u = unmerged(dir);
  if (u.length) return { committed: false, unmerged: u };
  if (!git(dir, ["status", "--porcelain"]).trim()) return { committed: false, unmerged: [] };
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "--no-verify", "-q", "-m", message], who);
  return { committed: true, unmerged: [] };
}

/** commit されていない変更があるファイル（.aidc/ は除く）と、その中身の印（消したファイルは "-"） */
function dirtyState(dir: string): Record<string, string> {
  const out = git(dir, ["status", "--porcelain", "-z", "--untracked-files=all"]).split("\0");
  const paths: string[] = [];
  for (let i = 0; i < out.length; i++) {
    const e = out[i] ?? "";
    if (e.length < 4) continue;
    paths.push(e.slice(3));
    if (e[0] === "R" || e[0] === "C") i++; // 名前を変えたときは、次の項目が元の名前
  }
  const state: Record<string, string> = {};
  const live = paths.filter((p) => !p.startsWith(".aidc/") && existsSync(join(dir, p)));
  const hashes = live.length
    ? git(dir, ["hash-object", "--", ...live])
        .trim()
        .split("\n")
    : [];
  for (const p of paths) if (!p.startsWith(".aidc/")) state[p] = "-";
  live.forEach((p, i) => {
    state[p] = hashes[i] ?? "?";
  });
  return state;
}

const SNAP_DIR = ".aidc/snap";

/**
 * 専用フォルダで作業するメンバーの実行の前に、commit されていない変更（利用者の変更）を控える。
 * 再起動して同じ依頼をやり直すときは、最初に控えたものを使う（途中までの社員の変更を利用者の変更と見なさないため）
 */
export function snapshotMain(main: string, taskId: string) {
  if (!isRepo(main)) return;
  const file = join(main, SNAP_DIR, `${taskId}.json`);
  if (existsSync(file)) return;
  excludeAidc(main);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(dirtyState(main)));
}

/**
 * 専用フォルダで作業したメンバーの実行のあと、実行の前後で変わったファイルを社員の名前で commit する。
 * 利用者の変更は commit しない（別の索引で commit し、利用者が git add したものにも触れない）。
 * 利用者が変えていたファイルを社員も変えていたら、どちらの変更か分けられないため commit せずに返す
 */
export function commitMemberChanges(
  main: string,
  taskId: string,
  step: { seq: number; title: string },
  who: Who,
): { committed: string[]; skipped: string[] } {
  const none = { committed: [] as string[], skipped: [] as string[] };
  const file = join(main, SNAP_DIR, `${taskId}.json`);
  if (!isRepo(main) || !existsSync(file)) return none;
  // 取り込みのぶつかりを直している途中なら、終わるまで commit しない（同じ依頼のやり直しで続ける）
  if (unmerged(main).length) return none;
  const before = JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
  const now = dirtyState(main);
  const mine = Object.keys(now).filter((p) => before[p] === undefined);
  const skipped = Object.keys(now).filter((p) => before[p] !== undefined && before[p] !== now[p]);
  if (mine.length) {
    const gitDir = resolve(main, git(main, ["rev-parse", "--git-dir"]).trim());
    const index = { GIT_INDEX_FILE: join(gitDir, "aidc-index") };
    try {
      const head = ok(main, ["rev-parse", "--verify", "-q", "HEAD"]);
      git(main, head ? ["read-tree", "HEAD"] : ["read-tree", "--empty"], undefined, index);
      git(main, ["add", "-A", "--", ...mine], undefined, index);
      git(main, ["commit", "--no-verify", "-q", "-m", `ステップ${step.seq}「${step.title}」の変更`], who, index);
    } finally {
      rmSync(index.GIT_INDEX_FILE, { force: true });
    }
    // 利用者の索引も、commit したファイルだけ新しい状態に合わせる
    git(main, ["reset", "-q", "HEAD", "--", ...mine]);
  }
  rmSync(file, { force: true });
  return { committed: mine, skipped };
}

type StepRow = {
  id: string;
  plan_id: string;
  seq: number;
  title: string;
  depends_on: string;
  branch: string;
  workdir: string;
  status: string;
};
const STEP_COLS = "id, plan_id, seq, title, depends_on, branch, workdir, status";

const stepRow = (db: DatabaseSync, stepId: string) =>
  one<StepRow>(db, `SELECT ${STEP_COLS} FROM plan_steps WHERE id = ?`, stepId);

/** ステップの作業場所（分けていない・片付けたあとは undefined） */
export function stepWorkdir(db: DatabaseSync, main: string, stepId: string): string | undefined {
  const s = one<{ workdir: string }>(db, "SELECT workdir FROM plan_steps WHERE id = ?", stepId);
  if (!s?.workdir) return undefined;
  const dir = join(main, s.workdir);
  return existsSync(dir) ? dir : undefined;
}

/** 写しの変更を commit し、作業用ブランチを専用フォルダに取り込む（同じ名前のブランチは写しの状態に合わせる） */
export function collectStep(main: string, s: Pick<StepRow, "seq" | "title" | "branch" | "workdir">) {
  if (!s.branch || !s.workdir) return { unmerged: [] as string[] };
  const dir = join(main, s.workdir);
  if (!existsSync(dir)) return { unmerged: [] as string[] };
  const r = commitPending(dir, `ステップ${s.seq}「${s.title}」の変更（報告のときに残っていた変更を AIDC がまとめた）`);
  git(main, ["fetch", "-q", dir, `+refs/heads/${s.branch}:refs/heads/${s.branch}`]);
  return { unmerged: r.unmerged };
}

function newBranch(main: string, runSeq: number, seq: number) {
  const base = `aidc/${runSeq}-step${seq}`;
  let name = base;
  for (let n = 2; ok(main, ["show-ref", "--verify", "-q", `refs/heads/${name}`]); n++) name = `${base}-${n}`;
  return name;
}

export interface Prepared {
  /** メンバーを動かす場所 */
  cwd: string;
  /** メンバーへの依頼に添える文（作業場所と取り込みの結果） */
  note: string;
  /** 部屋に残す知らせ（取り込めなかったときなど） */
  notices: string[];
}

/**
 * ステップを始める前に、作業場所を用意し、先に終えたステップのブランチを取り込む。
 * 専用フォルダが git のリポジトリでなければ何もしない（これまでどおり専用フォルダで作業する）
 */
export function prepareStep(
  db: DatabaseSync,
  main: string,
  stepId: string,
  member: { name: string; handle: string },
): Prepared {
  const s = stepRow(db, stepId);
  const none = { cwd: main, note: "", notices: [] };
  if (!s || !isRepo(main)) return none;
  const steps = all<StepRow>(db, `SELECT ${STEP_COLS} FROM plan_steps WHERE plan_id = ? ORDER BY seq`, s.plan_id);
  const flow = steps.map((x) => ({ seq: x.seq, after: parseDeps(x.depends_on) }));
  const notes: string[] = [];
  const notices: string[] = [];
  let cwd = main;
  let own = s.workdir && existsSync(join(main, s.workdir)) ? join(main, s.workdir) : undefined;
  if (!own && concurrentWith(s.seq, flow).length > 0) {
    // 同時に進みうるステップは、専用フォルダの写しの作業用ブランチで作業する
    excludeAidc(main);
    if (!ok(main, ["rev-parse", "--verify", "-q", "HEAD"])) {
      git(main, ["commit", "--no-verify", "-q", "--allow-empty", "-m", "AIDC：作業を分ける前の最初の記録"], AIDC_ID);
    }
    // commit されていない変更は利用者のものとして残し、写しには入れない（社員の変更は実行のたびに commit している）
    const pending = Object.keys(dirtyState(main));
    if (pending.length && !steps.some((x) => x.workdir && x.id !== s.id)) {
      notices.push(
        `専用フォルダの commit されていない変更（${pending.slice(0, 5).join("、")}${pending.length > 5 ? ` ほか${pending.length - 5}件` : ""}）は、利用者の変更として残し、ステップごとの写しには入れていません。メンバーに使わせるときは commit してください`,
      );
    }
    const runSeq =
      one<{ seq: number }>(
        db,
        "SELECT r.seq FROM plans p JOIN project_runs r ON r.id = p.run_id WHERE p.id = ?",
        s.plan_id,
      )?.seq ?? 1;
    const branch = s.branch || newBranch(main, runSeq, s.seq);
    const workdir = `${WORK_DIR}/${s.id}`;
    const dir = join(main, workdir);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dirname(dir), { recursive: true });
    git(main, ["clone", "-q", "--local", main, dir]);
    if (ok(dir, ["show-ref", "--verify", "-q", `refs/remotes/origin/${branch}`])) {
      git(dir, ["checkout", "-q", "-b", branch, `origin/${branch}`]);
    } else {
      git(dir, ["checkout", "-q", "-b", branch]);
    }
    const who = memberIdentity(member);
    git(dir, ["config", "user.name", who.name]);
    git(dir, ["config", "user.email", who.email]);
    excludeAidc(dir);
    run(db, "UPDATE plan_steps SET branch = ?, workdir = ? WHERE id = ?", branch, workdir, s.id);
    s.branch = branch;
    s.workdir = workdir;
    own = dir;
  }
  if (own) {
    cwd = own;
    notes.push(
      `【作業場所】このステップは、ほかのステップと同時に進むため、専用フォルダの写しの作業用ブランチ ${s.branch} で作業します（いまのフォルダがその写しです）。同時に進むほかのステップの成果は、この写しには入っていません（あとの統合で取り込みます）。ほかのステップの成果を待ったり探したりせず、部長から渡された取り決めに沿って、書き込み先の中だけで作ります。変更は git commit で残します。報告のときに commit していない変更は、AIDC が commit します。`,
    );
  }
  // 先に終える必要があるステップのうち、作業場所を分けたもののブランチを取り込む
  const deps = parseDeps(s.depends_on)
    .map((n) => steps.find((x) => x.seq === n))
    .filter((x): x is StepRow => Boolean(x?.branch));
  if (deps.length) notes.push(...mergeInto(main, cwd, deps, notices));
  // 取り込み終えたステップの写しを片付ける（Unity では写し1つが 2GB を超える。M20 段階C）
  const runId = one<{ run_id: string }>(db, "SELECT run_id FROM plans WHERE id = ?", s.plan_id)?.run_id;
  if (runId) {
    const t = tidyWorkspaces(db, main, runId);
    if (t.removed.length)
      notices.push(
        `専用フォルダに取り込み終えたステップの作業フォルダ（コピー）を片付けました：${t.removed.map((n) => `ステップ${n}`).join("、")}`,
      );
  }
  return { cwd, note: notes.join("\n"), notices };
}

/** 作り直せるキャッシュのフォルダ（git が無視しているときだけ消す）。Unity と Godot */
const CACHE_DIRS = ["Library", "Temp", "Logs", "obj", ".godot"];

/**
 * 終わったステップの写しを片付ける。作業用ブランチが専用フォルダの今の状態に取り込まれていれば写しごと消し、
 * まだなら、作り直せるキャッシュ（Unity の Library など）だけを消して、成果のファイルは部長が読めるように残す。
 * 変更はその前に commit して専用フォルダへ渡すので、ブランチは残る
 */
export function tidyWorkspaces(
  db: DatabaseSync,
  main: string,
  runId: string,
): { removed: number[]; trimmed: number[] } {
  const removed: number[] = [];
  const trimmed: number[] = [];
  if (!isRepo(main)) return { removed, trimmed };
  const steps = all<StepRow>(
    db,
    `SELECT ${STEP_COLS.split(", ")
      .map((c) => `s.${c}`)
      .join(
        ", ",
      )} FROM plan_steps s JOIN plans p ON p.id = s.plan_id WHERE p.run_id = ? AND s.workdir != '' AND s.status = 'done'`,
    runId,
  );
  for (const s of steps) {
    const dir = join(main, s.workdir);
    try {
      if (!existsSync(dir)) {
        run(db, "UPDATE plan_steps SET workdir = '' WHERE id = ?", s.id);
        continue;
      }
      collectStep(main, s);
      if (!git(dir, ["status", "--porcelain"]).trim() && ok(main, ["merge-base", "--is-ancestor", s.branch, "HEAD"])) {
        rmSync(dir, { recursive: true, force: true });
        run(db, "UPDATE plan_steps SET workdir = '' WHERE id = ?", s.id);
        removed.push(s.seq);
        continue;
      }
      let cut = false;
      for (const c of CACHE_DIRS) {
        if (existsSync(join(dir, c)) && ok(dir, ["check-ignore", "-q", c])) {
          rmSync(join(dir, c), { recursive: true, force: true });
          cut = true;
        }
      }
      if (cut) trimmed.push(s.seq);
    } catch {
      // 取り込めないときは写しを残す（完了のときの片付けで、もう一度取り込む）
    }
  }
  return { removed, trimmed };
}

/** 作業場所（専用フォルダか写し）に、先に終えたステップのブランチを順に取り込む。ぶつかったら止めて直し方を返す */
function mergeInto(main: string, cwd: string, deps: StepRow[], notices: string[]): string[] {
  const inClone = cwd !== main;
  const merged: StepRow[] = [];
  // 前の取り込みが終わっていなければ、重ねて取り込まない（途中の直しを消さないため）
  if (ok(cwd, ["rev-parse", "-q", "--verify", "MERGE_HEAD"])) {
    const files = unmerged(cwd);
    return [
      `【前の取り込みが終わっていません】${files.length ? `ぶつかったファイル：${files.join("、")}。` : ""}直して git add と git commit で終えてから、次のブランチを git merge で取り込んでください：${deps.map((x) => (inClone ? `origin/${x.branch}` : x.branch)).join("、")}`,
    ];
  }
  for (const [i, d] of deps.entries()) {
    try {
      collectStep(main, d);
      let ref = d.branch;
      if (inClone) {
        git(cwd, ["fetch", "-q", "origin", `+refs/heads/${d.branch}:refs/remotes/origin/${d.branch}`]);
        ref = `origin/${d.branch}`;
      } else {
        // 利用者の commit されていない変更は commit しない。取り込むファイルと重なれば、上書きしないよう取り込まない
        const pending = Object.keys(dirtyState(main));
        const incoming = git(main, ["diff", "--name-only", `HEAD...${ref}`])
          .split("\n")
          .filter(Boolean);
        const clash = pending.filter((p) => incoming.includes(p));
        if (clash.length) {
          throw new GitError(
            `commit されていない変更があるファイル（${clash.join("、")}）をこのブランチも変えているため、上書きしないよう取り込みませんでした。CEOが commit するか元に戻してから続けます`,
          );
        }
      }
      if (ok(cwd, ["merge-base", "--is-ancestor", ref, "HEAD"])) continue;
      try {
        git(
          cwd,
          ["merge", "--no-ff", "--no-verify", "--no-edit", "-q", "-m", `ステップ${d.seq}「${d.title}」を取り込む`, ref],
          AIDC_ID,
        );
        merged.push(d);
      } catch (e) {
        const files = unmerged(cwd);
        if (files.length === 0) throw e;
        const rest = deps.slice(i + 1);
        return [
          ...mergedNote(merged),
          `【取り込みでぶつかったファイル】ステップ${d.seq}のブランチ ${d.branch} を取り込むと、次のファイルがぶつかりました：${files.join("、")}。ぶつかった箇所（<<<<<<< と >>>>>>> の印の間）を両方の変更を生かして直し、git add と git commit で取り込みを終えてください。`,
          ...(rest.length
            ? [
                `そのあと、残りのブランチを git merge で取り込んでください：${rest.map((x) => (inClone ? `origin/${x.branch}` : x.branch)).join("、")}`,
              ]
            : []),
        ];
      }
    } catch (e) {
      if (ok(cwd, ["rev-parse", "-q", "--verify", "MERGE_HEAD"])) ok(cwd, ["merge", "--abort"]);
      const why = e instanceof Error ? e.message : String(e);
      notices.push(`ステップ${d.seq}のブランチ ${d.branch} を取り込めませんでした：${why}`);
      return [
        ...mergedNote(merged),
        `【取り込めなかったブランチ】ステップ${d.seq}のブランチ ${d.branch} を取り込めませんでした（${why}）。作業を始める前に report_blocker で部長に知らせてください。`,
      ];
    }
  }
  return mergedNote(merged);
}

function mergedNote(merged: StepRow[]): string[] {
  if (merged.length === 0) return [];
  return [
    `【取り込んだブランチ】先に終えたステップの作業用ブランチを、この作業場所に取り込みました：${merged.map((d) => `ステップ${d.seq}「${d.title}」（${d.branch}）`).join("、")}。つないだときに食い違いがないかも確かめてください。`,
  ];
}

/** 回の作業場所を片付ける（変更はブランチとして専用フォルダに残す） */
export function cleanupWorkspaces(db: DatabaseSync, main: string, runId: string): string[] {
  const steps = all<StepRow>(
    db,
    `SELECT ${STEP_COLS.split(", ")
      .map((c) => `s.${c}`)
      .join(", ")} FROM plan_steps s JOIN plans p ON p.id = s.plan_id WHERE p.run_id = ? AND s.workdir != ''`,
    runId,
  );
  const problems: string[] = [];
  for (const s of steps) {
    try {
      collectStep(main, s);
    } catch (e) {
      problems.push(`ステップ${s.seq}（${s.branch}）：${e instanceof Error ? e.message : String(e)}`);
    }
    rmSync(join(main, s.workdir), { recursive: true, force: true });
    run(db, "UPDATE plan_steps SET workdir = '' WHERE id = ?", s.id);
  }
  const work = join(main, WORK_DIR);
  if (existsSync(work) && readdirSync(work).length === 0) rmSync(work, { recursive: true, force: true });
  return problems;
}

/** ステップが終わったときの片付け（専用フォルダが見つからないときなどは何もしない） */
export function tidyAfterDone(ctx: Ctx, runId: string) {
  try {
    tidyWorkspaces(ctx.db, workspaceDir(ctx, runId), runId);
  } catch {
    // 片付けは、次のステップの始めと完了のときにもう一度行う
  }
}

/** 道具を呼んだ社員の作業場所（メンバーのステップに写しがあればその写し、なければ専用フォルダ） */
export function callerDir(ctx: Ctx, caller: { runId: string; taskId?: string }, runId = caller.runId): string {
  const main = workspaceDir(ctx, runId);
  if (!caller.taskId) return main;
  const t = one<{ step_id: string }>(ctx.db, "SELECT step_id FROM tasks WHERE id = ?", caller.taskId);
  return (t && stepWorkdir(ctx.db, main, t.step_id)) ?? main;
}

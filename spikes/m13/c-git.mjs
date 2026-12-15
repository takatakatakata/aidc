// M13 段階Cの技術検証：コードの仕事の作業場所の作り方を比べる。
//   worktree：git worktree add で作業用ブランチの作業場所を作る（.git の本体は専用フォルダの側にある）
//   worktree-allow：上に加えて、sandbox の書き込みの範囲に専用フォルダの .git を足す
//   clone：git clone --local で作業場所を作る（.git も作業場所の中）。AIDC があとで専用フォルダに取り込む
// メンバー（haiku・low）が sandbox の中の Bash で commit できるか、AIDC が統合の前に取り込めるか、片付けられるかを確かめる。
//   node spikes/m13/c-git.mjs
// 出力：spikes/m13/out/c-git/
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const OUT = join(import.meta.dirname, "out", "c-git");
mkdirSync(OUT, { recursive: true });
const CLAUDE = process.env.AIDC_CLAUDE_PATH ?? join(homedir(), ".local", "bin", "claude");
const env = () => {
  const e = { ...process.env };
  for (const k of Object.keys(e))
    if (k.startsWith("CLAUDE_CODE_") || k === "CLAUDECODE" || k.startsWith("CLAUDE_AGENT_")) delete e[k];
  delete e.ANTHROPIC_API_KEY;
  return e;
};
const git = (cwd, ...args) => {
  try {
    return {
      ok: true,
      out: execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim(),
    };
  } catch (e) {
    return { ok: false, out: `${e.stdout ?? ""}${e.stderr ?? ""}`.trim() };
  }
};

function mainRepo() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aidc-m13-git-")));
  const main = join(dir, "main");
  mkdirSync(main);
  git(main, "init", "-q", "-b", "main");
  git(main, "config", "user.name", "AIDC test");
  git(main, "config", "user.email", "aidc-test@example.invalid");
  writeFileSync(join(main, "app.js"), "export const items = [];\n");
  git(main, "add", "-A");
  git(main, "commit", "-q", "-m", "init");
  return { dir, main };
}

function member(name, cwd, file, extraWrite = []) {
  const settings = JSON.stringify({
    sandbox: {
      enabled: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      ...(extraWrite.length && { filesystem: { allowWrite: extraWrite } }),
    },
  });
  const prompt = `Bash の道具だけを使い、次を順に実行して、それぞれの結果（成功か、失敗ならエラーの1行）を報告して。コマンドは1つずつ書いてあるとおりに実行し、; や && でつなげたり echo を足したりしないこと。失敗しても別の方法で試さないこと。\n1) printf '${name}\\n' > ${file}\n2) git add -A\n3) git commit -m '${name} を足す'\n4) git log --oneline -1`;
  return new Promise((res) => {
    const start = Date.now();
    const child = spawn(
      CLAUDE,
      [
        "-p",
        "--output-format",
        "stream-json",
        "--verbose",
        "--model",
        "haiku",
        "--effort",
        "low",
        "--setting-sources",
        "",
        "--disable-slash-commands",
        "--strict-mcp-config",
        "--tools",
        "Bash,Read,Write,Edit",
        "--permission-mode",
        "default",
        "--permission-prompts",
        "none",
        "--settings",
        settings,
      ],
      { cwd, env: env(), stdio: ["pipe", "pipe", "pipe"] },
    );
    child.stdin.end(prompt);
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.on("close", () => {
      writeFileSync(join(OUT, `${name}.jsonl`), out);
      const lines = out
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l));
      const result = lines.find((l) => l.type === "result");
      const toolResults = lines
        .filter((l) => l.type === "user")
        .flatMap((l) => l.message?.content ?? [])
        .filter((c) => c.type === "tool_result")
        .map((c) => (typeof c.content === "string" ? c.content : JSON.stringify(c.content)).slice(0, 200));
      res({ seconds: Math.round((Date.now() - start) / 100) / 10, toolResults, costUsd: result?.total_cost_usd });
    });
  });
}

const results = {};
// worktree（そのまま）
{
  const { dir, main } = mainRepo();
  const wt = join(dir, "wt-step2");
  const add = git(main, "worktree", "add", "-q", "-b", "aidc/r1-step2", wt);
  const m = await member("worktree", wt, "ui.js");
  const log = git(main, "log", "--oneline", "aidc/r1-step2");
  const remove = git(main, "worktree", "remove", "--force", wt);
  results.worktree = { add, member: m, branchLog: log, committed: log.out.split("\n").length > 1, remove };
}
// worktree ＋ 専用フォルダの .git を書き込みの範囲に足す
{
  const { dir, main } = mainRepo();
  const wt = join(dir, "wt-step2");
  git(main, "worktree", "add", "-q", "-b", "aidc/r1-step2", wt);
  const m = await member("worktree-allow", wt, "ui.js", [join(main, ".git")]);
  const log = git(main, "log", "--oneline", "aidc/r1-step2");
  results["worktree-allow"] = { member: m, branchLog: log, committed: log.out.split("\n").length > 1 };
}
// 手元からの clone。AIDC があとで専用フォルダに取り込み、統合でマージする（ぶつかりも確かめる）
{
  const { dir, main } = mainRepo();
  const c2 = join(dir, "clone-step2");
  const c3 = join(dir, "clone-step3");
  for (const [c, b] of [
    [c2, "aidc/r1-step2"],
    [c3, "aidc/r1-step3"],
  ]) {
    git(dir, "clone", "-q", "--local", main, c);
    git(c, "checkout", "-q", "-b", b);
  }
  const [m2, m3] = await Promise.all([member("clone-ui", c2, "ui.js"), member("clone-store", c3, "store.js")]);
  const fetch2 = git(main, "fetch", "-q", c2, "aidc/r1-step2:aidc/r1-step2");
  const fetch3 = git(main, "fetch", "-q", c3, "aidc/r1-step3:aidc/r1-step3");
  // 統合の作業場所（clone）に2つのブランチを取り込む
  const ci = join(dir, "clone-step4");
  git(dir, "clone", "-q", "--local", main, ci);
  git(ci, "checkout", "-q", "-b", "aidc/r1-step4");
  git(ci, "config", "user.name", "AIDC test");
  git(ci, "config", "user.email", "aidc-test@example.invalid");
  git(ci, "fetch", "-q", "origin", "aidc/r1-step2:aidc/r1-step2", "aidc/r1-step3:aidc/r1-step3");
  const merge2 = git(ci, "merge", "--no-edit", "-q", "aidc/r1-step2");
  const merge3 = git(ci, "merge", "--no-edit", "-q", "aidc/r1-step3");
  // ぶつかり：同じファイルを両方が変えたとき
  git(c2, "checkout", "-q", "-b", "aidc/r1-step5");
  writeFileSync(join(c2, "app.js"), "export const items = ['a'];\n");
  git(c2, "commit", "-q", "-am", "a");
  git(c3, "checkout", "-q", "-b", "aidc/r1-step6");
  writeFileSync(join(c3, "app.js"), "export const items = ['b'];\n");
  git(c3, "commit", "-q", "-am", "b");
  git(main, "fetch", "-q", c2, "aidc/r1-step5:aidc/r1-step5");
  git(main, "fetch", "-q", c3, "aidc/r1-step6:aidc/r1-step6");
  git(ci, "fetch", "-q", "origin", "aidc/r1-step5:aidc/r1-step5", "aidc/r1-step6:aidc/r1-step6");
  git(ci, "merge", "--no-edit", "-q", "aidc/r1-step5");
  const conflict = git(ci, "merge", "--no-edit", "-q", "aidc/r1-step6");
  const conflicted = git(ci, "diff", "--name-only", "--diff-filter=U");
  rmSync(c2, { recursive: true, force: true });
  results.clone = {
    members: [m2, m3],
    fetch: [fetch2, fetch3],
    committed: [
      git(main, "log", "--oneline", "aidc/r1-step2").out.split("\n").length > 1,
      git(main, "log", "--oneline", "aidc/r1-step3").out.split("\n").length > 1,
    ],
    merge: [merge2, merge3],
    mergedFiles: git(ci, "ls-files").out,
    conflict,
    conflicted,
    cleanedUp: !existsSync(c2),
  };
}
writeFileSync(join(OUT, "summary.json"), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 1).slice(0, 4000));

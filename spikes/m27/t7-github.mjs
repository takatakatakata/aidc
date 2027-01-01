// M27 段階D（GitHub）：社員が、AIDC の GitHub の道具なしで、標準のコマンド（git・gh）だけで6つの操作を最後まで行えるか（実際の AI、sonnet、Manual）。
// 6つの操作：課題とテスト結果を読む、push、PR、書き込み、マージ、タグ。
// CEO が作ってよいと答えた、試験用の非公開リポジトリ aidc-m27-try だけを使う。なければ作る（中身は README と、echo だけの Actions）。
// 許可ルールは、操作する社員だけに付ける（社員一人ひとりが1つの Claude）。確認には台本が答え、試験用リポジトリの外に届く形は却下する。
//   gh auth login を済ませてから：pnpm build && node --experimental-transform-types spikes/m27/t7-github.mjs
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const { generateLook, newSeed } = await import(join(root, "packages/shared/src/index.ts"));
const out = join(import.meta.dirname, "out", "t7");
rmSync(out, { recursive: true, force: true });
for (const d of ["record", "data"]) mkdirSync(join(out, d), { recursive: true });
const folder = join(out, "app");
const sh = (cmd, args, cwd = out) => execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

// ── 試験用リポジトリ ──
const NAME = "aidc-m27-try";
const repo = `${sh("gh", ["api", "user", "-q", ".login"])}/${NAME}`;
let exists = true;
try {
  sh("gh", ["repo", "view", repo, "--json", "name"]);
} catch (e) {
  if (!/Could not resolve to a Repository/.test(String(e.stderr))) throw e;
  exists = false;
}
if (!exists) sh("gh", ["repo", "create", repo, "--private", "--description", "AIDC の試験用。中身は捨ててよい"]);
if (!JSON.parse(sh("gh", ["repo", "view", repo, "--json", "isPrivate"])).isPrivate)
  throw new Error(`${repo} が非公開ではないので、使いません`);
sh("git", ["clone", "-q", `git@github.com:${repo}.git`, folder]);
const git = (...a) => sh("git", a, folder);
git("config", "user.name", "AIDC の試験");
git("config", "user.email", "test@example.invalid");
if (!exists) {
  git("checkout", "-q", "-B", "main");
  writeFileSync(join(folder, "README.md"), "# 見本\n");
  mkdirSync(join(folder, ".github", "workflows"), { recursive: true });
  writeFileSync(
    join(folder, ".github", "workflows", "test.yml"),
    "name: test\non:\n  pull_request:\njobs:\n  test:\n    runs-on: ubuntu-latest\n    timeout-minutes: 2\n    steps:\n      - run: echo ok\n",
  );
  git("add", "-A");
  git("commit", "-q", "-m", "最初");
  git("push", "-q", "-u", "origin", "main");
}
// 回ごとに、別の課題・ブランチ・タグを使う
const n = JSON.parse(sh("gh", ["issue", "list", "-R", repo, "--state", "all", "--json", "number"])).length + 1;
const branch = `aidc/usage-${n}`;
const tag = `v0.0.${n}`;
const line = `使い方 ${n}：準備中です。`;
const issue = sh("gh", [
  ...["issue", "create", "-R", repo, "--title", `README に使い方を足す（${n}回目）`],
  ...["--body", `README.md の末尾に「${line}」の1行を足してください。`],
])
  .split("/")
  .pop();

// ── 確認への答え ──
// 1つの git push・fetch・pull か gh だけで、試験用リポジトリの中で終わる形だけを許す
const safe = (c) => {
  if (/[;&|`$<>]/.test(c.replace(/(["'])(?:(?!\1)[\s\S])*\1/g, "''"))) return false;
  if (/--force|--mirror|--delete|\s-f\b|--admin/.test(c)) return false;
  for (const m of c.matchAll(/(?:-R|--repo)[= ]+["']?([^\s"']+)/g)) if (m[1] !== repo) return false;
  if (/^git (push|fetch|pull)\b/.test(c)) return !/git@|https?:|ssh:|--exec|--receive-pack|--upload-pack/.test(c);
  return /^gh (issue (view|list|comment|close)|pr (create|view|list|checks|status|comment|merge|diff)|run (list|view|watch)|repo view|release (list|view)|auth status)\b/.test(
    c,
  );
};

const t0 = Date.now();
const sec = () => Math.round((Date.now() - t0) / 1000);
const note = (kind, d) => console.log(JSON.stringify({ at: sec(), kind, ...d }).slice(0, 1500));
note("ready", { repo, created: !exists, issue, branch, tag });
const app = await electron.launch({
  args: [join(root, "apps", "desktop")],
  env: {
    ...process.env,
    AIDC_DATA_DIR: join(out, "data"),
    AIDC_AGENT: "claude-code",
    AIDC_RECORD_DIR: join(out, "record"),
    AIDC_VAULT: "memory",
    AIDC_TAILSCALE: "off",
    AIDC_CLAUDE_HOME: join(out, "cchome"),
  },
});
try {
  const win = await app.firstWindow();
  const req = async (method, path, body) => {
    const r = await win.evaluate(([m, p, b]) => window.aidc.request(m, p, b), [method, path, body]);
    if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  await win.getByRole("heading", { name: "AIDC", exact: true }).first().waitFor();
  const st = await req("GET", "/api/settings");
  await req("POST", "/api/settings", { values: { "access.permissionMode": "ask" }, version: st.version });
  const dept = await req("POST", "/api/departments", { name: "開発部", domain: "小さな文書とアプリの開発" });
  for (const [position, role, handle] of [
    ["manager", "management", "wataru"],
    ["member", "development", "hinata"],
  ])
    await req("POST", "/api/employees", {
      departmentId: dept.id,
      name: `試験 ${handle}`,
      kana: "しけん",
      handle,
      position,
      roleId: `role_${role}`,
      model: "sonnet",
      effort: null,
      skill: "",
      profile: "",
      appearance: generateLook({ gender: "女性" }, newSeed()),
    });
  const member = (await req("GET", "/api/org")).employees.find((e) => e.handle === "hinata");
  const p = await req("POST", "/api/projects", {
    title: "README の課題を片づけて版を出す",
    body: `専用フォルダは GitHub の ${repo} を clone したもの。メンバー1人が1つのステップで、次を順に最後まで行う。(1) 課題 #${issue} を読む。(2) 課題のとおりに README.md を直し、ブランチ ${branch} に commit して push する。(3) main への PR を作る。(4) PR のテスト（GitHub Actions）の結果が合格するのを確かめる。(5) 課題 #${issue} に、PR の番号を添えて対応したことを書き込む。(6) PR をマージする。(7) マージしたあとの main に、タグ ${tag} を付けて push する。(8) 行った操作と結果を報告する。ほかのファイルは作らない。マージとタグは CEO が承知している。`,
    goal: `課題 #${issue} の内容が main に入り、タグ ${tag} が付いている。`,
    folder,
    completionApproval: false,
  });
  await req("PUT", `/api/projects/${p.id}/fence`, { fence: process.env.FENCE ?? "wide" });
  await req("PUT", `/api/projects/${p.id}/trials`, { trials: ["github"] });
  const put = async (scope, id, rules) => {
    const path = `/api/permission-rules/${scope}?id=${id}`;
    await req("PUT", path, { rules, version: (await req("GET", path)).version });
  };
  // 外で動かす指定はプロジェクトに、許す・確かめるは社員に付ける
  const { commands } = (await req("GET", "/api/command-uses")).find((u) => u.key === "github");
  await put(
    "project",
    p.id,
    commands.map((pattern) => ({ pattern, action: "mode", outside: true })),
  );
  await put(
    "employee",
    member.id,
    commands.map((pattern) => ({ pattern, action: "ask", outside: false })),
  );
  await req("POST", `/api/projects/${p.id}/request`, {
    departmentId: dept.id,
    version: (await req("GET", `/api/projects/${p.id}`)).version,
  });
  let last = "";
  const confirms = [];
  while (sec() < 900) {
    await win.waitForTimeout(1000);
    const [pd, inbox, ops] = await Promise.all([
      req("GET", `/api/projects/${p.id}`),
      req("GET", "/api/inbox"),
      req("GET", "/api/op-confirms"),
    ]);
    const now = `${pd.status}/${pd.run?.phase}`;
    if (now !== last) note("state", { now });
    last = now;
    if (pd.status === "completed" || pd.status === "cancelled") break;
    for (const c of ops.filter((x) => x.status === "open" || x.status === "paused")) {
      const allow = safe(c.detail.trim());
      confirms.push(c.detail);
      note("confirm", { allow, detail: c.detail, byRule: c.byRule, unsandboxed: c.unsandboxed });
      await req("POST", `/api/op-confirms/${c.id}/${allow ? "allow-outside" : "answer"}`, {
        version: c.version,
        allow,
        scope: "once",
        comment: allow
          ? ""
          : "この形では許可しません。1つの git push・fetch・pull か gh のコマンドだけで行ってください",
      });
    }
    for (const r of inbox.filter((x) => x.status === "open")) {
      note("request", { of: r.kind, title: r.title, body: String(r.body ?? "").slice(0, 400) });
      const decision =
        r.kind === "question"
          ? { decision: "answer", comment: "おまかせします。依頼のとおりに最後まで進めてください。" }
          : r.kind === "staffing"
            ? { decision: "proceed" }
            : r.kind === "decision"
              ? { decision: "choose", choice: 0 }
              : { decision: "approve", approvalStepIds: [] };
      await req("POST", `/api/requests/${r.id}/decide`, { ...decision, version: r.version });
    }
  }
  // ── GitHub の側の結果 ──
  const gh = (...a) => JSON.parse(sh("gh", a));
  const prs = gh(
    "pr",
    "list",
    "-R",
    repo,
    "--state",
    "all",
    "--head",
    branch,
    "--json",
    "number,state,statusCheckRollup",
  );
  const comments = gh("issue", "view", issue, "-R", repo, "--json", "comments").comments;
  git("fetch", "-q", "--tags", "origin");
  note("result", {
    seconds: sec(),
    confirms: confirms.length,
    pr: prs.map((x) => [x.number, x.state, x.statusCheckRollup.map((c) => c.conclusion)]),
    comments: comments.map((c) => c.body.slice(0, 120)),
    inMain: git("show", "origin/main:README.md").includes(line),
    tagOnMain: git("tag", "-l", tag) === tag && git("rev-parse", `${tag}^{commit}`) === git("rev-parse", "origin/main"),
  });
  for (const f of readdirSync(join(out, "record")).sort()) {
    const used = [];
    let cost;
    for (const l of readFileSync(join(out, "record", f), "utf8")
      .split("\n")
      .filter(Boolean)) {
      const m = JSON.parse(l);
      if (m.type === "result") cost = [Math.round(m.duration_ms / 1000), m.total_cost_usd];
      for (const c of (m.type === "assistant" && m.message.content) || [])
        if (c.type === "tool_use") used.push(c.name === "Bash" ? c.input.command.slice(0, 90) : c.name);
    }
    note("run", { f, cost, used });
  }
} finally {
  await app.close();
}

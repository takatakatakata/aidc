// M13 段階Cの終わりの確認：実際のAIで、コードの仕事の作業場所の分離と統合を確かめる。
//  1. git のリポジトリを専用フォルダにした小さな Web アプリを、開発部（部長と開発のできるメンバー2人）に依頼する
//  2. 部長が同時に進むステップに重ならない書いてよい場所を書き、2人がそれぞれ写しの作業用ブランチで作業する
//  3. 統合のステップの前に AIDC がブランチを取り込み、統合の担当がまとめて確かめ、完了する
//  4. 作業用ブランチ・マージ・止めた書き込み・commit の作者（個人を指さないこと）・片付けを記録する
// 並列にするかと場所の分け方は部長が決める（依頼文で分け方を示すだけ）。CEOの判断は API から行う。
//   pnpm build && node spikes/m13/c-drive.mjs
// 出力：spikes/m13/out/c-drive/（record/ に記録、log.json に経過、summary.json に結果、data/ にデータ領域、repo/ に専用フォルダ）
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const { generateLook, newSeed } = await import(join(root, "packages/shared/src/index.ts"));
const out = join(import.meta.dirname, "out", "c-drive");
rmSync(out, { recursive: true, force: true });
for (const d of ["record", "data", "repo"]) mkdirSync(join(out, d), { recursive: true });

// 専用フォルダ：最初の commit だけがある git のリポジトリ（作者は試験用の名前。利用者の設定を使わない）
const repo = join(out, "repo");
const TEST_ID = {
  GIT_AUTHOR_NAME: "試験",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "試験",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};
const git = (...args) =>
  execFileSync("git", ["-c", "core.quotepath=false", ...args], {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, ...TEST_ID },
  }).trim();
git("init", "-q", "-b", "main");
writeFileSync(join(repo, "README.md"), "# メモ帳\nブラウザで動く小さなメモ帳。\n");
git("add", "-A");
git("commit", "-q", "-m", "最初");

const LIMIT_MS = 60 * 60_000;
const log = [];
const t0 = Date.now();
const note = (kind, detail) => {
  const e = { at: Math.round((Date.now() - t0) / 1000), kind, ...detail };
  log.push(e);
  console.log(JSON.stringify(e).slice(0, 400));
  writeFileSync(join(out, "log.json"), JSON.stringify(log, null, 2));
};

const app = await electron.launch({
  args: [join(root, "apps", "desktop")],
  env: {
    ...process.env,
    PATH: `${join(homedir(), ".local", "bin")}:${process.env.PATH}`,
    AIDC_DATA_DIR: join(out, "data"),
    AIDC_AGENT: "claude-code",
    AIDC_SEED: "sample",
    AIDC_RECORD_DIR: join(out, "record"),
  },
});
const win = await app.firstWindow();
const req = async (method, path, body) => {
  const r = await win.evaluate(([m, p, b]) => window.aidc.request(m, p, b), [method, path, body]);
  if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

async function hire(deptId, position, roleId, name, kana, handle, skill, gender) {
  return req("POST", "/api/employees", {
    departmentId: deptId,
    name,
    kana,
    handle,
    position,
    roleId,
    model: null,
    effort: null,
    skill,
    profile: "",
    appearance: generateLook({ gender }, newSeed()),
    ...(position === "manager" && { decisionRange: ["web"] }),
  });
}

let result = "timeout";
let maxWorking = 0;
let usageBefore;
let usageAfter;
try {
  await win.getByRole("heading", { name: "AIDC" }).waitFor();
  const health = await req("GET", "/api/health");
  if (!health.agent.available || health.agent.loggedIn === false) throw new Error("Claude Code が使えません");
  const settings = await req("GET", "/api/settings");
  await req("POST", "/api/settings", {
    values: { "run.concurrency": "4", "run.perProject": "3" },
    version: settings.version,
  });
  note("repo", { head: git("log", "--format=%s") });

  // 準備：開発部を作り、部長と開発のできるメンバー3人を雇う
  const dev = await req("POST", "/api/departments", { name: "開発部", domain: "社内ツールの開発" });
  await hire(
    dev.id,
    "manager",
    "role_management",
    "石田 航",
    "いしだ わたる",
    "wataru",
    "変更は小さく区切り、確認方法を先に決める。",
    "男性",
  );
  await hire(
    dev.id,
    "member",
    "role_development",
    "森 ひなた",
    "もり ひなた",
    "hinata",
    "画面を作るのが得意。",
    "女性",
  );
  await hire(
    dev.id,
    "member",
    "role_development",
    "岡 湊",
    "おか みなと",
    "minato",
    "データの保存を作るのが得意。",
    "男性",
  );
  usageBefore = await req("GET", "/api/usage");
  note("prepared", { dev: dev.id, usage: usageBefore });

  const p = await req("POST", "/api/projects", {
    title: "ブラウザで動くメモ帳",
    body: "専用フォルダの git のリポジトリに、HTML・CSS・JavaScript だけでブラウザで開くと動く小さなメモ帳を作る。メモの追加・一覧・削除ができ、localStorage に保存する。画面（src/ui/ の app.js と style.css）と保存（src/store/storage.js。save(items) と load() を持つ）は互いに待たずに作れるので、早く終えたい。最後に index.html で1つにまとめ、node で storage.js の save と load を確かめる。変更は git に commit する。",
    goal: "index.html をブラウザで開くと、メモの追加・一覧・削除ができ、開き直しても残っている。storage.js の save と load を node で確かめて通る。",
    completionApproval: false,
    folder: repo,
  });
  await req("POST", `/api/projects/${p.id}/request`, { departmentId: dev.id, version: p.version });
  note("requested", { id: p.id });

  let lastSig = "";
  while (Date.now() - t0 < LIMIT_MS) {
    await win.waitForTimeout(2000);
    const [pd, inbox] = await Promise.all([req("GET", `/api/projects/${p.id}`), req("GET", "/api/inbox")]);
    const working = pd.run?.tasks.filter((t) => t.status === "running").length ?? 0;
    maxWorking = Math.max(maxWorking, working);
    const steps = pd.run?.plan?.steps.map((s) => `${s.seq}:${s.status}`).join(",");
    const sig = JSON.stringify([pd.status, pd.run?.phase, steps, working]);
    if (sig !== lastSig) {
      lastSig = sig;
      note("state", { phase: pd.run?.phase, steps, working });
    }
    if (pd.status === "completed" || pd.status === "cancelled") {
      result = pd.status;
      break;
    }
    for (const r of inbox.filter((x) => x.status === "open")) {
      let decision;
      if (r.kind === "plan_review") {
        const plan = pd.run?.proposedPlan ?? pd.run?.plan;
        note("plan", {
          steps: plan?.steps.map(
            (s) => `${s.seq}.${s.title}（${s.after.join("・") || "すぐ"}${s.area ? `・${s.area}` : ""}）`,
          ),
        });
        decision = { decision: "approve", approvalStepIds: [] };
      } else if (r.kind === "completion_approval") decision = { decision: "approve" };
      else if (r.kind === "question")
        decision = { decision: "answer", comment: "おまかせします。目標・合格条件を満たす範囲で判断してください。" };
      else if (r.kind === "staffing") decision = { decision: "proceed" };
      else if (r.kind === "decision") decision = { decision: "choose", choice: 0 };
      else decision = { decision: "acknowledge" };
      await req("POST", `/api/requests/${r.id}/decide`, { ...decision, version: r.version });
      note("decision", { kind: r.kind, title: r.title, decision: decision.decision });
    }
  }
  usageAfter = await req("GET", "/api/usage");
} catch (e) {
  result = "error";
  note("error", { error: String(e?.stack ?? e) });
} finally {
  note("finished", { result });
  await app.close();
}

const d = new DatabaseSync(join(out, "data", "aidc.sqlite"), { readOnly: true });
const runs = d
  .prepare(
    `SELECT a.started_at, a.ended_at, e.handle, a.task_id IS NOT NULL AS member, a.status, a.error, a.cost_usd,
       (julianday(a.ended_at) - julianday(a.started_at)) * 1440 AS minutes
       FROM agent_runs a JOIN employees e ON e.id = a.employee_id WHERE a.run_id IS NOT NULL ORDER BY a.started_at, a.rowid`,
  )
  .all();
// 記録から、同時に動いた数の最大（メンバーの実行）と、部長がメンバーの作業中に動いたか
const member = runs.filter((r) => r.member && r.ended_at);
const peak = Math.max(
  0,
  ...member.map((x) => member.filter((y) => y.started_at <= x.started_at && x.started_at < y.ended_at).length),
);
const managerDuringWork = runs.some(
  (m) => !m.member && member.some((x) => x.started_at < m.started_at && m.started_at < x.ended_at),
);
const minutes = runs.map((r) => r.minutes ?? 0);
// 専用フォルダ：作業用ブランチ、マージ、commit の作者、片付け
const gitInfo = {
  branches: git("branch", "--list", "aidc/*").replace(/[ *]/g, "").split("\n").filter(Boolean),
  log: git("log", "--graph", "--format=%h %an <%ae> %s", "--all").split("\n"),
  authors: [...new Set(git("log", "--all", "--format=%an <%ae>").split("\n"))],
  personal: git("log", "--all", "--format=%ae")
    .split("\n")
    .filter((e) => !/@(aidc|example)\.invalid$/.test(e)).length,
  files: git("ls-files").split("\n"),
  status: git("status", "--porcelain"),
  workLeft: existsSync(join(repo, ".aidc", "work")),
};
let check = "";
try {
  check = execFileSync(
    "node",
    [
      "--input-type=module",
      "-e",
      `globalThis.localStorage={d:{},getItem(k){return this.d[k]??null},setItem(k,v){this.d[k]=String(v)},removeItem(k){delete this.d[k]}};const m=await import(${JSON.stringify(join(repo, "src/store/storage.js"))});console.log(Object.keys(m).join(","))`,
    ],
    { encoding: "utf8" },
  ).trim();
} catch (e) {
  check = `失敗：${String(e.message).split("\n")[0]}`;
}
const summary = {
  result,
  maxWorkingSeen: maxWorking,
  peakFromRecord: peak,
  managerDuringWork,
  wallMinutes: ((Date.now() - t0) / 60000).toFixed(1),
  agentMinutes: minutes.reduce((s, m) => s + m, 0).toFixed(1),
  usageBefore,
  usageAfter,
  plan: d.prepare("SELECT seq, title, depends_on, area, branch, status FROM plan_steps ORDER BY plan_id, seq").all(),
  denied: d.prepare("SELECT summary FROM history WHERE kind = 'area_denied'").all(),
  workspaceNotices: d
    .prepare("SELECT body FROM messages WHERE kind = 'system' AND (body LIKE '%取り込%' OR body LIKE '%作業場所%')")
    .all(),
  git: gitInfo,
  storageExports: check,
  runs,
};
writeFileSync(join(out, "summary.json"), JSON.stringify(summary, null, 2));
console.log(
  JSON.stringify({
    result,
    maxWorkingSeen: maxWorking,
    peakFromRecord: peak,
    managerDuringWork,
    agentRuns: runs.length,
    failed: runs.filter((r) => r.status !== "completed").length,
    costUsd: runs.reduce((s, r) => s + (r.cost_usd ?? 0), 0).toFixed(3),
    wallMinutes: summary.wallMinutes,
    agentMinutes: summary.agentMinutes,
    branches: gitInfo.branches,
    personal: gitInfo.personal,
    workLeft: gitInfo.workLeft,
    denied: summary.denied.length,
    storageExports: check,
  }),
);

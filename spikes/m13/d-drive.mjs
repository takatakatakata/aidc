// M13 の完了の条件を実際のAIで確かめる（段階Dの終わり）。場面を1つずつ流す。
//   a：開発部（部長1・設計1・開発3・レビュー1、専用フォルダは git のリポジトリ）に、3つに分けられる小さな Web アプリを依頼する。
//      部長が並列を選んで理由を書き、設計の成果をもとに計画を出し直し、承認のあと3人が同時に作業し、
//      試験の担当が開発の間に試験の手順を作り、統合と試験を経て完了するか
//   b：企画部（部長1・調査3・制作1）に、観点が3つある調査を依頼し、同時に進めてまとめるか。
//      続けて c：同じ部署に1ファイルで済む小さな依頼をして、部長が並列にせずに理由を書くか
//   d：試験に合うメンバーがいない部署（部長1・開発2）に a と同じ依頼をして、最初の計画書で、
//      CEOに人員を頼むか、確かめ合う計画にして理由を書くか（計画書を確かめたら中止する）
// 並列にするか・分け方・担当は部長が決める（依頼文で分け方を指示しない）。CEOの判断は API から行う。
//   pnpm build && node spikes/m13/d-drive.mjs a   （b・d も同じ）
// 出力：spikes/m13/out/d-<場面>/（record/ に記録、log.json に経過、summary.json に結果、data/ にデータ領域、repo/ に専用フォルダ）
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const scene = process.argv[2];
if (!["a", "b", "d"].includes(scene)) throw new Error("場面を a・b・d から選んでください");
const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const { generateLook, newSeed } = await import(join(root, "packages/shared/src/index.ts"));
const out = join(import.meta.dirname, "out", `d-${scene}`);
rmSync(out, { recursive: true, force: true });
for (const d of ["record", "data", "repo"]) mkdirSync(join(out, d), { recursive: true });

// 専用フォルダ（a・d）：最初の commit だけがある git のリポジトリ（作者は試験用の名前。利用者の設定を使わない）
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
writeFileSync(join(repo, "README.md"), "# 家計簿\nブラウザで動く小さな家計簿。\n");
git("add", "-A");
git("commit", "-q", "-m", "最初");

const LIMIT_MS = (scene === "a" ? 75 : 45) * 60_000;
const log = [];
const t0 = Date.now();
const note = (kind, detail) => {
  const e = { at: Math.round((Date.now() - t0) / 1000), kind, ...detail };
  log.push(e);
  console.log(JSON.stringify(e).slice(0, 600));
  writeFileSync(join(out, "log.json"), JSON.stringify(log, null, 2));
};

const app = await electron.launch({
  args: [join(root, "apps", "desktop")],
  env: {
    ...process.env,
    PATH: `${join(homedir(), ".local", "bin")}:${process.env.PATH}`,
    AIDC_DATA_DIR: join(out, "data"),
    AIDC_AGENT: "claude-code",
    AIDC_RECORD_DIR: join(out, "record"),
  },
});
const win = await app.firstWindow();
const req = async (method, path, body) => {
  const r = await win.evaluate(([m, p, b]) => window.aidc.request(m, p, b), [method, path, body]);
  if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

async function hire(deptId, position, role, name, kana, handle, skill, gender) {
  return req("POST", "/api/employees", {
    departmentId: deptId,
    name,
    kana,
    handle,
    position,
    roleId: `role_${role}`,
    model: null,
    effort: null,
    skill,
    profile: "",
    appearance: generateLook({ gender }, newSeed()),
    ...(position === "manager" && { decisionRange: ["web"] }),
  });
}

const WEB_APP = {
  title: "ブラウザで動く家計簿",
  body: "専用フォルダの git のリポジトリに、HTML・CSS・JavaScript だけでブラウザで開くと動く小さな家計簿を作る。支出の入力（日付・金額・分類・メモ）、一覧と月ごと・分類ごとの集計、localStorage への保存と読み込みができること。社内で今週中に使い始めたいので、できるだけ早く仕上げたい。変更は git に commit する。",
  goal: "index.html をブラウザで開くと、支出を入力でき、一覧と月ごと・分類ごとの合計が出て、開き直しても残っている。保存と集計の処理は node の試験で確かめて通る。",
};

let handles = {};
/** プロジェクトを依頼し、終わるまで（または until が真になるまで）CEOの判断を返し続ける */
async function drive(deptId, input, { until } = {}) {
  handles = Object.fromEntries((await req("GET", "/api/org")).employees.map((e) => [e.id, e.handle]));
  const p = await req("POST", "/api/projects", { ...input, completionApproval: false });
  await req("POST", `/api/projects/${p.id}/request`, { departmentId: deptId, version: p.version });
  note("requested", { id: p.id, title: input.title });
  let lastSig = "";
  let maxWorking = 0;
  const plans = [];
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
    if (pd.status === "completed" || pd.status === "cancelled")
      return { id: p.id, result: pd.status, maxWorking, plans };
    for (const r of inbox.filter((x) => x.status === "open" && (!x.projectId || x.projectId === p.id))) {
      let decision;
      if (r.kind === "plan_review") {
        const plan = pd.run?.proposedPlan ?? pd.run?.plan;
        const shown = {
          revision: plan?.revision,
          summary: plan?.summary,
          steps: plan?.steps.map(
            (s) =>
              `${s.seq}.${s.title}（${s.assigneeId ? `@${handles[s.assigneeId] ?? "?"}` : "人員待ち"}・${s.after.join("・") || "すぐ"}${s.area ? `・${s.area}` : ""}）`,
          ),
        };
        plans.push(shown);
        note("plan", shown);
        if (until?.(shown)) {
          await req("POST", `/api/projects/${p.id}/cancel`, {
            version: pd.version,
            reason: "計画書を確かめたため中止します（確認の手順）",
          });
          note("cancelled", {});
          continue;
        }
        decision = { decision: "approve", approvalStepIds: [] };
      } else if (r.kind === "completion_approval") decision = { decision: "approve" };
      else if (r.kind === "question")
        decision = { decision: "answer", comment: "おまかせします。目標・合格条件を満たす範囲で判断してください。" };
      else if (r.kind === "staffing") {
        note("staffing", { title: r.title, body: r.body });
        decision = { decision: "proceed" };
      } else if (r.kind === "decision") decision = { decision: "choose", choice: 0 };
      else decision = { decision: "acknowledge" };
      await req("POST", `/api/requests/${r.id}/decide`, { ...decision, version: r.version });
      note("decision", { kind: r.kind, title: r.title, decision: decision.decision });
    }
  }
  return { id: p.id, result: "timeout", maxWorking, plans };
}

const results = [];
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
  usageBefore = await req("GET", "/api/usage");

  if (scene === "a") {
    const dev = await req("POST", "/api/departments", { name: "開発部", domain: "社内ツールの開発" });
    await hire(
      dev.id,
      "manager",
      "management",
      "石田 航",
      "いしだ わたる",
      "wataru",
      "変更は小さく区切り、確認方法を先に決める。",
      "男性",
    );
    await hire(
      dev.id,
      "member",
      "design",
      "木村 栞",
      "きむら しおり",
      "shiori",
      "画面とデータの構成を考えるのが得意。",
      "女性",
    );
    await hire(dev.id, "member", "development", "森 ひなた", "もり ひなた", "hinata", "画面を作るのが得意。", "女性");
    await hire(
      dev.id,
      "member",
      "development",
      "岡 湊",
      "おか みなと",
      "minato",
      "データの保存を作るのが得意。",
      "男性",
    );
    await hire(
      dev.id,
      "member",
      "development",
      "西 大地",
      "にし だいち",
      "daichi",
      "計算や集計の処理を書くのが得意。",
      "男性",
    );
    await hire(
      dev.id,
      "member",
      "review",
      "中野 葵",
      "なかの あおい",
      "aoi",
      "試験の観点を洗い出し、手順にまとめるのが得意。",
      "女性",
    );
    results.push(await drive(dev.id, { ...WEB_APP, folder: repo }));
  } else if (scene === "b") {
    const plan = await req("POST", "/api/departments", { name: "企画部", domain: "社内向けの企画と調査" });
    await hire(
      plan.id,
      "manager",
      "management",
      "佐野 真央",
      "さの まお",
      "mao",
      "結論を先に、根拠を添えてまとめる。",
      "女性",
    );
    await hire(
      plan.id,
      "member",
      "research",
      "青木 蓮",
      "あおき れん",
      "ren",
      "市場や他社の動きを調べるのが得意。",
      "男性",
    );
    await hire(
      plan.id,
      "member",
      "research",
      "上田 結衣",
      "うえだ ゆい",
      "yui",
      "社内の困りごとを聞き取り、整理するのが得意。",
      "女性",
    );
    await hire(
      plan.id,
      "member",
      "research",
      "小林 颯",
      "こばやし はやて",
      "hayate",
      "費用と運用の見積もりが得意。",
      "男性",
    );
    await hire(
      plan.id,
      "member",
      "production",
      "谷 美咲",
      "たに みさき",
      "misaki",
      "読みやすい提案書を書くのが得意。",
      "女性",
    );
    results.push(
      await drive(plan.id, {
        title: "社内勉強会の仕組みの検討",
        body: "社員どうしで教え合う社内勉強会を定期的に開く仕組みを検討したい。他社や世の中の事例、社内で想定される困りごととニーズ、費用と運営の手間の3つの観点で調べ、A4で2枚ほどの提案書にまとめる。Web検索は使わず、一般的な知見で整理してよい。",
        goal: "3つの観点それぞれの要点と根拠があり、提案書が結論（始めるかと、最初の進め方）から書かれている。",
      }),
    );
    results.push(
      await drive(plan.id, {
        title: "勉強会のお知らせ文",
        body: "来月の第1回社内勉強会のお知らせ文を1つ書く。社内チャットに貼る200字ほどの文で、日時は来月第1水曜の17時、場所は会議室A、テーマは「表計算の便利な使い方」。",
        goal: "200字前後で、日時・場所・テーマ・参加の仕方が入っている。",
      }),
    );
  } else {
    const dev = await req("POST", "/api/departments", { name: "開発二部", domain: "社内ツールの開発" });
    await hire(
      dev.id,
      "manager",
      "management",
      "石田 航",
      "いしだ わたる",
      "wataru",
      "変更は小さく区切り、確認方法を先に決める。",
      "男性",
    );
    await hire(dev.id, "member", "development", "森 ひなた", "もり ひなた", "hinata", "画面を作るのが得意。", "女性");
    await hire(
      dev.id,
      "member",
      "development",
      "岡 湊",
      "おか みなと",
      "minato",
      "データの保存を作るのが得意。",
      "男性",
    );
    results.push(await drive(dev.id, { ...WEB_APP, folder: repo }, { until: () => true }));
  }
  usageAfter = await req("GET", "/api/usage");
} catch (e) {
  note("error", { error: String(e?.stack ?? e) });
} finally {
  note("finished", { results: results.map((r) => r.result) });
  await app.close();
}

const d = new DatabaseSync(join(out, "data", "aidc.sqlite"), { readOnly: true });
const runs = d
  .prepare(
    `SELECT a.started_at, a.ended_at, e.handle, a.run_id, a.task_id IS NOT NULL AS member, a.status, a.error, a.cost_usd, a.model,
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
const gitInfo =
  scene === "b"
    ? undefined
    : {
        branches: git("branch", "--list", "aidc/*").replace(/[ *]/g, "").split("\n").filter(Boolean),
        log: git("log", "--graph", "--format=%h %an <%ae> %s", "--all").split("\n"),
        personal: git("log", "--all", "--format=%ae")
          .split("\n")
          .filter((e) => !/@(aidc|example)\.invalid$/.test(e)).length,
        files: git("ls-files").split("\n"),
        status: git("status", "--porcelain"),
        workLeft: existsSync(join(repo, ".aidc", "work")),
      };
// a：保存と集計の試験を node で動かす（node --test。外部のパッケージは使わない依頼のため）
let nodeTest = "";
if (scene === "a") {
  try {
    nodeTest = execFileSync("node", ["--test"], { cwd: repo, encoding: "utf8", timeout: 120_000 })
      .trim()
      .split("\n")
      .slice(-5)
      .join("\n");
  } catch (e) {
    nodeTest = `失敗：${String(e.stdout ?? e.message)
      .split("\n")
      .slice(-5)
      .join(" ")}`;
  }
}
const summary = {
  scene,
  results: results.map((r) => ({ result: r.result, maxWorkingSeen: r.maxWorking, plans: r.plans })),
  peakFromRecord: peak,
  managerDuringWork,
  wallMinutes: ((Date.now() - t0) / 60000).toFixed(1),
  agentMinutes: runs.reduce((s, r) => s + (r.minutes ?? 0), 0).toFixed(1),
  costUsd: runs.reduce((s, r) => s + (r.cost_usd ?? 0), 0).toFixed(3),
  usageBefore,
  usageAfter,
  steps: d
    .prepare(
      `SELECT p.revision, s.seq, s.title, e.handle, s.depends_on, s.area, s.branch, s.status FROM plan_steps s
         JOIN plans p ON p.id = s.plan_id LEFT JOIN employees e ON e.id = s.assignee_id ORDER BY p.run_id, p.revision, s.seq`,
    )
    .all(),
  denied: d.prepare("SELECT summary FROM history WHERE kind = 'area_denied'").all(),
  workspaceNotices: d
    .prepare(
      "SELECT body FROM messages WHERE kind = 'system' AND (body LIKE '%取り込%' OR body LIKE '%作業場所%' OR body LIKE '%commit%')",
    )
    .all(),
  staffing: d.prepare("SELECT title, body FROM ceo_requests WHERE kind = 'staffing'").all(),
  git: gitInfo,
  nodeTest,
  runs,
};
writeFileSync(join(out, "summary.json"), JSON.stringify(summary, null, 2));
console.log(
  JSON.stringify({
    scene,
    results: summary.results.map((r) => `${r.result}（同時に最大${r.maxWorkingSeen}）`),
    peakFromRecord: peak,
    managerDuringWork,
    agentRuns: runs.length,
    failed: runs.filter((r) => r.status !== "completed").length,
    costUsd: summary.costUsd,
    wallMinutes: summary.wallMinutes,
    branches: gitInfo?.branches,
    personal: gitInfo?.personal,
    workLeft: gitInfo?.workLeft,
    denied: summary.denied.length,
    nodeTest,
  }),
);

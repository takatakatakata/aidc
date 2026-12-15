// M13 段階Bの終わりの確認：実際のAIで、同じプロジェクトの中で複数のメンバーが同時に作業する。
//  1. 開発のできるメンバーが3人いる部署に、3つに分けられる小さな依頼をする
//  2. 部長が並列にする計画書を出し、3人が同時に作業中になる（同時に動いた数の最大を記録する）
//  3. 部長が報告を届いた順に確かめ、統合して完了する
//  4. 利用枠の減り方（/api/usage の前後）と、1回あたりの時間を記録する（全体の同時に動かす数の上限を決める材料）
// 並列にするかは部長が決める（依頼文で分け方を示すだけ）。CEOの判断は API から行う。
//   pnpm build && node spikes/m13/b-drive.mjs
// 出力：spikes/m13/out/（record/ に記録、log.json に経過、summary.json に結果、data/ にデータ領域）
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const { generateLook, newSeed } = await import(join(root, "packages/shared/src/index.ts"));
const out = join(import.meta.dirname, "out");
rmSync(out, { recursive: true, force: true });
for (const d of ["record", "data"]) mkdirSync(join(out, d), { recursive: true });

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
  await hire(
    dev.id,
    "member",
    "role_development",
    "原 さくら",
    "はら さくら",
    "sakura",
    "確かめる手順を書くのが得意。",
    "女性",
  );
  usageBefore = await req("GET", "/api/usage");
  note("prepared", { dev: dev.id, usage: usageBefore });

  const p = await req("POST", "/api/projects", {
    title: "ブラウザで動くメモ帳",
    body: "HTML・CSS・JavaScript だけで、ブラウザで開くと動く小さなメモ帳を作る。メモの追加・一覧・削除ができ、localStorage に保存する。画面（index.html と style.css）、保存（storage.js。save(items) と load() を持つ）、確かめる手順書（手順.md）は互いに待たずに作れるので、早く終えたい。最後に1つにまとめて手順書で確かめる。",
    goal: "index.html をブラウザで開くと、メモの追加・一覧・削除ができ、開き直しても残っている。手順書の手順がすべて通る。",
    completionApproval: false,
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
const summary = {
  result,
  maxWorkingSeen: maxWorking,
  peakFromRecord: peak,
  managerDuringWork,
  wallMinutes: ((Date.now() - t0) / 60000).toFixed(1),
  agentMinutes: minutes.reduce((s, m) => s + m, 0).toFixed(1),
  usageBefore,
  usageAfter,
  plan: d.prepare("SELECT seq, title, depends_on, area, status FROM plan_steps ORDER BY plan_id, seq").all(),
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
  }),
);

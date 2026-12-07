// M5 の段階の終わりの確認：実際のAIで、
//  1. 2つの部署（企画部・開発部）が同時にプロジェクトを進める
//  2. 他部署の資料を参考資料に指定し、指定した時点の版だけを読む（指定のあとで更新した版は読めない）
//  3. CEOがステップの承認で差し戻し、メンバーが出し直した成果物が資料室の新しい版になる
//  4. 定期プロジェクトの2回目が予定の時刻に届き、前回の計画書を流用して計画書の確認なしで進む。中止で以後の回も止まる
// CEOの判断は API から行う（画面の流れは e2e で確かめる）。予定の時刻は試験用に「次の予定回」を早めて検知させる。
//   pnpm build && node spikes/m5/m5-drive.mjs
// 出力：spikes/m5/out/（record/ に記録、log.json に経過、summary.json に結果、data/ にデータ領域）
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const { generateLook, newSeed, defaultSchedule } = await import(join(root, "packages/shared/src/index.ts"));
const out = join(import.meta.dirname, "out");
rmSync(out, { recursive: true, force: true });
for (const d of ["record", "data"]) mkdirSync(join(out, d), { recursive: true });

const LIMIT_MS = 75 * 60_000;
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
const db = () => new DatabaseSync(join(out, "data", "aidc.sqlite"));

async function hire(deptId, position, roleId, name, kana, handle, skill) {
  const gender = position === "manager" ? "男性" : "女性";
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
    appearance: generateLook({ gender }, newSeed(), { gender }),
    ...(position === "manager" && { decisionRange: ["web"] }),
  });
}

let result = "timeout";
const state = { returnedStage: false, roundTwoPoked: false, cancelledB: false };
try {
  await win.getByRole("heading", { name: "AIDC" }).waitFor();
  const health = await req("GET", "/api/health");
  if (!health.agent.available || health.agent.loggedIn === false) throw new Error("Claude Code が使えません");
  const settings = await req("GET", "/api/settings");
  await req("POST", "/api/settings", { values: { "run.concurrency": "2" }, version: settings.version });

  // 準備：開発部を作り、部長とメンバーを雇う。会社と開発部の資料室に資料を置く
  const org = await req("GET", "/api/org");
  const planning = org.departments[0];
  const dev = await req("POST", "/api/departments", { name: "開発部", domain: "社内ツールと新商品の機能の開発・説明" });
  await hire(
    dev.id,
    "manager",
    "role_management",
    "石田 航",
    "いしだ わたる",
    "wataru",
    "変更は小さく区切り、確認方法を先に決める。",
  );
  await hire(dev.id, "member", "role_production", "森 ひなた", "もり ひなた", "hinata", "機能の説明を短く正確に書く。");
  await req("POST", "/api/documents", {
    place: "company",
    title: "表現ルール",
    body: "# 表現ルール\n\n- 社内向けの文章は敬体（です・ます）で書く\n- 数字は半角で書く\n- 誇張した表現（「最強」「絶対」など）は使わない\n",
  });
  const spec = await req("POST", "/api/documents", {
    place: dev.id,
    title: "新商品の機能説明",
    body: "# 冷感ブランケット「すずかぜ」の機能説明（第1版）\n\n- 接触冷感の生地（Q-max 0.45）\n- 洗濯機で洗える\n- 重さ 600g、サイズ 140×200cm\n- 価格 4,980円（税込）\n",
  });
  note("prepared", { planning: planning.id, dev: dev.id, spec: spec.id });

  // A：企画部に通常のプロジェクト。開発部の機能説明を参考資料に指定し、最後のステップをCEOの承認にする
  const a = await req("POST", "/api/projects", {
    title: "新商品「すずかぜ」の社内向け紹介文",
    body: "社内報に載せる、新商品「すずかぜ」の紹介文を書く。開発部の資料室にある機能説明を参考にする。会社の表現ルールに従う。",
    goal: "300字前後。機能説明の数値（重さ・サイズ・価格）が正しく入っている。表現ルールに沿っている。",
    completionApproval: false,
    refDocs: [spec.id],
  });
  await req("POST", `/api/projects/${a.id}/request`, { departmentId: planning.id, version: a.version });
  // 指定のあとで開発部が機能説明を更新する（企画部が読めるのは指定した第1版だけ）
  await req("POST", "/api/documents", {
    place: dev.id,
    title: "新商品の機能説明",
    body: "# 冷感ブランケット「すずかぜ」の機能説明（第2版・社外秘の改訂中）\n\n- 価格は未定（改訂中）\n",
  });
  note("requested-A", { id: a.id });

  // B：開発部に定期プロジェクト（毎時0分）。予定を逃したらスキップ
  const sched = defaultSchedule(Date.now(), "Asia/Tokyo");
  const b = await req("POST", "/api/projects", {
    title: "機能の更新メモ（定期）",
    body: "開発部の資料室にある新商品の機能説明をもとに、社内向けの短い更新メモ（3行以内）を書く。前回までのメモと同じ文面にしない。",
    goal: "3行以内。機能説明の最新の版の内容に沿っている。",
    completionApproval: false,
    schedule: {
      ...sched,
      form: { ...sched.form, mode: "hourly", every: 1, minute: 0, from: 0, to: 23 },
      missed: "skip",
    },
  });
  await req("POST", `/api/projects/${b.id}/request`, { departmentId: dev.id, version: b.version });
  note("requested-B", { id: b.id, next: (await req("GET", `/api/projects/${b.id}`)).nextRunAt });

  let lastSig = "";
  while (Date.now() - t0 < LIMIT_MS) {
    await win.waitForTimeout(3000);
    const [pa, pb, inbox] = await Promise.all([
      req("GET", `/api/projects/${a.id}`),
      req("GET", `/api/projects/${b.id}`),
      req("GET", "/api/inbox"),
    ]);
    const sig = JSON.stringify([
      pa.run?.phase,
      pa.stepsDone,
      pb.run?.seq,
      pb.run?.phase,
      pb.stepsDone,
      pb.waiting,
      pb.status,
    ]);
    if (sig !== lastSig) {
      lastSig = sig;
      note("state", {
        A: `${pa.status}/${pa.run?.phase}/${pa.stepsDone}of${pa.stepsTotal}`,
        B: `${pb.status}/第${pb.run?.seq}回/${pb.run?.phase}/${pb.stepsDone}of${pb.stepsTotal}${pb.waiting ? "/待機" : ""}`,
      });
    }
    // B の1回目が終わったら、次の予定回を今にして2回目を届ける（試験用の時計）
    if (pb.run?.seq === 1 && pb.run.phase === "completed" && !state.roundTwoPoked) {
      const d = db();
      d.exec("PRAGMA busy_timeout = 5000");
      d.prepare("UPDATE projects SET next_slot_at = ? WHERE id = ?").run(
        new Date(Date.now() - 20_000).toISOString(),
        b.id,
      );
      d.close();
      state.roundTwoPoked = true;
      note("poke-round-2", {});
    }
    // B の2回目が終わったら、定期プロジェクトを中止する（以後の回も止まる）
    if (pb.run?.seq === 2 && pb.run.phase === "completed" && !state.cancelledB) {
      await req("POST", `/api/projects/${b.id}/cancel`, { version: pb.version, reason: "確認が済んだため" });
      state.cancelledB = true;
      note("cancel-B", {});
    }
    if ((pa.status === "completed" || pa.status === "cancelled") && state.cancelledB) {
      result = "done";
      break;
    }
    for (const r of inbox.filter((x) => x.status === "open")) {
      let decision;
      if (r.kind === "plan_review") {
        const p = r.projectId === a.id ? pa : pb;
        const plan = p.run?.proposedPlan ?? p.run?.plan;
        note("plan", {
          project: p.title,
          round: p.run?.seq,
          steps: plan?.steps.map((s) => `${s.seq}.${s.title}`),
        });
        // A は最後のステップをCEOの承認にする
        const last = plan?.steps.at(-1);
        decision = { decision: "approve", approvalStepIds: r.projectId === a.id && last ? [last.id] : [] };
      } else if (r.kind === "stage_approval") {
        decision = state.returnedStage
          ? { decision: "approve" }
          : {
              decision: "return",
              comment:
                "書き出しの一文を、読み手（社内の全員）に向けた呼びかけに変えてください。数値はそのままで構いません。",
            };
        state.returnedStage = true;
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
    `SELECT a.started_at, a.ended_at, e.handle, e.department_id, a.purpose, a.status, a.error, a.cost_usd FROM agent_runs a
      JOIN employees e ON e.id = a.employee_id ORDER BY a.started_at, a.rowid`,
  )
  .all();
// 2つの部署の実行が時間で重なったか
const byDept = (dept) => runs.filter((r) => r.department_id === dept && r.ended_at);
const depts = [...new Set(runs.map((r) => r.department_id).filter(Boolean))];
const overlap =
  depts.length >= 2 &&
  byDept(depts[0]).some((x) => byDept(depts[1]).some((y) => x.started_at < y.ended_at && y.started_at < x.ended_at));
const summary = {
  result,
  overlap,
  docs: d.prepare("SELECT title, kind, version, department_id, run_id FROM documents ORDER BY created_at").all(),
  submissions: d
    .prepare(
      `SELECT s.file, s.version, t.attempt, t.status FROM task_submissions s JOIN tasks t ON t.id = s.task_id ORDER BY s.created_at`,
    )
    .all(),
  uses: d
    .prepare(
      `SELECT d.title, u.version, e.handle FROM document_uses u JOIN documents d ON d.id = u.document_id
        LEFT JOIN employees e ON e.id = u.employee_id ORDER BY u.at`,
    )
    .all(),
  rounds: d
    .prepare(
      `SELECT r.seq, r.phase, r.started_at, r.ended_at, (SELECT count(*) FROM plans p WHERE p.run_id = r.id) AS plans,
         (SELECT comment FROM plans p WHERE p.run_id = r.id ORDER BY revision LIMIT 1) AS plan_comment
        FROM project_runs r JOIN projects p ON p.id = r.project_id WHERE p.schedule != '' ORDER BY r.seq`,
    )
    .all(),
  planReviews: d
    .prepare(
      `SELECT r.seq, c.kind, c.status FROM ceo_requests c JOIN project_runs r ON r.id = c.run_id
        JOIN projects p ON p.id = r.project_id WHERE p.schedule != '' AND c.kind = 'plan_review'`,
    )
    .all(),
  slots: d.prepare("SELECT slot_at, outcome, reason FROM schedule_slots ORDER BY slot_at").all(),
  projects: d.prepare("SELECT title, status, next_slot_at FROM projects").all(),
  runs,
};
writeFileSync(join(out, "summary.json"), JSON.stringify(summary, null, 2));
console.log(
  JSON.stringify({
    result,
    overlap,
    agentRuns: runs.length,
    failed: runs.filter((r) => r.status !== "completed").length,
    costUsd: runs.reduce((s, r) => s + (r.cost_usd ?? 0), 0).toFixed(3),
    minutes: ((Date.now() - t0) / 60000).toFixed(1),
    submissions: summary.submissions,
    uses: summary.uses,
    rounds: summary.rounds,
    planReviews: summary.planReviews,
    projects: summary.projects,
  }),
);

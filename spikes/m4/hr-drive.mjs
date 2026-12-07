// M4 の段階の終わりの確認：実際のAIで、部署を作り、部長とメンバーを雇い（AIの雇用の案）、相談役に雇用を頼んで
// 操作の案を実行し、その部署でプロジェクトを最後まで通す。CEOの判断は API から行う（画面の流れは e2e で確かめる）。
//   pnpm build && node spikes/m4/hr-drive.mjs
// 出力：spikes/m4/out/hr/（record/ に記録、log.json に経過、summary.json に実行の記録、data/ にデータ領域）
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const { generateLook, newSeed } = await import(join(root, "packages/shared/src/look.ts"));
const out = join(import.meta.dirname, "out", "hr");
rmSync(out, { recursive: true, force: true });
for (const d of ["record", "data"]) mkdirSync(join(out, d), { recursive: true });

const PROJECT = {
  title: "社内報に載せる広報部の紹介文を書く",
  body: "新しくできた広報部を社内に知らせたい。社内報に載せる紹介文を書く。",
  goal: "400字前後。部署の担当（社内報と社外向けのお知らせの文章づくり）と、依頼のしかたが入っている。表記の確認が済んでいる。",
  completionApproval: true,
};
const LIMIT_MS = 40 * 60_000;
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
    AIDC_SEED: "empty",
    AIDC_RECORD_DIR: join(out, "record"),
  },
});
const win = await app.firstWindow();
const req = async (method, path, body) => {
  const r = await win.evaluate(([m, p, b]) => window.aidc.request(m, p, b), [method, path, body]);
  if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

/** AIの雇用の案を使って雇用する */
async function hireWithDraft(deptId, position, roleId, profile) {
  const t = Date.now();
  const d = await req("POST", "/api/drafts/hire", { roleId, position, departmentId: deptId, profile });
  const role = (await req("GET", "/api/roles")).find((r) => r.id === roleId);
  const e = await req("POST", "/api/employees", {
    departmentId: deptId,
    name: d.name,
    kana: d.kana,
    handle: d.handle,
    position,
    roleId,
    model: role?.model ?? null,
    effort: role?.effort ?? null,
    skill: d.skill,
    profile,
    appearance: generateLook({ gender: d.look.gender ?? "女性", ...d.look }, newSeed(), {
      gender: d.look.gender ?? "女性",
    }),
    ...(position === "manager" && { decisionRange: ["web"] }),
  });
  note("hired", {
    name: e.name,
    handle: e.handle,
    role: e.roleName,
    draftMs: Date.now() - t,
    skill: d.skill.slice(0, 120),
  });
  return e;
}

let result = "timeout";
try {
  await win.getByRole("heading", { name: "AIDC" }).waitFor();
  const health = await req("GET", "/api/health");
  if (!health.agent.available || health.agent.loggedIn === false) throw new Error("Claude Code が使えません");

  // 1. 部署を作り、部長とメンバーを雇う（AIの雇用の案）
  const dept = await req("POST", "/api/departments", {
    name: "広報部",
    domain: "社内報と社外向けのお知らせの文章づくり",
  });
  note("department", { id: dept.id });
  await hireWithDraft(
    dept.id,
    "manager",
    "role_management",
    "広報部の部長。社内報や社外向けのお知らせを、読み手に合わせて計画し、品質を確かめて仕上げる。",
  );
  await hireWithDraft(
    dept.id,
    "member",
    "role_production",
    "社内報の記事を書く。読みやすく、事実に沿った文章を短時間で書ける人。",
  );

  // 2. 相談役に雇用を頼み、操作の案を確かめて実行する
  const th = (await req("GET", "/api/advisor/threads"))[0].id;
  await req("POST", `/api/advisor/threads/${th}/messages`, {
    body: "広報部に、記事の表記や事実関係を確かめるレビュー担当を1人雇いたい。案にしてください。",
  });
  let d;
  const ta = Date.now();
  for (;;) {
    await win.waitForTimeout(2000);
    d = await req("GET", `/api/advisor/threads/${th}`);
    if (d.state === "idle" || d.state === "failed" || Date.now() - ta > 6 * 60_000) break;
  }
  const p = d.proposals.at(-1);
  note("advisor", {
    ms: Date.now() - ta,
    state: d.state,
    answer: d.messages.at(-1)?.body.slice(0, 300),
    ops: p?.ops.map((o) => `${o.kind}:${o.name ?? o.title}:${o.role ?? ""}:${o.department ?? ""}`),
  });
  if (!p) throw new Error("相談役が操作の案を出しませんでした");
  const done = await req("POST", `/api/proposals/${p.id}/execute`, { version: p.version });
  note("proposal-executed", { results: done.results.map((r) => r.label) });
  const o = await req("GET", "/api/org");
  const sales = o.departments.find((x) => x.id === dept.id);
  note("org", { managerId: sales.managerId, members: sales.memberIds.length });

  // 3. プロジェクトを作って広報部に依頼し、最後まで通す
  const prj = await req("POST", "/api/projects", PROJECT);
  await req("POST", `/api/projects/${prj.id}/request`, { departmentId: dept.id, version: prj.version });
  note("requested", { projectId: prj.id });
  let lastSig = "";
  while (Date.now() - t0 < LIMIT_MS) {
    await win.waitForTimeout(3000);
    const [pp, inbox] = await Promise.all([req("GET", `/api/projects/${prj.id}`), req("GET", "/api/inbox")]);
    const sig = JSON.stringify([pp.run?.phase, pp.stepsDone, pp.run?.tasks.map((t) => t.status)]);
    if (sig !== lastSig) {
      lastSig = sig;
      note("state", { phase: pp.run?.phase, steps: `${pp.stepsDone}/${pp.stepsTotal}`, runs: pp.run?.usage.runs });
    }
    if (pp.status === "completed" || pp.status === "cancelled") {
      result = pp.status;
      break;
    }
    const r = inbox.find((x) => x.status === "open");
    if (!r) continue;
    const decision =
      r.kind === "plan_review" || r.kind === "stage_approval" || r.kind === "completion_approval"
        ? { decision: "approve" }
        : r.kind === "question"
          ? { decision: "answer", comment: "おまかせします。目標・合格条件を満たす範囲で判断してください。" }
          : r.kind === "staffing"
            ? { decision: "proceed" }
            : r.kind === "decision"
              ? { decision: "choose", choice: 0 }
              : { decision: "acknowledge" };
    if (r.kind === "plan_review") {
      const plan = pp.run?.proposedPlan ?? pp.run?.plan;
      note("plan", { steps: plan?.steps.map((s) => `${s.seq}.${s.title}(${s.assigneeId ? "担当あり" : "人員待ち"})`) });
    }
    await req("POST", `/api/requests/${r.id}/decide`, { ...decision, version: r.version });
    note("decision", { kind: r.kind, title: r.title, decision: decision.decision });
  }
} catch (e) {
  result = "error";
  note("error", { error: String(e?.stack ?? e) });
} finally {
  note("finished", { result });
  await app.close();
}

const db = new DatabaseSync(join(out, "data", "aidc.sqlite"), { readOnly: true });
const runs = db
  .prepare(
    `SELECT a.started_at, a.ended_at, e.handle, a.purpose, a.model, a.effort, a.status, a.error, a.cost_usd FROM agent_runs a
      JOIN employees e ON e.id = a.employee_id ORDER BY a.started_at, a.rowid`,
  )
  .all();
const docs = db.prepare("SELECT title, kind, version FROM documents").all();
writeFileSync(join(out, "summary.json"), JSON.stringify({ result, runs, docs }, null, 2));
console.log(
  JSON.stringify({
    result,
    agentRuns: runs.length,
    failed: runs.filter((r) => r.status !== "completed").length,
    costUsd: runs.reduce((s, r) => s + (r.cost_usd ?? 0), 0).toFixed(3),
    byPurpose: Object.entries(
      runs.reduce((m, r) => {
        const k = r.purpose || "project";
        m[k] = (m[k] ?? 0) + (r.cost_usd ?? 0);
        return m;
      }, {}),
    ),
    minutes: ((Date.now() - t0) / 60000).toFixed(1),
  }),
);

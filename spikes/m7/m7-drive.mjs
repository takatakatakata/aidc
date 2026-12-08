// M7 の段階の終わりの確認：実際のAIで、更新（保存データの移行）→ プロジェクトの実行と途中のバックアップ → 相談役に頼んだ復元 → 再開して完了、を通しで確かめる。
//  1. M5 のコードで作った保存データ（packages/store/fixtures/m5.sql、版11）をデータ領域に置いてから M7 を起動する。
//     移行の前のバックアップ（更新の前）ができ、最新の版になり、前の版のプロジェクトが読めることを確かめる。
//     前の版で計画書の確認待ちだったプロジェクト（試験用の応答で作ったもの）は、CEOが中止して部署を空ける。
//  2. 新しいプロジェクトを実際のAIで進め、最初のステップが終わったところで手動のバックアップを作る。そのまま完了まで進める。
//  3. 相談役に、途中のバックアップから復元するよう頼む（実際のAI）。出た案を確かめて実行し、プロジェクトが途中に戻ることを確かめる。
//  4. 戻ったプロジェクトが続きから動き、完了まで進むことを確かめる。
// CEOの判断は API から行う。
//   pnpm build && node spikes/m7/m7-drive.mjs
// 出力：spikes/m7/out/drive/（log.json に経過、record/ に記録、data/ にデータ領域、shots/ に画面）
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const out = join(import.meta.dirname, "out", "drive");
rmSync(out, { recursive: true, force: true });
for (const d of ["record", "data", "shots"]) mkdirSync(join(out, d), { recursive: true });
const dataDir = join(out, "data");

// 1. 前の版の保存データを置く
const sql = readFileSync(join(root, "packages", "store", "fixtures", "m5.sql"), "utf8");
const oldVersion = Number(/保存データの版 (\d+)/.exec(sql)?.[1]);
const pre = new DatabaseSync(join(dataDir, "aidc.sqlite"));
pre.exec(sql);
pre.close();

const LIMIT_MS = 50 * 60_000;
const log = [];
const t0 = Date.now();
const note = (kind, detail = {}) => {
  const e = { at: Math.round((Date.now() - t0) / 1000), kind, ...detail };
  log.push(e);
  console.log(JSON.stringify(e).slice(0, 400));
  writeFileSync(join(out, "log.json"), JSON.stringify(log, null, 2));
};
const checks = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok: Boolean(ok), detail });
  note(ok ? "pass" : "FAIL", { name, detail });
};

const app = await electron.launch({
  args: [join(root, "apps", "desktop")],
  env: {
    ...process.env,
    PATH: `${join(homedir(), ".local", "bin")}:${process.env.PATH}`,
    AIDC_DATA_DIR: dataDir,
    AIDC_AGENT: "claude-code",
    AIDC_RECORD_DIR: join(out, "record"),
  },
});
const win = await app.firstWindow();
await win.setViewportSize({ width: 1440, height: 900 });
const req = async (method, path, body) => {
  const r = await win.evaluate(([m, p, b]) => window.aidc.request(m, p, b), [method, path, body]);
  if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
let shotN = 0;
const shot = (name) => win.screenshot({ path: join(out, "shots", `${String(shotN++).padStart(2, "0")}-${name}.png`) });

/** CEOへの依頼に応える。完了・中止まで、または until が真になるまで回す */
async function drive(pid, label, until) {
  let lastSig = "";
  while (Date.now() - t0 < LIMIT_MS) {
    await win.waitForTimeout(3000);
    const [pp, inbox] = await Promise.all([req("GET", `/api/projects/${pid}`), req("GET", "/api/inbox")]);
    const sig = JSON.stringify([pp.status, pp.run?.phase, pp.stepsDone, pp.paused]);
    if (sig !== lastSig) {
      lastSig = sig;
      note("state", {
        label,
        s: `${pp.status}/${pp.run?.phase}/${pp.stepsDone}of${pp.stepsTotal}${pp.paused ? "/paused" : ""}`,
      });
    }
    if (pp.status === "completed" || pp.status === "cancelled") return pp;
    if (until && (await until(pp))) return pp;
    for (const r of inbox.filter((x) => x.status === "open" && x.projectId === pid)) {
      let decision;
      if (r.kind === "plan_review") decision = { decision: "approve", approvalStepIds: [] };
      else if (r.kind === "completion_approval" || r.kind === "stage_approval") decision = { decision: "approve" };
      else if (r.kind === "question")
        decision = { decision: "answer", comment: "おまかせします。目標・合格条件を満たす範囲で判断してください。" };
      else if (r.kind === "staffing") decision = { decision: "proceed" };
      else if (r.kind === "decision") decision = { decision: "choose", choice: 0 };
      else decision = { decision: "acknowledge" };
      await req("POST", `/api/requests/${r.id}/decide`, { ...decision, version: r.version });
      note("decision", { label, kind: r.kind, decision: decision.decision });
    }
  }
  throw new Error(`${label}：時間内に終わりませんでした`);
}

let result = "error";
try {
  await win.locator(".of-canvas").waitFor();
  const health = await req("GET", "/api/health");
  if (!health.agent.available || health.agent.loggedIn === false) throw new Error("Claude Code が使えません");
  note("started", { agent: health.agent.version, schema: health.store.schemaVersion });

  // 1. 移行の確認
  const backups0 = (await req("GET", "/api/data/backups")).backups;
  const upd = backups0.find((b) => b.reason === "update");
  check("移行の前にバックアップを作った", upd && upd.schemaVersion === oldVersion, upd);
  const projects0 = await req("GET", "/api/projects");
  check(
    "前の版のプロジェクトを読める",
    projects0.some((p) => p.title.includes("良い議事録の書き方")) &&
      projects0.some((p) => p.title === "下書きのままのプロジェクト"),
    projects0.map((p) => `${p.title}（${p.status}）`),
  );
  const old = projects0.find((p) => p.status === "requested");
  if (old) {
    const d = await req("GET", `/api/projects/${old.id}`);
    await req("POST", `/api/projects/${old.id}/cancel`, { version: d.version, reason: "M7の確認のため" });
    await drive(old.id, "前の版");
    note("old-cancelled", { title: old.title });
  }
  await shot("migrated");

  // 2. 新しいプロジェクトを実際のAIで進め、途中でバックアップを作る
  const org = await req("GET", "/api/org");
  const planning = org.departments.find((d) => !d.dissolved && d.managerId);
  const p = await req("POST", "/api/projects", {
    title: "新人向けの『報告・連絡・相談』の早見表",
    body: "新しく入った社員が、上司への報告・連絡・相談をいつ・どう行うかを確かめられる早見表を作る。",
    goal: "報告・連絡・相談それぞれ3〜4項目。1項目は1行。社内の誰でも使える一般的な内容にする。",
    completionApproval: true,
  });
  await req("POST", `/api/projects/${p.id}/request`, { departmentId: planning.id, version: p.version });
  note("requested", { id: p.id, dept: planning.name });
  const mid = await drive(p.id, "1回目", (pp) => pp.stepsDone >= 1 && pp.stepsDone < pp.stepsTotal);
  const midBackup = await req("POST", "/api/data/backups");
  note("mid-backup", { id: midBackup.id, stepsDone: mid.stepsDone, stepsTotal: mid.stepsTotal });
  await shot("mid");
  const done1 = await drive(p.id, "1回目");
  check("1回目が完了した", done1.status === "completed", `${done1.status} ${done1.stepsDone}/${done1.stepsTotal}`);

  // 3. 相談役に復元を頼む
  const threads = await req("GET", "/api/advisor/threads");
  const th = threads[0]?.id ?? (await req("POST", "/api/advisor/threads")).id;
  await req("POST", `/api/advisor/threads/${th}/messages`, {
    body: `プロジェクトの途中で作った手動のバックアップ（${midBackup.id}）から復元したいです。案を出してください。`,
  });
  let proposal;
  for (let i = 0; i < 200 && !proposal; i++) {
    await win.waitForTimeout(3000);
    const d = await req("GET", `/api/advisor/threads/${th}`);
    proposal = d.proposals?.find((x) => x.status === "open");
    if (proposal) note("advisor-reply", { bodies: d.messages.slice(-3).map((m) => m.body.slice(0, 300)) });
  }
  check(
    "相談役が復元の案を出した",
    proposal?.ops?.length === 1 && proposal.ops[0].kind === "restore_backup",
    proposal?.ops,
  );
  await shot("proposal");
  const executed = await req("POST", `/api/proposals/${proposal.id}/execute`, { version: proposal.version });
  note("restored", {
    backup: executed.restore?.backup?.id,
    before: executed.restore?.before?.id,
    schema: executed.restore?.schemaVersion,
    login: executed.restore?.login,
    folders: executed.restore?.folders,
  });
  check("案のバックアップで復元した", executed.restore?.backup?.id === midBackup.id, executed.restore?.backup?.id);
  const back = await req("GET", `/api/projects/${p.id}`);
  check(
    "プロジェクトが途中に戻った",
    back.status === "requested" && back.stepsDone === mid.stepsDone,
    `${back.status} ${back.stepsDone}/${back.stepsTotal}`,
  );
  const backups1 = (await req("GET", "/api/data/backups")).backups;
  check(
    "復元の直前のバックアップが残った",
    backups1.some((b) => b.reason === "restore"),
    backups1.map((b) => b.reason),
  );
  await shot("restored");

  // 4. 続きから完了まで
  const done2 = await drive(p.id, "復元後");
  check(
    "復元後に続きから完了した",
    done2.status === "completed",
    `${done2.status} ${done2.stepsDone}/${done2.stepsTotal}`,
  );
  await shot("done");
  result = checks.every((c) => c.ok) ? "pass" : "fail";
} catch (e) {
  note("error", { error: String(e?.stack ?? e) });
}
writeFileSync(
  join(out, "result.json"),
  JSON.stringify({ result, minutes: ((Date.now() - t0) / 60000).toFixed(1), checks }, null, 2),
);
note("result", { result });
await app.close();

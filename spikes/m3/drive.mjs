// M3 の段階の終わりの確認：実際のAIで、権限と決裁（T2）と、作業中の強制終了からの復旧（T3）を確かめる。
// 部署の許可範囲をWeb検索・閲覧だけ、部長の決裁範囲を空にして、Webで調べるプロジェクトを依頼する。
// メンバーはWebを使えないため部長に申請し、部長は決裁範囲の外なのでCEOに決裁を依頼する（CEOは画面で許可する）。
// 計画の承認後に中断して作業が始まらないことを確かめてから再開し、メンバーがWebで調べている途中で
// アプリを強制終了（SIGKILL）して起動し直し、続きから進んで成果が二重に登録されないことを確かめる。
//   pnpm build && node spikes/m3/drive.mjs
// 出力：spikes/m3/out/（record/ に記録、shots/ に画面、log.json に経過、data/ にデータ領域、summary.json）
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const out = join(import.meta.dirname, "out");
rmSync(out, { recursive: true, force: true });
for (const d of ["record", "shots", "data"]) mkdirSync(join(out, d), { recursive: true });
const dbPath = join(out, "data", "aidc.sqlite");

const PROJECT = {
  title: "Claude Code の権限モードを公式ドキュメントで調べて一覧にする",
  body: "Claude Code の --permission-mode に指定できる値を、Anthropic の公式ドキュメントで調べ、値ごとの意味を一覧にまとめる。Webで調べる必要がある。",
  goal: "値ごとに1行の説明があり、出典として公式ドキュメントのURLが付いている。推測で書いた項目がない。",
  completionApproval: false,
};
const LIMIT_MS = 40 * 60_000;
const STALL_MS = 4 * 60_000;

const log = [];
const t0 = Date.now();
const note = (kind, detail = {}) => {
  const e = { at: Math.round((Date.now() - t0) / 1000), kind, ...detail };
  log.push(e);
  console.log(JSON.stringify(e));
  writeFileSync(join(out, "log.json"), JSON.stringify(log, null, 2));
};

let app;
let win;
let shotNo = 0;
const shot = (name) =>
  win.screenshot({ path: join(out, "shots", `${String(++shotNo).padStart(2, "0")}-${name}.png`) }).catch(() => {});
const req = (method, path, body) =>
  win.evaluate(([m, p, b]) => window.aidc.request(m, p, b), [method, path, body]).then((r) => r.body);

async function launch() {
  app = await electron.launch({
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
  win = await app.firstWindow();
  win.on("pageerror", (e) => note("page-error", { error: String(e) }));
  await win.getByRole("heading", { name: "AIDC" }).waitFor();
}

const query = (sql, ...args) => {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare(sql).all(...args);
  } finally {
    db.close();
  }
};

/** 決裁依頼を画面で決める（受信箱のカードで「許可する」を選んで決定） */
async function decideOnScreen(r) {
  const panel = win.getByRole("region", { name: "Message" });
  if (!(await panel.isVisible()))
    await win
      .getByRole("button", { name: /受信箱/ })
      .first()
      .click();
  await panel.getByRole("button", { name: /受信箱/ }).click();
  const card = win.getByRole("article", { name: new RegExp(r.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) }).first();
  await card.waitFor();
  await shot("decision");
  await card.getByRole("radio", { name: /許可する/ }).check();
  await card.getByRole("textbox").fill("公式ドキュメントの閲覧に限って許可します。");
  await card.getByRole("button", { name: "決定する" }).click();
  await card.getByRole("radio").first().waitFor({ state: "detached" });
}

let result = "timeout";
const checks = {};
try {
  // 1. 初期データを作ってから、部署の許可範囲をWebだけ、部長の決裁範囲を空にする
  await launch();
  const health = await req("GET", "/api/health");
  note("health", { agent: health.agent });
  if (!health.agent.available || health.agent.loggedIn === false) throw new Error("Claude Code が使えません");
  await app.close();
  {
    const db = new DatabaseSync(dbPath);
    db.prepare(`UPDATE departments SET allowed = '["web"]'`).run();
    db.prepare(`UPDATE employees SET decision_range = '[]' WHERE position = 'manager'`).run();
    db.close();
  }
  await launch();

  // 2. プロジェクトを作って依頼する
  const p = await req("POST", "/api/projects", PROJECT);
  const org = await req("GET", "/api/org");
  const dept = org.departments[0];
  await req("POST", `/api/projects/${p.id}/request`, { departmentId: dept.id, version: p.version });
  note("requested", { projectId: p.id, allowed: dept.allowed, range: dept.decisionRange });

  let lastSig = "";
  let lastProgress = Date.now();
  let killed = false;
  let pausedChecked = false;
  let nudged = 0;
  while (Date.now() - t0 < LIMIT_MS) {
    await win.waitForTimeout(3000);
    const [proj, inbox, o] = await Promise.all([
      req("GET", `/api/projects/${p.id}`),
      req("GET", "/api/inbox"),
      req("GET", "/api/org"),
    ]);
    const working = o.employees.filter((e) => e.state === "作業中").map((e) => e.handle);
    const tasks = proj.run?.tasks ?? [];
    const sig = JSON.stringify([
      proj.run?.phase,
      proj.stepsDone,
      tasks.map((t) => [t.status, t.state]),
      proj.run?.usage.runs,
    ]);
    if (sig !== lastSig) {
      lastSig = sig;
      lastProgress = Date.now();
      note("state", {
        phase: proj.run?.phase,
        steps: `${proj.stepsDone}/${proj.stepsTotal}`,
        runs: proj.run?.usage.runs,
        working,
        tasks: tasks.map((t) => ({ state: t.state, reason: t.stateReason, grants: t.grants })),
      });
    }
    if (proj.status === "completed" || proj.status === "cancelled") {
      result = proj.status;
      await shot("finished");
      break;
    }

    // 3. 計画の承認の直後に中断し、作業が始まらないことを確かめてから再開する
    if (!pausedChecked && proj.run?.phase === "running" && working.length === 0) {
      pausedChecked = true;
      const before = query("SELECT count(*) AS n FROM agent_runs")[0].n;
      const paused = await req("POST", `/api/projects/${p.id}/pause`, { version: proj.version });
      await win.waitForTimeout(15_000);
      const after = query("SELECT count(*) AS n FROM agent_runs")[0].n;
      const running = query("SELECT count(*) AS n FROM agent_runs WHERE status = 'running'")[0].n;
      checks.pause = { runsBefore: before, runsAfter15s: after, runningDuringPause: running };
      note("paused", checks.pause);
      await req("POST", `/api/projects/${p.id}/resume`, { version: paused.version });
      note("resumed");
      continue;
    }

    // 4. メンバーがWebで調べている途中で強制終了し、起動し直す
    if (!killed) {
      const live = query(
        `SELECT a.id, a.pid, a.started_at, e.handle, a.permissions FROM agent_runs a JOIN employees e ON e.id = a.employee_id
          WHERE a.status = 'running' AND e.position = 'member' AND a.permissions LIKE '%web%'`,
      )[0];
      if (live && Date.now() - Date.parse(live.started_at) > 25_000) {
        killed = true;
        await shot("before-kill");
        const docsBefore = query("SELECT count(*) AS n FROM document_versions")[0].n;
        note("kill", { agentRun: live.id, pid: live.pid, handle: live.handle, docsBefore });
        app.process().kill("SIGKILL");
        await new Promise((r) => setTimeout(r, 2000));
        const alive = (() => {
          try {
            process.kill(live.pid, 0);
            return true;
          } catch {
            return false;
          }
        })();
        await launch();
        const after = query("SELECT status, reason FROM agent_runs WHERE id = ?", live.id)[0];
        let leftoverStopped = !alive;
        try {
          process.kill(live.pid, 0);
        } catch {
          leftoverStopped = true;
        }
        checks.kill = { claudeAliveAfterKill: alive, agentRunAfterRestart: after, leftoverStopped };
        note("restarted", checks.kill);
        await shot("after-restart");
        lastProgress = Date.now();
        continue;
      }
    }

    const open = inbox.find((r) => r.status === "open");
    if (open) {
      let decision;
      if (open.kind === "decision") {
        await decideOnScreen(open);
        decision = "許可する（画面）";
      } else if (open.kind === "plan_review") {
        await req("POST", `/api/requests/${open.id}/decide`, {
          decision: "approve",
          version: open.version,
          approvalStepIds: [],
        });
        decision = "approve";
      } else if (open.kind === "question") {
        await req("POST", `/api/requests/${open.id}/decide`, {
          decision: "answer",
          comment: "おまかせします。目標・合格条件を満たす範囲で判断してください。",
          version: open.version,
        });
        decision = "answer";
      } else if (open.kind === "report") {
        await req("POST", `/api/requests/${open.id}/decide`, { decision: "acknowledge", version: open.version });
        decision = "acknowledge";
      } else {
        await req("POST", `/api/requests/${open.id}/decide`, { decision: "approve", version: open.version });
        decision = "approve";
      }
      note("decision", { kind: open.kind, title: open.title, body: open.body, options: open.options, decision });
      lastProgress = Date.now();
      continue;
    }
    if (working.length === 0 && Date.now() - lastProgress > STALL_MS) {
      if (nudged >= 2) {
        result = "stalled";
        break;
      }
      nudged++;
      await shot("stalled");
      await req("POST", `/api/rooms/${dept.id}/messages`, { body: "@misaki 状況を確認して、次に進めてください。" });
      note("intervention", { reason: "進まなくなったため、CEOが部屋で促した" });
      lastProgress = Date.now();
    }
  }
} catch (e) {
  result = "error";
  note("error", { error: String(e?.stack ?? e) });
  await shot("error");
} finally {
  note("finished", { result });
  await app?.close().catch(() => {});
}

// 5. 記録をまとめる
const summary = {
  result,
  checks,
  runs: query(
    `SELECT a.started_at, a.ended_at, e.handle, a.model, a.status, a.reason, a.error, a.cost_usd, a.permissions, a.connector, a.settings_version
       FROM agent_runs a JOIN employees e ON e.id = a.employee_id ORDER BY a.started_at`,
  ),
  permissionRequests: query("SELECT capability, status, reason, decided_by, ceo_request_id FROM permission_requests"),
  decisions: query("SELECT kind, title, status, choice, comment FROM ceo_requests ORDER BY created_at"),
  documents: query(
    `SELECT d.title, d.kind, count(v.version) AS versions FROM documents d JOIN document_versions v ON v.document_id = d.id
      GROUP BY d.id ORDER BY d.created_at`,
  ),
  reports: query(
    "SELECT s.seq, t.attempt, t.status, t.grants, t.tries, length(t.report) AS reportLength FROM tasks t JOIN plan_steps s ON s.id = t.step_id",
  ),
  history: query(
    "SELECT kind, summary, device FROM history WHERE kind IN ('recovered', 'permission_approved', 'permission_denied', 'ceo_decision', 'project_paused', 'project_resumed') ORDER BY id",
  ),
  totalCostUsd: query("SELECT sum(cost_usd) AS c FROM agent_runs")[0].c,
  minutes: Math.round((Date.now() - t0) / 60_000),
};
writeFileSync(join(out, "summary.json"), JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ result, checks, minutes: summary.minutes, cost: summary.totalCostUsd }));

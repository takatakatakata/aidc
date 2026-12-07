// M2 の段階の終わりの確認（T4）：実際のAIでテストプロジェクトを最後まで進める。
// アプリ（Electron）を画面から操作し、CEOの判断も画面から行う。AIの出力は AIDC_RECORD_DIR に記録する。
//   pnpm build && node spikes/m2/t4-drive.mjs
// 出力：spikes/m2/out/t4/（record/ に記録、shots/ に画面、log.json に経過、data/ にデータ領域）
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const out = join(import.meta.dirname, "out", "t4");
rmSync(out, { recursive: true, force: true });
for (const d of ["record", "shots", "data"]) mkdirSync(join(out, d), { recursive: true });

const PROJECT = {
  title: "新人向けに『良い議事録の書き方』を1ページにまとめる",
  body: "今年入った新人が、会議のあとすぐに議事録を書けるようにしたい。要点・決定事項・宿題（担当と期限）の書き分けが分かる、1ページの手引きを作る。",
  goal: "A4で1ページに収まる。短い見本（架空の定例会議）が付いている。新人が読んで、見本と同じ形で議事録を書ける。",
};
const LIMIT_MS = 45 * 60_000;
const STALL_MS = 3 * 60_000;

const log = [];
const t0 = Date.now();
const note = (kind, detail) => {
  const e = { at: Math.round((Date.now() - t0) / 1000), kind, ...detail };
  log.push(e);
  console.log(JSON.stringify(e));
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
let shotNo = 0;
const shot = (name) => win.screenshot({ path: join(out, "shots", `${String(++shotNo).padStart(2, "0")}-${name}.png`) });
const req = (method, path, body) =>
  win.evaluate(([m, p, b]) => window.aidc.request(m, p, b), [method, path, body]).then((r) => r.body);
win.on("pageerror", (e) => note("page-error", { error: String(e) }));

async function openInbox() {
  const panel = win.getByRole("region", { name: "Message" });
  if (!(await panel.isVisible())) await win.getByRole("button", { name: /受信箱/ }).click();
  await panel.getByRole("button", { name: /受信箱/ }).click();
}

async function decide(r, stageReturns) {
  await openInbox();
  const card = win.getByRole("article", { name: new RegExp(escapeRe(r.title)) }).first();
  await card.waitFor();
  if (r.kind === "plan_review") {
    await card.getByRole("button", { name: "計画書を確認する" }).click();
    const dialog = win.getByRole("dialog", { name: /計画(書|の変更)の確認/ });
    await dialog.getByRole("table").waitFor();
    const boxes = dialog.getByRole("checkbox");
    const n = await boxes.count();
    let checked = 0;
    for (let i = 0; i < n; i++) if (await boxes.nth(i).isChecked()) checked++;
    // 承認段階を少なくとも1つ通す（部長が提案しなければ、これから行うステップの最後から2つ目に付ける）
    if (checked === 0 && n > 0) await boxes.nth(Math.max(0, n - 2)).check();
    await shot("plan-review");
    const plan = await req("GET", `/api/projects/${r.projectId}`);
    const reviewed = plan.run?.proposedPlan ?? plan.run?.plan;
    note("plan", {
      revision: reviewed?.revision,
      change: Boolean(plan.run?.proposedPlan),
      steps: reviewed?.steps.map((s) => ({
        seq: s.seq,
        title: s.title,
        status: s.status,
        needsApproval: s.needsApproval,
      })),
      proposedApprovals: checked,
    });
    await dialog.getByRole("button", { name: "承認する" }).click();
    await dialog.waitFor({ state: "detached" });
    return "approve";
  }
  if (r.kind === "stage_approval") {
    await shot("stage-approval");
    if (stageReturns.count === 0) {
      stageReturns.count++;
      await card
        .getByRole("textbox")
        .fill(
          "見本の議事録に「次回までの宿題」の担当者と期限が入っているか、もう一度確かめてください。入っていなければ足してください。",
        );
      await card.getByRole("button", { name: "差し戻す" }).click();
      return "return";
    }
    await card.getByRole("button", { name: "承認する" }).click();
    return "approve";
  }
  if (r.kind === "completion_approval") {
    await shot("completion-approval");
    await card.getByRole("button", { name: "承認する" }).click();
    return "approve";
  }
  if (r.kind === "question") {
    await card.getByRole("textbox").fill("おまかせします。目標・合格条件を満たす範囲で判断してください。");
    await card.getByRole("button", { name: "回答する" }).click();
    return "answer";
  }
  await card.getByRole("button", { name: "確認しました" }).click();
  return "acknowledge";
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

let projectId;
let result = "timeout";
try {
  await win.getByRole("heading", { name: "AIDC" }).waitFor();
  const health = await req("GET", "/api/health");
  note("health", { agent: health.agent });
  if (!health.agent.available || health.agent.loggedIn === false) throw new Error("Claude Code が使えません");

  // CEO：プロジェクトを作成して企画部に依頼する
  await win.getByRole("button", { name: "プロジェクトを作成" }).first().click();
  await win.getByLabel("プロジェクト名").fill(PROJECT.title);
  await win.getByLabel("内容").fill(PROJECT.body);
  await win.getByLabel("目標・合格条件").fill(PROJECT.goal);
  await win.getByRole("button", { name: "作成する" }).click();
  await win.getByRole("button", { name: "部署に依頼" }).click();
  await win.getByRole("radio", { name: /企画部/ }).check();
  await win.getByRole("button", { name: "依頼する" }).click();
  await win.getByRole("button", { name: "部署の部屋を開く" }).click();
  projectId = (await req("GET", "/api/projects"))[0].id;
  note("requested", { projectId });

  const stageReturns = { count: 0 };
  let lastProgress = Date.now();
  let lastSig = "";
  let nudged = 0;
  while (Date.now() - t0 < LIMIT_MS) {
    await win.waitForTimeout(3000);
    const [p, inbox, org] = await Promise.all([
      req("GET", `/api/projects/${projectId}`),
      req("GET", "/api/inbox"),
      req("GET", "/api/org"),
    ]);
    const working = org.employees.filter((e) => e.state === "作業中").map((e) => e.handle);
    const sig = JSON.stringify([p.run?.phase, p.stepsDone, p.run?.tasks.map((t) => t.status), p.run?.usage.runs]);
    if (sig !== lastSig) {
      lastSig = sig;
      lastProgress = Date.now();
      note("state", { phase: p.run?.phase, steps: `${p.stepsDone}/${p.stepsTotal}`, runs: p.run?.usage.runs, working });
    }
    if (p.status === "completed") {
      result = "completed";
      await shot("completed");
      break;
    }
    const open = inbox.find((r) => r.status === "open");
    if (open) {
      const d = await decide(open, stageReturns);
      note("decision", { kind: open.kind, title: open.title, decision: d });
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
      const dept = org.departments[0];
      await req("POST", `/api/rooms/${dept.id}/messages`, {
        body: "@misaki 状況を確認して、次に進めてください。",
      });
      note("intervention", { reason: "進まなくなったため、CEOが部屋で促した" });
      lastProgress = Date.now();
    }
  }
  await win.getByRole("button", { name: "プロジェクト", exact: true }).click();
  await shot("projects");
} catch (e) {
  result = "error";
  note("error", { error: String(e?.stack ?? e) });
  await shot("error").catch(() => {});
} finally {
  note("finished", { result });
  await app.close();
}

// 実行ごとの記録（使用量・失敗）をまとめる
const db = new DatabaseSync(join(out, "data", "aidc.sqlite"), { readOnly: true });
const runs = db
  .prepare(
    `SELECT a.started_at, a.ended_at, e.handle, a.model, a.effort, a.status, a.error, a.cost_usd FROM agent_runs a
      JOIN employees e ON e.id = a.employee_id ORDER BY a.started_at, a.rowid`,
  )
  .all();
const messages = db.prepare("SELECT kind, sender_id, body, cleared_at FROM messages ORDER BY created_at, rowid").all();
const tasks = db.prepare("SELECT step_id, attempt, status, review FROM tasks ORDER BY created_at").all();
const steps = db
  .prepare("SELECT seq, title, status, return_count, needs_approval FROM plan_steps ORDER BY plan_id, seq")
  .all();
const docs = db.prepare("SELECT title, kind, version FROM documents").all();
writeFileSync(join(out, "summary.json"), JSON.stringify({ result, runs, steps, tasks, docs, messages }, null, 2));
console.log(
  JSON.stringify({
    result,
    agentRuns: runs.length,
    failed: runs.filter((r) => r.status !== "completed").length,
    costUsd: runs.reduce((s, r) => s + (r.cost_usd ?? 0), 0).toFixed(3),
    minutes: ((Date.now() - t0) / 60000).toFixed(1),
  }),
);

// M17 段階Aの終わりの確認（実際のAI、1回）。小さな Vite と React のアプリを頼み、部長が正しい動かし方を添えるか、
// 完了の承認の前に「動かしてみる」で開けるか、送った気づきと画面の写しを部長が受け取って直すかを見る。
//   pnpm build && node spikes/m17/drive.mjs          出力：spikes/m17/out/real/
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const { generateLook, newSeed } = await import(join(root, "packages/shared/src/index.ts"));
const out = join(import.meta.dirname, "out", "real");
rmSync(out, { recursive: true, force: true });
for (const d of ["record", "data"]) mkdirSync(join(out, d), { recursive: true });

const LIMIT_MS = 45 * 60_000;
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
    AIDC_VAULT: "memory",
  },
});
const win = await app.firstWindow();
const req = async (method, path, body) => {
  const r = await win.evaluate(([m, p, b]) => window.aidc.request(m, p, b), [method, path, body]);
  if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

const PROJECT = {
  title: "割り勘の計算",
  body: "Vite と React と TypeScript で、1画面の小さな Web アプリを作る。合計金額と人数を入れると、1人いくらになるか（100円単位で切り上げ）と、集めすぎになる金額を表示する。最後に入れた人数は、次に開いたときも残る。スマホの幅でも使えるようにする。ライブラリは npm で入れる（Vite、React、TypeScript に必要なものだけ）。計画は1〜2ステップの小さなものにする。",
  goal: "npm run build が通る。合計 5000 円・3人で、1人 1700 円、集めすぎ 100 円と表示される。CEO が「動かしてみる」で開いて触れる。",
};

let usageBefore;
let usageAfter;
let runId;
let result = "未実行";
let tried = false;
let sentAt = 0;
let firstApproval;

/** 動かしてみて、触って、（1回目は）気づいたことを送る */
async function tryIt(id, last) {
  const info = await req("GET", `/api/projects/${id}/try`);
  note("launches", { launches: info.launches, note: info.note });
  if (!info.launches.length) return;
  const opened = app.waitForEvent("window", { predicate: (w) => w.url().includes("try="), timeout: 300_000 });
  await req("POST", `/api/projects/${id}/try`, { index: 0 });
  const tw = await opened.catch(() => undefined);
  const { session } = await req("GET", `/api/projects/${id}/try`);
  note("session", { state: session?.state, error: session?.error, log: session?.log });
  if (!tw) return;
  await tw.waitForTimeout(3000);
  const shot = await app.evaluate(async ({ webContents }) => {
    const w = webContents.getAllWebContents().find((x) => x.getURL().startsWith("http://127.0.0.1:"));
    return (
      w && {
        png: (await w.capturePage()).toPNG().toString("base64"),
        text: await w.executeJavaScript("document.body.innerText"),
      }
    );
  });
  if (shot) writeFileSync(join(out, last ? "app-2.png" : "app-1.png"), Buffer.from(shot.png, "base64"));
  note("app", { text: shot?.text });
  if (!last) {
    await tw.getByRole("button", { name: "部長に送る" }).click();
    const panel = tw.getByRole("complementary");
    await panel
      .getByLabel("どこが、どうなっていてほしいか")
      .fill("画面の一番下に、この写しに出ている見出しと同じ文を、小さくもう一度入れてください。");
    await panel.getByRole("button", { name: /送る$/ }).click();
    await panel.getByText("部長に送りました").waitFor();
  }
  await tw
    .getByRole("button", { name: "終える" })
    .click()
    .catch(() => {});
  await win.waitForTimeout(1000);
}

try {
  await win.getByRole("heading", { name: "AIDC" }).waitFor();
  const health = await req("GET", "/api/health");
  if (!health.agent.available || health.agent.loggedIn === false) throw new Error("Claude Code が使えません");
  {
    const settings = await req("GET", "/api/settings");
    await req("POST", "/api/settings", {
      values: { "access.capabilities": "web,command,browser,packages" },
      version: settings.version,
    });
    usageBefore = await req("GET", "/api/usage");
    const dev = await req("POST", "/api/departments", { name: "開発部", domain: "社内ツールの開発" });
    const hire = (position, role, name, kana, handle, skill, gender) =>
      req("POST", "/api/employees", {
        departmentId: dev.id,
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
      });
    await hire(
      "manager",
      "management",
      "石田 航",
      "いしだ わたる",
      "wataru",
      "変更は小さく区切り、確認方法を先に決める。",
      "男性",
    );
    await hire("member", "development", "森 ひなた", "もり ひなた", "hinata", "画面とサーバーを作るのが得意。", "女性");
    const people = (await req("GET", "/api/org")).employees.filter((e) => e.departmentId === dev.id);
    await req("POST", `/api/departments/${dev.id}/capabilities`, {
      people: people.map((e) => ({
        id: e.id,
        version: e.version,
        capabilities: ["web", "command", "browser", "packages"],
      })),
    });

    const p = await req("POST", "/api/projects", { ...PROJECT, completionApproval: true });
    await req("POST", `/api/projects/${p.id}/request`, { departmentId: dev.id, version: p.version });
    note("requested", { id: p.id });
  }
  const p = (await req("GET", "/api/projects")).find((x) => x.title === PROJECT.title);
  let lastSig = "";
  while (Date.now() - t0 < LIMIT_MS) {
    await win.waitForTimeout(3000);
    const [pd, inbox] = await Promise.all([req("GET", `/api/projects/${p.id}`), req("GET", "/api/inbox")]);
    runId = pd.run?.id ?? runId;
    const steps = pd.run?.plan?.steps.map((s) => `${s.seq}:${s.status}`).join(",");
    const sig = JSON.stringify([pd.status, pd.run?.phase, steps]);
    if (sig !== lastSig) {
      lastSig = sig;
      note("state", { phase: pd.run?.phase, steps });
    }
    if (pd.status === "completed" || pd.status === "cancelled") {
      result = pd.status;
      break;
    }
    firstApproval ??= inbox.find((x) => x.kind === "completion_approval" && x.status === "open")?.id;
    for (const r of inbox.filter((x) => x.status === "open" && (!x.projectId || x.projectId === p.id))) {
      let decision;
      if (r.kind === "plan_review") decision = { decision: "approve", approvalStepIds: [] };
      else if (r.kind === "completion_approval") {
        if (!tried) {
          tried = true;
          await tryIt(p.id);
          // 承認せずに、部長が気づきを受け取って動くかを見る
          sentAt = Date.now();
          continue;
        }
        // 直したあとの報告が出るまで待つ（出なければ10分で承認する）
        if (r.id === firstApproval && Date.now() - sentAt < 10 * 60_000) continue;
        await tryIt(p.id, true);
        decision = { decision: "approve" };
      } else if (r.kind === "question")
        decision = { decision: "answer", comment: "おまかせします。目標・合格条件を満たす範囲で判断してください。" };
      else if (r.kind === "staffing") decision = { decision: "proceed" };
      else if (r.kind === "decision") decision = { decision: "choose", choice: 0 };
      else if (r.kind === "application") {
        const type = r.application?.type ?? "service";
        decision =
          type === "service" ? { decision: "return", comment: "使わずに進めてください。" } : { decision: "approve" };
      } else decision = { decision: "acknowledge" };
      note("decision", {
        kind: r.kind,
        title: r.title,
        body: String(r.body ?? "").slice(0, 400),
        application: r.application,
        decision: decision.decision,
      });
      await req("POST", `/api/requests/${r.id}/decide`, { ...decision, version: r.version });
    }
  }
  if (result === "未実行") result = "timeout";
  usageAfter = await req("GET", "/api/usage");
} catch (e) {
  note("error", { error: String(e?.stack ?? e) });
} finally {
  note("finished", { result });
  await app.close();
}

const db = new DatabaseSync(join(out, "data", "aidc.sqlite"), { readOnly: true });
const runs = db
  .prepare(
    `SELECT e.handle, a.status, a.error, a.cost_usd, a.model,
       (julianday(a.ended_at) - julianday(a.started_at)) * 1440 AS minutes
       FROM agent_runs a JOIN employees e ON e.id = a.employee_id WHERE a.run_id = ? ORDER BY a.started_at, a.rowid`,
  )
  .all(runId ?? "");
const summary = {
  result,
  wallMinutes: ((Date.now() - t0) / 60000).toFixed(1),
  costUsd: runs.reduce((s, r) => s + (r.cost_usd ?? 0), 0).toFixed(3),
  launch: db.prepare("SELECT summary, data FROM history WHERE kind = 'tool:set_launch'").all(),
  messages: db
    .prepare("SELECT kind, body FROM messages WHERE run_id = ? ORDER BY created_at DESC LIMIT 12")
    .all(runId ?? ""),
  usageBefore,
  usageAfter,
  runs,
};
writeFileSync(join(out, "summary.json"), JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ ...summary, runs: runs.length, usageBefore: undefined, usageAfter: undefined }, null, 1));

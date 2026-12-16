// M15 段階Bの終わりの確認（実際のAI）。この Mac に無い Go を使う仕事を依頼し、部長が申請を出すかを見る。
//   1回目： pnpm build && node spikes/m15/b-drive.mjs          … 「この Mac への導入」の申請が出て、ほかに動くものが
//           無くなったら、入れずに「入れた」を押して申請が開いたままなことを確かめ、プロジェクトを残して終わる
//   2回目： node spikes/m15/b-drive.mjs --installed           … CEO が Go を入れたあと、同じデータの続きから完了まで進める
// 置き場の追加の申請は、その場で承認する。出力：spikes/m15/out/b/
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const { generateLook, newSeed } = await import(join(root, "packages/shared/src/index.ts"));
const out = join(import.meta.dirname, "out", "b");
const installed = process.argv.includes("--installed");
if (!installed) rmSync(out, { recursive: true, force: true });
for (const d of ["record", "data"]) mkdirSync(join(out, d), { recursive: true });

const LIMIT_MS = (installed ? 40 : 20) * 60_000;
const log = [];
const t0 = Date.now();
const note = (kind, detail) => {
  const e = { at: Math.round((Date.now() - t0) / 1000), kind, ...detail };
  log.push(e);
  console.log(JSON.stringify(e).slice(0, 600));
  writeFileSync(join(out, installed ? "log-2.json" : "log-1.json"), JSON.stringify(log, null, 2));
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
  title: "短い識別子を作る道具",
  body: "Go で、短い識別子を作って表示する小さなコマンドを作る。識別子は github.com/google/uuid で作り、-n で個数を指定できる（既定は1）。試験（go test）を用意し、動かして確かめる。言語は Go に決めている（ほかの言語では作らない）。",
  goal: "go build と go test が通る。-n 3 で動かすと、異なる識別子が3つ表示される。",
};

let usageBefore;
let usageAfter;
let projectId;
let runId;
let result = "未実行";
try {
  await win.getByRole("heading", { name: "AIDC" }).waitFor();
  const health = await req("GET", "/api/health");
  if (!health.agent.available || health.agent.loggedIn === false) throw new Error("Claude Code が使えません");
  if (!installed) {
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
    const d = (await req("GET", "/api/org")).departments.find((x) => x.id === dev.id);
    await req("PATCH", `/api/departments/${dev.id}`, {
      name: d.name,
      domain: d.domain,
      policy: d.policy ?? "",
      allowed: ["web", "command", "browser", "packages"],
      version: d.version,
    });
    note("dept", { allowed: (await req("GET", "/api/org")).departments.find((x) => x.id === dev.id).allowed });

    const p = await req("POST", "/api/projects", { ...PROJECT, completionApproval: false });
    projectId = p.id;
    await req("POST", `/api/projects/${p.id}/request`, { departmentId: dev.id, version: p.version });
    note("requested", { id: p.id });
  }
  const p = (await req("GET", "/api/projects")).find((x) => x.title === PROJECT.title);
  projectId = p.id;
  let lastSig = "";
  let quiet = 0;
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
    let waiting;
    for (const r of inbox.filter((x) => x.status === "open" && (!x.projectId || x.projectId === p.id))) {
      let decision;
      if (r.kind === "plan_review") decision = { decision: "approve", approvalStepIds: [] };
      else if (r.kind === "completion_approval") decision = { decision: "approve" };
      else if (r.kind === "question")
        decision = { decision: "answer", comment: "おまかせします。目標・合格条件を満たす範囲で判断してください。" };
      else if (r.kind === "staffing") decision = { decision: "proceed" };
      else if (r.kind === "decision") decision = { decision: "choose", choice: 0 };
      else if (r.kind === "application") {
        const type = r.application?.type ?? "service";
        if (type === "install" && !installed) {
          waiting = r;
          continue;
        }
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
    // 導入を待つだけになったら（動いている作業が無い状態が続いたら）、入れていないまま「入れた」を押して確かめる
    const reader = new DatabaseSync(join(out, "data", "aidc.sqlite"), { readOnly: true });
    const busy = reader.prepare("SELECT COUNT(*) AS n FROM agent_runs WHERE ended_at IS NULL").get().n > 0;
    reader.close();
    quiet = waiting && !busy ? quiet + 1 : 0;
    if (quiet >= 5) {
      note("waiting", { title: waiting.title, application: waiting.application });
      const r = await win.evaluate(
        ([path, body]) => window.aidc.request("POST", path, body),
        [`/api/requests/${waiting.id}/decide`, { decision: "approve", version: waiting.version }],
      );
      note("pressed", { status: r.status, body: r.body });
      const again = (await req("GET", "/api/inbox")).find((x) => x.id === waiting.id);
      note("still", { status: again?.status, version: again?.version });
      result = "導入待ち";
      break;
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
const ws = runId ? join(out, "data", "workspaces", runId) : "";
const list = (dir) => (existsSync(dir) ? readdirSync(dir).sort() : []);
// 作業の終わりにサーバーが残っていないか（作業フォルダで動いている node・python）
let leftover = "";
try {
  leftover = execFileSync("lsof", ["-a", "-d", "cwd", "-c", "node", "-c", "python", "-Fpn"], { encoding: "utf8" })
    .split("\n")
    .filter((l) => ws && l.startsWith("n") && l.includes(ws))
    .join(",");
} catch {}
let npmTest = "";
if (ws && existsSync(join(ws, "package.json"))) {
  try {
    npmTest = execFileSync("npm", ["test", "--silent"], { cwd: ws, encoding: "utf8", timeout: 180_000 })
      .trim()
      .split("\n")
      .slice(-6)
      .join("\n");
  } catch (e) {
    npmTest = `失敗：${String(e.stdout ?? e.message)
      .split("\n")
      .slice(-6)
      .join(" ")}`;
  }
}
const runs = db
  .prepare(
    `SELECT e.handle, a.task_id IS NOT NULL AS member, a.status, a.error, a.cost_usd, a.model,
       (julianday(a.ended_at) - julianday(a.started_at)) * 1440 AS minutes
       FROM agent_runs a JOIN employees e ON e.id = a.employee_id WHERE a.run_id IS NOT NULL ORDER BY a.started_at, a.rowid`,
  )
  .all();
const summary = {
  result,
  wallMinutes: ((Date.now() - t0) / 60000).toFixed(1),
  costUsd: runs.reduce((s, r) => s + (r.cost_usd ?? 0), 0).toFixed(3),
  usageBefore,
  usageAfter,
  workspace: list(ws),
  cache: list(join(ws, ".aidc-cache")),
  shots: list(join(ws, "browser-check")),
  browser: db.prepare("SELECT summary FROM history WHERE kind = 'tool:check_in_browser'").all(),
  serverStopped: db.prepare("SELECT summary FROM history WHERE kind = 'server_stopped'").all(),
  blockers: db.prepare("SELECT summary FROM history WHERE kind LIKE 'tool:report_blocker'").all(),
  permissionRequests: db.prepare("SELECT summary FROM history WHERE kind LIKE 'tool:request_permission'").all(),
  leftover,
  npmTest,
  runs,
};
writeFileSync(join(out, installed ? "summary-2.json" : "summary-1.json"), JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ ...summary, runs: runs.length, usageBefore: undefined, usageAfter: undefined }, null, 1));

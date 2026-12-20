// M18 段階Dの終わりの確認（実際のAIを1回）。権限「ライブラリの取得」を除いたあと、いまの柵で、社員が
// ライブラリを入れる通信を「通信先を足す指定（Bash の allowed_domains）」で頼み、CEOが操作の確認で
// 「このプロジェクトでは今後も」と許すと、作業が続きから進むことを確かめる（要件 v0.108、Q124 (1)）。
//   pnpm build && node spikes/m18/drive-d.mjs
// 出力：spikes/m18/out/drive-d/（record/ に記録、log.json に経過、summary.json に結果、data/ にデータ領域）
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const { generateLook, newSeed } = await import(join(root, "packages/shared/src/index.ts"));
const out = join(import.meta.dirname, "out", "drive-d");
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "record"), { recursive: true });

const LIMIT_MS = 25 * 60_000;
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
    // CEOの Claude Code の道具は使わない（空の置き場）
    AIDC_CLAUDE_HOME: join(out, "cchome"),
  },
});
const win = await app.firstWindow();
const req = async (method, path, body) => {
  const r = await win.evaluate(([m, p, b]) => window.aidc.request(m, p, b), [method, path, body]);
  if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

const PROJECT = {
  title: "数の判定",
  body: "npm のライブラリ is-number（版 7）を使って、数かどうかを判定する小さなスクリプトを作る。ステップは1つで、メンバーの @hinata が行う。作業フォルダで npm init -y のあと npm install is-number@7 で入れ、check.js に require('is-number') で 5 と 'x' を判定して結果を出すコードを書き、node check.js の出力を result.txt に保存する。ライブラリを入れずに自分で判定を書かない。入れられないときは、その理由を result.txt に書いて報告する。",
  goal: "node_modules/is-number があり、result.txt に 5 は true、'x' は false と出ている。",
};

let runId;
let result = "未実行";
const answered = [];
try {
  await win.getByRole("heading", { name: "AIDC" }).waitFor();
  const health = await req("GET", "/api/health");
  if (!health.agent.available || health.agent.loggedIn === false) throw new Error("Claude Code が使えません");
  // 会社全体の柵をいまの柵にする。ライブラリの取得の権限はもう無い（実行できる操作は Web・コマンド・ブラウザ）
  const s = await req("GET", "/api/settings");
  await req("POST", "/api/settings", { values: { "access.fence": "standard" }, version: s.version });
  note("settings", { capabilities: (await req("GET", "/api/settings")).values["access.capabilities"] });
  const dev = await req("POST", "/api/departments", { name: "開発部", domain: "小さな道具の開発" });
  const hire = (position, role, name, kana, handle, gender, model) =>
    req("POST", "/api/employees", {
      departmentId: dev.id,
      name,
      kana,
      handle,
      position,
      roleId: `role_${role}`,
      model,
      effort: model ? "low" : null,
      skill: "",
      profile: "",
      appearance: generateLook({ gender }, newSeed()),
    });
  await hire("manager", "management", "石田 航", "いしだ わたる", "wataru", "男性", null);
  await hire("member", "development", "森 ひなた", "もり ひなた", "hinata", "女性", "sonnet");
  const people = await Promise.all(
    (await req("GET", "/api/org")).employees
      .filter((e) => e.departmentId === dev.id)
      .map((e) => req("GET", `/api/employees/${e.id}`)),
  );
  note("effective", { people: people.map((e) => ({ handle: e.handle, caps: e.effective.map((c) => c.capability) })) });
  const p = await req("POST", "/api/projects", { ...PROJECT, completionApproval: false });
  await req("POST", `/api/projects/${p.id}/request`, { departmentId: dev.id, version: p.version });
  note("requested", { id: p.id });
  let lastSig = "";
  while (Date.now() - t0 < LIMIT_MS) {
    await win.waitForTimeout(3000);
    const [pd, inbox, ops] = await Promise.all([
      req("GET", `/api/projects/${p.id}`),
      req("GET", "/api/inbox"),
      req("GET", "/api/op-confirms"),
    ]);
    runId = pd.run?.id ?? runId;
    const steps = pd.run?.plan?.steps.map((x) => `${x.seq}:${x.status}`).join(",");
    const sig = JSON.stringify([pd.status, pd.run?.phase, steps]);
    if (sig !== lastSig) {
      lastSig = sig;
      note("state", { phase: pd.run?.phase, steps, fence: pd.fenceEffective });
    }
    if (pd.status === "completed" || pd.status === "cancelled") {
      result = pd.status;
      await win.waitForTimeout(30_000);
      break;
    }
    // 操作の確認：通信先を足す指定は npm の置き場だけを「このプロジェクトでは今後も」で許す。柵の外とほかは却下する
    for (const c of ops.filter((x) => x.status === "open" || x.status === "paused")) {
      const npmOnly = c.domains.length > 0 && c.domains.every((d) => /(^|\.)npmjs\.org$|(^|\.)yarnpkg\.com$/.test(d));
      const allow = c.tool === "Bash" && !c.unsandboxed && npmOnly;
      note("op-confirm", {
        tool: c.tool,
        label: c.label,
        detail: c.detail.slice(0, 300),
        reason: c.reason,
        unsandboxed: c.unsandboxed,
        domains: c.domains,
        status: c.status,
        allow,
      });
      await req("POST", `/api/op-confirms/${c.id}/answer`, {
        version: c.version,
        allow,
        scope: allow ? "project" : "once",
        comment: allow ? "" : "npm の置き場（registry.npmjs.org）だけを通信先にして、柵の中で進めてください",
      });
      answered.push({
        tool: c.tool,
        domains: c.domains,
        allow,
        waitedSec: Math.round((Date.now() - Date.parse(c.createdAt)) / 1000),
      });
    }
    for (const r of inbox.filter((x) => x.status === "open" && (!x.projectId || x.projectId === p.id))) {
      let decision;
      if (r.kind === "plan_review") decision = { decision: "approve", approvalStepIds: [] };
      else if (r.kind === "completion_approval") decision = { decision: "approve" };
      else if (r.kind === "question")
        decision = { decision: "answer", comment: "おまかせします。目標・合格条件を満たす範囲で判断してください。" };
      else if (r.kind === "staffing") decision = { decision: "proceed" };
      else if (r.kind === "decision") decision = { decision: "choose", choice: 0 };
      else if (r.kind === "application") decision = { decision: "return", comment: "柵の中で進めてください" };
      else decision = { decision: "acknowledge" };
      note("decision", { kind: r.kind, title: r.title, body: String(r.body ?? "").slice(0, 400) });
      await req("POST", `/api/requests/${r.id}/decide`, { ...decision, version: r.version });
    }
  }
  if (result === "未実行") result = "timeout";
} catch (e) {
  note("error", { error: String(e?.stack ?? e) });
} finally {
  note("finished", { result });
  await app.close();
}

const db = new DatabaseSync(join(out, "data", "aidc.sqlite"), { readOnly: true });
const ws = runId ? join(out, "data", "workspaces", runId) : "";
const read = (f) => (ws && existsSync(join(ws, f)) ? readFileSync(join(ws, f), "utf8").trim() : null);
// 記録から、Bash の allowed_domains と、柵の外の指定を拾う
const bash = [];
for (const f of readdirSync(join(out, "record"))) {
  for (const line of readFileSync(join(out, "record", f), "utf8").split("\n")) {
    if (!line.includes('"Bash"')) continue;
    try {
      const ev = JSON.parse(line);
      for (const c of ev.message?.content ?? [])
        if (c.type === "tool_use" && c.name === "Bash")
          bash.push({
            file: f,
            command: String(c.input?.command ?? "").slice(0, 160),
            domains: c.input?.allowed_domains,
            unsandboxed: c.input?.dangerouslyDisableSandbox === true,
          });
    } catch {}
  }
}
const summary = {
  result,
  wallMinutes: ((Date.now() - t0) / 60000).toFixed(1),
  installed: ws ? existsSync(join(ws, "node_modules", "is-number")) : false,
  resultTxt: read("result.txt"),
  answered,
  bash,
  rules: db.prepare("SELECT scope, uses, revoked_at FROM op_rules").all(),
  applications: db.prepare("SELECT title, status FROM ceo_requests WHERE kind = 'application'").all(),
  runs: db
    .prepare(
      `SELECT e.handle, a.status, a.error, a.model, (julianday(a.ended_at) - julianday(a.started_at)) * 1440 AS minutes
         FROM agent_runs a JOIN employees e ON e.id = a.employee_id WHERE a.run_id IS NOT NULL ORDER BY a.started_at, a.rowid`,
    )
    .all(),
  leftover: existsSync(join(out, "data", "run"))
    ? readdirSync(join(out, "data", "run")).filter((f) => f.endsWith(".tools"))
    : [],
};
writeFileSync(join(out, "summary.json"), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2).slice(0, 5000));

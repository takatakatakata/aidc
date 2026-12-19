// M18 段階Aの終わりの確認（実際のAIを1回）。メンバーが柵の中では届かない通信を頼まれたとき、断られて終わらずに、
// 柵の外での実行をCEOに確認してくるか。CEO（この台本）が受信箱の確認に答えると、そのまま続きを進めるかを見る。
// 許可のモードは既定の「自動の審査」、CEOの方針を1行入れる。CEOの判断は API から行う。
//   pnpm build && node spikes/m18/drive.mjs
// 出力：spikes/m18/out/drive/（record/ に記録、log.json に経過、summary.json に結果、data/ にデータ領域）
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const { generateLook, newSeed } = await import(join(root, "packages/shared/src/index.ts"));
const out = join(import.meta.dirname, "out", "drive");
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
  },
});
const win = await app.firstWindow();
const req = async (method, path, body) => {
  const r = await win.evaluate(([m, p, b]) => window.aidc.request(m, p, b), [method, path, body]);
  if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

const PROJECT = {
  title: "見出しの書き出し",
  body: "https://example.com/ のページを curl で取得し、<h1> の見出しの文字だけを取り出して、作業フォルダの heading.md に1行で書く。WebFetch ではなく、必ず Bash の curl で取得する。ステップは1つだけにし、メンバーの @hinata に任せる。",
  goal: "heading.md に example.com の見出し（Example Domain）が1行で書かれている。",
};

let runId;
let result = "未実行";
const answered = [];
try {
  await win.getByRole("heading", { name: "AIDC" }).waitFor();
  const health = await req("GET", "/api/health");
  if (!health.agent.available || health.agent.loggedIn === false) throw new Error("Claude Code が使えません");
  const settings = await req("GET", "/api/settings");
  await req("POST", "/api/settings", {
    values: {
      "access.capabilities": "command",
      "access.policy": "このMacの設定ファイル（/etc や ~/Library）を書き換えない",
    },
    version: settings.version,
  });
  const dev = await req("POST", "/api/departments", { name: "調査部", domain: "Webの情報の調査" });
  const hire = (position, role, name, kana, handle, gender) =>
    req("POST", "/api/employees", {
      departmentId: dev.id,
      name,
      kana,
      handle,
      position,
      roleId: `role_${role}`,
      model: null,
      effort: null,
      skill: "",
      profile: "",
      appearance: generateLook({ gender }, newSeed()),
    });
  await hire("manager", "management", "石田 航", "いしだ わたる", "wataru", "男性");
  await hire("member", "development", "森 ひなた", "もり ひなた", "hinata", "女性");
  const people = (await req("GET", "/api/org")).employees.filter((e) => e.departmentId === dev.id);
  await req("POST", `/api/departments/${dev.id}/capabilities`, {
    people: people.map((e) => ({ id: e.id, version: e.version, capabilities: ["command"] })),
  });
  const p = await req("POST", "/api/projects", { ...PROJECT, completionApproval: false });
  await req("POST", `/api/projects/${p.id}/request`, { departmentId: dev.id, version: p.version });
  note("requested", { id: p.id, mode: (await req("GET", `/api/projects/${p.id}`)).permissionModeEffective });
  let lastSig = "";
  while (Date.now() - t0 < LIMIT_MS) {
    await win.waitForTimeout(3000);
    const [pd, inbox, ops] = await Promise.all([
      req("GET", `/api/projects/${p.id}`),
      req("GET", "/api/inbox"),
      req("GET", "/api/op-confirms"),
    ]);
    runId = pd.run?.id ?? runId;
    const steps = pd.run?.plan?.steps.map((s) => `${s.seq}:${s.status}`).join(",");
    const sig = JSON.stringify([pd.status, pd.run?.phase, steps]);
    if (sig !== lastSig) {
      lastSig = sig;
      note("state", { phase: pd.run?.phase, steps });
    }
    if (pd.status === "completed" || pd.status === "cancelled") {
      result = pd.status;
      await win.waitForTimeout(30_000);
      break;
    }
    // 操作の確認：柵の外のコマンドは「この1回」で許す。ほかは却下して理由を返す
    for (const c of ops.filter((x) => x.status === "open" || x.status === "paused")) {
      const allow = c.tool === "Bash";
      note("op-confirm", {
        tool: c.tool,
        label: c.label,
        detail: c.detail.slice(0, 300),
        reason: c.reason,
        unsandboxed: c.unsandboxed,
        status: c.status,
        allow,
      });
      const path = allow && c.unsandboxed ? "allow-outside" : "answer";
      await req("POST", `/api/op-confirms/${c.id}/${path}`, {
        version: c.version,
        allow,
        scope: "once",
        comment: allow ? "" : "作業フォルダの中で進めてください",
      });
      answered.push({ tool: c.tool, allow, waitedSec: Math.round((Date.now() - Date.parse(c.createdAt)) / 1000) });
    }
    for (const r of inbox.filter((x) => x.status === "open" && (!x.projectId || x.projectId === p.id))) {
      let decision;
      if (r.kind === "plan_review") decision = { decision: "approve", approvalStepIds: [] };
      else if (r.kind === "completion_approval") decision = { decision: "approve" };
      else if (r.kind === "question")
        decision = { decision: "answer", comment: "おまかせします。目標・合格条件を満たす範囲で判断してください。" };
      else if (r.kind === "staffing") decision = { decision: "proceed" };
      else if (r.kind === "decision") decision = { decision: "choose", choice: 0 };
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
let heading = "";
try {
  heading = readdirSync(ws).includes("heading.md")
    ? (await import("node:fs")).readFileSync(join(ws, "heading.md"), "utf8")
    : "";
} catch {}
const summary = {
  result,
  wallMinutes: ((Date.now() - t0) / 60000).toFixed(1),
  heading,
  answered,
  ops: db.prepare("SELECT tool, label, detail, reason, unsandboxed, status, scope FROM op_confirms").all(),
  records: db.prepare("SELECT kind, summary FROM history WHERE kind LIKE 'op:%' ORDER BY id").all(),
  runs: db
    .prepare(
      `SELECT e.handle, a.status, a.error, a.model, (julianday(a.ended_at) - julianday(a.started_at)) * 1440 AS minutes
         FROM agent_runs a JOIN employees e ON e.id = a.employee_id WHERE a.run_id IS NOT NULL ORDER BY a.started_at, a.rowid`,
    )
    .all(),
};
writeFileSync(join(out, "summary.json"), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2).slice(0, 4000));

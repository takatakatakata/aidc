// M20 段階C 3：リリース前の小さな通し（実際のAIを1回）。部長1人とメンバー1人に、箱を動かすだけの場面を Unity で作らせ、
// 道具（run_unity・capture_game）・スキル「unity」・長い待ち時間・書き出し・動かし方の添付が、実際の社員で通るかを見る。
//   pnpm build && node spikes/m20/c-drive.mjs
// 出力：spikes/m20/out/c-<時刻>/（record/ に記録、log.json に経過、summary.json に結果、data/ にデータ領域、game/ に専用フォルダ）
import { execFileSync } from "node:child_process";
import { mkdirSync, statfsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const { generateLook, newSeed } = await import(join(root, "packages/shared/src/index.ts"));
const out = join(import.meta.dirname, "out", `c-${new Date().toISOString().slice(5, 16).replace(/[-:T]/g, "")}`);
for (const d of ["record", "data", "game"]) mkdirSync(join(out, d), { recursive: true });
const game = join(out, "game");
const git = (...a) =>
  execFileSync("git", a, {
    cwd: game,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "試験",
      GIT_AUTHOR_EMAIL: "test@example.invalid",
      GIT_COMMITTER_NAME: "試験",
      GIT_COMMITTER_EMAIL: "test@example.invalid",
    },
  }).trim();
git("init", "-q", "-b", "main");
writeFileSync(join(game, "README.md"), "# 箱ころがし\n");
git("add", "-A");
git("commit", "-q", "-m", "最初");

const LIMIT_MS = 100 * 60_000;
const t0 = Date.now();
const log = [];
const note = (kind, detail) => {
  const e = { at: Math.round((Date.now() - t0) / 1000), kind, ...detail };
  log.push(e);
  console.log(JSON.stringify(e).slice(0, 700));
  writeFileSync(join(out, "log.json"), JSON.stringify(log, null, 2));
};
const freeGb = () => {
  const s = statfsSync(out);
  return Math.round((s.bavail * s.bsize) / 1e9);
};

const PROJECT = {
  title: "箱ころがし（Unity の小さな見本）",
  body: "Unity で、1場面だけの小さな 3D のゲームを作る。床の上の箱を動かして、光る印の上に乗せるとクリアの文字が出る。やり直しのボタンを付ける。iPhone ではタッチ、Mac ではキーで動かす。見た目は、夕方の光と影、後処理（光のにじみ）を効かせる。素材は Unity の標準の形だけを使い、外から取ってこない。小さな見本なので、量は増やさず、できるだけ早く仕上げる。専用フォルダの git のリポジトリに作る。",
  goal: "Mac 版を写した絵で、影と後処理が効き、箱・床・印が見える。壊れた参照が0。クリアの判定を確かめてある。iPhone に入れられる Xcode のプロジェクトが動かし方に添えてある。",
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
    AIDC_TAILSCALE: "off",
    AIDC_CLAUDE_HOME: join(out, "cchome"),
  },
});
const win = await app.firstWindow();
const req = async (method, path, body) => {
  const r = await win.evaluate(([m, p, b]) => window.aidc.request(m, p, b), [method, path, body]);
  if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

let result = "未実行";
let launches;
const free0 = freeGb();
try {
  await win.getByRole("heading", { name: "AIDC", exact: true }).first().waitFor();
  const health = await req("GET", "/api/health");
  if (!health.agent.available || health.agent.loggedIn === false) throw new Error("Claude Code が使えません");
  const u = await req("GET", "/api/connections/unity");
  note("unity", { usable: u.usable, version: u.version, freeGb: free0 });
  if (!u.usable) throw new Error("Unity が使えません");
  const dev = await req("POST", "/api/departments", { name: "ゲーム部", domain: "Unity の 3D ゲームの開発" });
  const hire = (position, role, name, kana, handle, gender, model) =>
    req("POST", "/api/employees", {
      departmentId: dev.id,
      name,
      kana,
      handle,
      position,
      roleId: `role_${role}`,
      model,
      effort: null,
      skill: "",
      profile: "",
      appearance: generateLook({ gender }, newSeed()),
    });
  await hire("manager", "management", "石田 航", "いしだ わたる", "wataru", "男性", null);
  await hire("member", "development", "森 ひなた", "もり ひなた", "hinata", "女性", null);
  const p = await req("POST", "/api/projects", { ...PROJECT, folder: game, completionApproval: false });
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
    const steps = pd.run?.plan?.steps.map((x) => `${x.seq}:${x.status}`).join(",");
    const sig = JSON.stringify([pd.status, pd.run?.phase, steps]);
    if (sig !== lastSig) {
      lastSig = sig;
      note("state", { phase: pd.run?.phase, steps, fence: pd.fenceEffective, freeGb: freeGb() });
    }
    if (pd.status === "completed" || pd.status === "cancelled") {
      result = pd.status;
      launches = await req("GET", `/api/projects/${p.id}/iphone`).catch(() => undefined);
      break;
    }
    // 操作の確認は、どれも許さず、サンドボックスの中で進めさせる（許さないと進めないものがあれば、それが見つけたい問題）
    for (const c of ops.filter((x) => x.status === "open" || x.status === "paused")) {
      note("op-confirm", {
        tool: c.tool,
        label: c.label,
        detail: c.detail.slice(0, 300),
        reason: c.reason,
        unsandboxed: c.unsandboxed,
        domains: c.domains,
      });
      await req("POST", `/api/op-confirms/${c.id}/answer`, {
        version: c.version,
        allow: false,
        scope: "once",
        comment: "許可しません。サンドボックスの中と AIDC の道具で進めてください",
      });
    }
    for (const r of inbox.filter((x) => x.status === "open" && (!x.projectId || x.projectId === p.id))) {
      let decision;
      if (r.kind === "plan_review") {
        const plan = pd.run?.proposedPlan ?? pd.run?.plan;
        note("plan", { summary: plan?.summary, steps: plan?.steps.map((s) => `${s.seq}.${s.title}：${s.detail}`) });
        decision = { decision: "approve", approvalStepIds: [] };
      } else if (r.kind === "completion_approval") decision = { decision: "approve" };
      else if (r.kind === "question")
        decision = { decision: "answer", comment: "おまかせします。目標・合格条件を満たす範囲で判断してください。" };
      else if (r.kind === "staffing") decision = { decision: "proceed" };
      else if (r.kind === "decision") decision = { decision: "choose", choice: 0 };
      else if (r.kind === "application") decision = { decision: "return", comment: "今の権限で進めてください" };
      else decision = { decision: "acknowledge" };
      note("decision", { kind: r.kind, title: r.title, body: String(r.body ?? "").slice(0, 500) });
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
const runs = db
  .prepare(
    `SELECT a.started_at, e.handle, a.status, a.error, a.cost_usd, a.model,
       ROUND((julianday(a.ended_at) - julianday(a.started_at)) * 1440, 1) AS minutes
       FROM agent_runs a JOIN employees e ON e.id = a.employee_id ORDER BY a.started_at`,
  )
  .all();
const summary = {
  result,
  wallMinutes: Math.round((Date.now() - t0) / 6000) / 10,
  costUsd: Math.round(runs.reduce((s, r) => s + (r.cost_usd ?? 0), 0) * 100) / 100,
  freeGb: [free0, freeGb()],
  tools: db
    .prepare("SELECT kind, summary FROM history WHERE kind IN ('tool:run_unity','tool:capture_game') ORDER BY rowid")
    .all(),
  iphone: launches?.apps,
  git: git("log", "--format=%an %s", "--all").split("\n"),
  tracked: git("ls-files").split("\n").length,
  runs,
};
writeFileSync(join(out, "summary.json"), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 1));

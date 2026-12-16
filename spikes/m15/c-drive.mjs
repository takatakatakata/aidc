// M15 段階Cの終わりの確認（実際のAI、1回）。小さな Expo のアプリを作らせ、iPhone と iPad のシミュレーターで確かめるところまで動かす
//   pnpm build && node spikes/m15/c-drive.mjs
// Expo Go は、すでに取ってある spikes/m15/out/expo-go のものを写して使う。出力：spikes/m15/out/c/
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const { generateLook, newSeed } = await import(join(root, "packages/shared/src/index.ts"));
const EXPO_GO = { version: "58.0.9" };
const out = join(import.meta.dirname, "out", "c");
rmSync(out, { recursive: true, force: true });
for (const d of ["record", "data"]) mkdirSync(join(out, d), { recursive: true });

const LIMIT_MS = 50 * 60_000;
const log = [];
const t0 = Date.now();
const note = (kind, detail) => {
  const e = { at: Math.round((Date.now() - t0) / 1000), kind, ...detail };
  log.push(e);
  console.log(JSON.stringify(e).slice(0, 600));
  writeFileSync(join(out, "log.json"), JSON.stringify(log, null, 2));
};

// CEO 自身のシミュレーターが変わらないことを見る
const DEVELOPER_DIR = "/Applications/Xcode.app/Contents/Developer";
const ownDevices = () =>
  execFileSync("xcrun", ["simctl", "list", "devices", "-j"], {
    encoding: "utf8",
    env: { ...process.env, DEVELOPER_DIR },
  });
const devicesBefore = ownDevices();
const goDir = join(out, "data", "ios", "expo-go", EXPO_GO.version);
mkdirSync(goDir, { recursive: true });
execFileSync("cp", ["-cR", join(import.meta.dirname, "out", "expo-go", "Expo Go.app"), join(goDir, "Expo Go.app")]);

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
  title: "やることリストのアプリ",
  body: "iPhone と iPad で使う、やることリストの小さなアプリを作る。やることを足す、済みにする、消す、の3つができる。画面は1つだけ。明るい表示と暗い表示の両方に合わせ、iPad の横向きでも崩れないようにする。データはアプリを開いている間だけ持てばよい（保存は要らない）。通知、ログイン、サーバーとの通信は作らない。",
  goal: "iOS のシミュレーターで、iPhone と iPad の両方で、足す・済みにする・消すが動くことを操作して確かめ、画面の写しを成果物に付ける。型の検査（tsc）が通る。",
};

let usageBefore;
let usageAfter;
let runId;
let result = "未実行";
try {
  await win.getByRole("heading", { name: "AIDC" }).waitFor();
  const health = await req("GET", "/api/health");
  if (!health.agent.available || health.agent.loggedIn === false) throw new Error("Claude Code が使えません");
  {
    const settings = await req("GET", "/api/settings");
    await req("POST", "/api/settings", {
      values: { "access.capabilities": "web,command,browser,packages,ios" },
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
      allowed: ["web", "command", "packages", "ios"],
      version: d.version,
    });
    note("dept", { allowed: (await req("GET", "/api/org")).departments.find((x) => x.id === dev.id).allowed });

    const ios = await req("GET", "/api/ios");
    note("ios", ios);
    if (!ios.ready) throw new Error("iOS での確認の準備が足りません");
    const p = await req("POST", "/api/projects", { ...PROJECT, completionApproval: false });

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
    for (const r of inbox.filter((x) => x.status === "open" && (!x.projectId || x.projectId === p.id))) {
      let decision;
      if (r.kind === "plan_review") decision = { decision: "approve", approvalStepIds: [] };
      else if (r.kind === "completion_approval") decision = { decision: "approve" };
      else if (r.kind === "question")
        decision = { decision: "answer", comment: "おまかせします。目標・合格条件を満たす範囲で判断してください。" };
      else if (r.kind === "staffing") decision = { decision: "proceed" };
      else if (r.kind === "decision") decision = { decision: "choose", choice: 0 };
      else if (r.kind === "application") {
        // この確認では何も足さずに進められるはず。申請が出たら記録して差し戻す
        decision = { decision: "return", comment: "この Mac に要るものはそろっています。使わずに進めてください。" };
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
const historyOf = (kind) => db.prepare("SELECT at, summary FROM history WHERE kind = ? ORDER BY id").all(kind);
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
  ios: historyOf("tool:check_on_ios"),
  stopServer: historyOf("tool:stop_server"),
  serverStopped: historyOf("server_stopped"),
  blockers: historyOf("tool:report_blocker"),
  permissionRequests: historyOf("tool:request_permission"),
  iosLeftover: readdirSync(tmpdir()).filter((f) => /^aidc-ios-\d/.test(f)),
  ownDevicesUnchanged: ownDevices() === devicesBefore,
  leftover,
  runs,
};
writeFileSync(join(out, "summary.json"), JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ ...summary, runs: runs.length, usageBefore: undefined, usageAfter: undefined }, null, 1));

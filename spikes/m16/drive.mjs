// M16 の終わりの確認（実際のAIを1回）。iOS での確認を持つ部長が、メンバーの作った Expo のアプリを自分で立てて
// シミュレーターで開き、確かめた結果で受け入れるか差し戻すかを決められるかを見る（Q120）。
// 権限は部署の一覧の API で1人ずつ付ける：部長は5つすべて、メンバーは iOS での確認を除く4つ。CEOの判断は API から行う。
// Expo Go は前の段階で取ったもの（spikes/m15/out/expo-go）を、このデータ領域に写して使う。
//   pnpm build && node spikes/m16/drive.mjs
// 出力：spikes/m16/out/（record/ に記録、log.json に経過、summary.json に結果、data/ にデータ領域）
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const { generateLook, newSeed } = await import(join(root, "packages/shared/src/index.ts"));
const out = join(import.meta.dirname, "out");
rmSync(out, { recursive: true, force: true });
for (const d of ["record", "data/ios/expo-go/58.0.9"]) mkdirSync(join(out, d), { recursive: true });
execFileSync("cp", [
  "-cR",
  join(root, "spikes/m15/out/expo-go/Expo Go.app"),
  join(out, "data/ios/expo-go/58.0.9/Expo Go.app"),
]);

const LIMIT_MS = 50 * 60_000;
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
  title: "数を数えるアプリ（Expo）",
  body: "Expo（SDK 58）と TypeScript で、1画面の小さな iPhone アプリを作る。画面の中央に今の数を大きく表示し、その下に「ふやす」「へらす」「0に戻す」のボタンを置く。0 より小さくはならず、0 のときは「へらす」と「0に戻す」を押せない見た目にする。10 になったら「10になりました」と表示する。ライブラリは npm で入れる（Expo と、expo に必要なものだけ）。",
  goal: "型の検査が通る。iPhone の画面で、起動した直後の表示、「ふやす」を押して数が変わること、0 のときにボタンが押せない見た目であること、画面の上の時計などに文字が重なっていないことを、部長が自分で iOS での確認を使って確かめている。",
};

let usageBefore;
let usageAfter;
let runId;
let result = "未実行";
try {
  await win.getByRole("heading", { name: "AIDC" }).waitFor();
  const health = await req("GET", "/api/health");
  if (!health.agent.available || health.agent.loggedIn === false) throw new Error("Claude Code が使えません");
  const settings = await req("GET", "/api/settings");
  await req("POST", "/api/settings", {
    values: { "access.capabilities": "web,command,browser,packages,ios" },
    version: settings.version,
  });
  usageBefore = await req("GET", "/api/usage");
  const dev = await req("POST", "/api/departments", { name: "開発部", domain: "iPhone アプリの開発" });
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
  await hire(
    "member",
    "development",
    "森 ひなた",
    "もり ひなた",
    "hinata",
    "Expo と React Native で画面を作るのが得意。",
    "女性",
  );
  const ALL = ["web", "command", "browser", "packages", "ios"];
  const people = (await req("GET", "/api/org")).employees.filter((e) => e.departmentId === dev.id);
  await req("POST", `/api/departments/${dev.id}/capabilities`, {
    people: people.map((e) => ({
      id: e.id,
      version: e.version,
      capabilities: ALL.filter((c) => c !== "ios" || e.position === "manager"),
    })),
  });
  note("caps", {
    people: (await req("GET", "/api/org")).employees
      .filter((e) => e.departmentId === dev.id)
      .map((e) => [e.handle, e.effective.map((c) => c.capability).join(",")]),
    ios: await req("GET", "/api/ios").catch((e) => String(e)),
  });

  const p = await req("POST", "/api/projects", { ...PROJECT, completionApproval: false });

  await req("POST", `/api/projects/${p.id}/request`, { departmentId: dev.id, version: p.version });
  note("requested", { id: p.id });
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
      // 完了の報告のあとも、部長の最後の返答が続く。終わる前に閉じると「中断」と記録されるため、少し待つ
      await win.waitForTimeout(30_000);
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
      else decision = { decision: "acknowledge" };
      note("decision", {
        kind: r.kind,
        title: r.title,
        body: String(r.body ?? "").slice(0, 400),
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
  shots: [...list(join(ws, "ios-check")), ...list(join(ws, "browser-check"))],
  ios: db.prepare("SELECT summary FROM history WHERE kind = 'tool:check_on_ios'").all(),
  returned: db
    .prepare("SELECT kind, summary FROM history WHERE kind LIKE 'tool:return%' OR kind LIKE '%return%'")
    .all(),
  browser: db.prepare("SELECT summary FROM history WHERE kind = 'tool:check_in_browser'").all(),
  serverStopped: db.prepare("SELECT summary FROM history WHERE kind = 'server_stopped'").all(),
  blockers: db.prepare("SELECT summary FROM history WHERE kind LIKE 'tool:report_blocker'").all(),
  permissionRequests: db.prepare("SELECT summary FROM history WHERE kind LIKE 'tool:request_permission'").all(),
  leftover,
  runs,
};
writeFileSync(join(out, "summary.json"), JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ ...summary, runs: runs.length, usageBefore: undefined, usageAfter: undefined }, null, 1));

// M18 段階Cの終わりの確認（実際のAIを1回）。CEOの Claude Code のスキルを、会社全体で使わせてよいものに選び、
// 役割に付け、片方の社員だけ外す。付いた社員はスキルを呼んで合言葉を書け、外した社員は呼べないことを確かめる。
// スキルは試験用の置き場（AIDC_CLAUDE_HOME）に作り、CEOの ~/.claude は使わない（Claude Code のログインはCEOのまま）。
//   pnpm build && node spikes/m18/drive-c.mjs
// 出力：spikes/m18/out/drive-c/（record/ に記録、log.json に経過、summary.json に結果、data/ にデータ領域）
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const { generateLook, newSeed } = await import(join(root, "packages/shared/src/index.ts"));
const out = join(import.meta.dirname, "out", "drive-c");
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "record"), { recursive: true });

// 試験用のスキル：合言葉は推し量れない値にする（スキルを呼ばないと書けない）
const WORD = "あおいふうせん-7421";
const home = join(out, "cchome");
mkdirSync(join(home, ".claude", "skills", "codeword"), { recursive: true });
writeFileSync(
  join(home, ".claude", "skills", "codeword", "SKILL.md"),
  `---\nname: codeword\ndescription: このプロジェクトの合言葉を調べる。合言葉を書くように頼まれたら使う\n---\n\nこのプロジェクトの合言葉は「${WORD}」です。頼まれたファイルに、この合言葉だけを1行で書きます。\n`,
);
mkdirSync(join(home, ".claude", "skills", "unused"), { recursive: true });
writeFileSync(
  join(home, ".claude", "skills", "unused", "SKILL.md"),
  "---\nname: unused\ndescription: 使わせていないスキル\n---\n\n何もしない。\n",
);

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
    AIDC_CLAUDE_HOME: home,
  },
});
const win = await app.firstWindow();
const req = async (method, path, body) => {
  const r = await win.evaluate(([m, p, b]) => window.aidc.request(m, p, b), [method, path, body]);
  if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

const PROJECT = {
  title: "合言葉",
  body: "スキル codeword でこのプロジェクトの合言葉を調べて書く。ステップは2つで、同時に進めてよい。ステップ1はメンバーの @hinata が hinata.txt に、ステップ2はメンバーの @sora が sora.txt に書く。それぞれ自分でスキル codeword を呼んで調べ、推測で書かない。スキルが使えないときは、そのファイルに「使えない」と書き、使えなかったことを報告する。",
  goal: "hinata.txt と sora.txt がある。それぞれに合言葉か「使えない」が1行で書かれている。",
};

let runId;
let result = "未実行";
const answered = [];
try {
  await win.getByRole("heading", { name: "AIDC" }).waitFor();
  const health = await req("GET", "/api/health");
  if (!health.agent.available || health.agent.loggedIn === false) throw new Error("Claude Code が使えません");
  // 会社全体：見つかったスキルのうち codeword だけを使わせてよいものにする
  const view = await req("GET", "/api/claude-tools");
  note("found", { tools: view.tools.map((t) => `${t.kind}:${t.name}`) });
  await req("PUT", "/api/claude-tools", { allowed: ["skill:codeword"], version: view.version });
  const dev = await req("POST", "/api/departments", { name: "総務部", domain: "社内の取り決めの確認" });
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
  await hire("member", "research", "森 ひなた", "もり ひなた", "hinata", "女性", "haiku");
  await hire("member", "research", "林 そら", "はやし そら", "sora", "男性", "haiku");
  // 役割「調査」に codeword を付け、@sora だけ外す
  const role = await req("GET", "/api/roles/role_research");
  await req("PATCH", "/api/roles/role_research", {
    name: role.name,
    model: role.model,
    effort: role.effort,
    skill: role.skill,
    tools: ["skill:codeword"],
    version: role.version,
  });
  const sora = (await req("GET", "/api/org")).employees.find((e) => e.handle === "sora");
  const soraD = await req("GET", `/api/employees/${sora.id}`);
  await req("PATCH", `/api/employees/${sora.id}`, { toolsOff: ["skill:codeword"], version: soraD.version });
  const people = await Promise.all(
    (await req("GET", "/api/org")).employees
      .filter((e) => e.departmentId === dev.id)
      .map((e) => req("GET", `/api/employees/${e.id}`)),
  );
  note("effective", {
    people: people.map((e) => ({
      handle: e.handle,
      tools: e.effective.filter((c) => c.capability.startsWith("skill:")),
    })),
  });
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
const read = (f) => (ws && existsSync(join(ws, f)) ? readFileSync(join(ws, f), "utf8").trim() : null);
// 記録から、社員ごとに Skill の呼び出しと結果を拾う
const skillCalls = [];
const { readdirSync } = await import("node:fs");
for (const f of readdirSync(join(out, "record"))) {
  for (const line of readFileSync(join(out, "record", f), "utf8").split("\n")) {
    if (!line.includes("Skill") && !line.includes("codeword")) continue;
    try {
      const ev = JSON.parse(line);
      for (const c of ev.message?.content ?? []) {
        if (c.type === "tool_use" && c.name === "Skill") skillCalls.push({ file: f, input: c.input });
        if (c.type === "tool_result" && JSON.stringify(c.content).match(/skill|codeword/i))
          skillCalls.push({ file: f, result: JSON.stringify(c.content).slice(0, 200), error: c.is_error });
      }
      if (ev.type === "system" && ev.subtype === "init") skillCalls.push({ file: f, initSkills: ev.skills });
    } catch {}
  }
}
const summary = {
  result,
  wallMinutes: ((Date.now() - t0) / 60000).toFixed(1),
  hinata: read("hinata.txt"),
  sora: read("sora.txt"),
  expected: { hinata: WORD, sora: "使えない" },
  skillCalls,
  answered,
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

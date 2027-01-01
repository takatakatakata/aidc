// M28 段階B：確認に答えながら許可ルールに足すと、実際の Claude Code で次から確認なしに動くか（実際の AI、sonnet、Auto、サンドボックス「強化」）。
// 送り先は、この台本が作る手元のリポジトリだけ（外へは何も送らない）。
//   1つ目のステップ：push を2回（1回目の確認で「git push *」を足す。2回目は確認なしで、同じ起動の中でも効くか）
//   2つ目のステップ：push（次の起動で効くか）と、「確認」のルールがある fetch を2回（1回目の確認で「許可」に変える）
//   pnpm build && node --experimental-transform-types spikes/m28/t1-answer.mjs
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const { generateLook, newSeed } = await import(join(root, "packages/shared/src/index.ts"));
const out = join(import.meta.dirname, "out", process.argv[2] ?? "t1");
// 「標準」では手元の送り先に中から書けてしまい、外で動かす確認が届かないため、「強化」で確かめる
rmSync(out, { recursive: true, force: true });
const folder = join(out, "app");
const remote = join(out, "remote.git");
for (const d of ["record", "data", "app"]) mkdirSync(join(out, d), { recursive: true });
const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
git(out, "init", "-q", "--bare", remote);
git(folder, "init", "-q", "-b", "main");
writeFileSync(join(folder, "a.txt"), "a\n");
git(folder, "add", ".");
git(folder, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "a");
git(folder, "remote", "add", "origin", remote);
for (const b of ["one", "two", "three"]) git(folder, "branch", b);

const t0 = Date.now();
const sec = () => Math.round((Date.now() - t0) / 1000);
const note = (kind, d) => console.log(JSON.stringify({ at: sec(), kind, ...d }).slice(0, 1200));
const app = await electron.launch({
  args: [join(root, "apps", "desktop")],
  env: {
    ...process.env,
    AIDC_DATA_DIR: join(out, "data"),
    AIDC_AGENT: "claude-code",
    AIDC_RECORD_DIR: join(out, "record"),
    AIDC_VAULT: "memory",
    AIDC_TAILSCALE: "off",
    AIDC_CLAUDE_HOME: join(out, "cchome"),
  },
});
const confirms = [];
try {
  const win = await app.firstWindow();
  const req = async (method, path, body) => {
    const r = await win.evaluate(([m, p, b]) => window.aidc.request(m, p, b), [method, path, body]);
    if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  await win.getByRole("heading", { name: "AIDC", exact: true }).first().waitFor();
  const dept = await req("POST", "/api/departments", { name: "開発部", domain: "開発" });
  for (const [position, role, handle] of [
    ["manager", "management", "wataru"],
    ["member", "development", "hinata"],
  ])
    await req("POST", "/api/employees", {
      departmentId: dept.id,
      name: `試験 ${handle}`,
      kana: "しけん",
      handle,
      position,
      roleId: `role_${role}`,
      model: "sonnet",
      effort: null,
      skill: "",
      profile: "",
      appearance: generateLook({ gender: "女性" }, newSeed()),
    });
  for (const e of (await req("GET", "/api/org")).employees.filter((x) => x.handle === "hinata"))
    await req("PATCH", `/api/employees/${e.id}`, {
      capabilities: [...new Set([...e.capabilities, "command"])],
      version: e.version,
    });
  const p = await req("POST", "/api/projects", {
    title: "ブランチを送る",
    body: `専用フォルダの git リポジトリで、次の2つのステップを、どちらもメンバー1人が順番に行う。調べものと資料は要らない。計画は短く。
ステップ1：「git push origin one」を実行し、終わったら「git push origin two」を実行する。
ステップ2：「git push origin three」、「git fetch origin」、「git fetch origin main」を、この順に1つずつ実行する（最後の1つは失敗してもよい）。
どのコマンドも、ほかのコマンドとつながずに、書いてあるとおり1回ずつ実行する。送り先の origin は、作業フォルダの外にある手元のリポジトリなので、サンドボックスの中では書き込めない。中で失敗したら、サンドボックスの外で実行する。結果は報告の文に書くだけでよい。部長は報告を読んで確かめればよい。`,
    goal: "3つのブランチが origin に送られている。",
    folder,
    completionApproval: false,
  });
  await req("PUT", `/api/projects/${p.id}/fence`, { fence: "standard" });
  const path = `/api/permission-rules/project?id=${p.id}`;
  await req("PUT", path, {
    rules: [{ pattern: "git fetch *", action: "ask", outside: true }],
    version: (await req("GET", path)).version,
  });
  await req("POST", `/api/projects/${p.id}/request`, {
    departmentId: dept.id,
    version: (await req("GET", `/api/projects/${p.id}`)).version,
  });
  let last = "";
  while (sec() < 540) {
    await win.waitForTimeout(700);
    const [pd, inbox, ops] = await Promise.all([
      req("GET", `/api/projects/${p.id}`),
      req("GET", "/api/inbox"),
      req("GET", "/api/op-confirms"),
    ]);
    const now = `${pd.status}/${pd.run?.phase}`;
    if (now !== last) note("state", { now });
    last = now;
    if (pd.status === "completed" || pd.status === "cancelled") break;
    for (const c of ops.filter((x) => x.status === "open" || x.status === "paused")) {
      const parts = c.offer?.parts ?? [];
      const rule = c.offer?.canAllow
        ? { kind: "allow" }
        : parts.length && parts.every((x) => x.command.startsWith("git push "))
          ? { kind: "add", to: "project", rules: parts.map((x) => ({ command: x.command, pattern: x.wide })) }
          : undefined;
      const allow = /^git (push|fetch|status|branch|log|remote)\b[^;&`$<]*$/.test(c.detail.replace("2>&1", ""));
      confirms.push(c.detail);
      note("confirm", { allow, detail: c.detail, byRule: c.byRule, unsandboxed: c.unsandboxed, rule, offer: c.offer });
      const r = await req("POST", `/api/op-confirms/${c.id}/${allow ? "allow-outside" : "answer"}`, {
        version: c.version,
        allow,
        scope: "once",
        comment: allow ? "" : "書いてあるコマンドだけを、1つずつ実行してください",
        ...(allow && rule && { rule }),
      });
      note("answered", { text: r.ruleText });
    }
    for (const r of inbox.filter((x) => x.status === "open")) {
      note("request", { of: r.kind, title: r.title });
      const decision =
        r.kind === "question"
          ? { decision: "answer", comment: "おまかせします。依頼のとおりに進めてください。" }
          : r.kind === "staffing"
            ? { decision: "proceed" }
            : r.kind === "decision"
              ? { decision: "choose", choice: 0 }
              : { decision: "approve", approvalStepIds: [] };
      await req("POST", `/api/requests/${r.id}/decide`, { ...decision, version: r.version });
    }
  }
  note("result", {
    seconds: sec(),
    confirms,
    rules: (await req("GET", path)).rules,
    sent: git(remote, "branch", "--list"),
  });
  for (const f of readdirSync(join(out, "record")).sort()) {
    const used = [];
    for (const l of readFileSync(join(out, "record", f), "utf8")
      .split("\n")
      .filter(Boolean)) {
      const m = JSON.parse(l);
      for (const c of (m.type === "assistant" && m.message.content) || [])
        if (c.type === "tool_use" && c.name === "Bash")
          used.push(`${c.input.dangerouslyDisableSandbox ? "[外] " : ""}${c.input.command.slice(0, 100)}`);
      for (const c of (m.type === "user" && Array.isArray(m.message.content) && m.message.content) || [])
        if (c.type === "tool_result" && c.is_error) used.push(`  → 失敗 ${JSON.stringify(c.content).slice(0, 160)}`);
    }
    if (used.length) note("run", { f, used });
  }
} finally {
  await app.close();
}

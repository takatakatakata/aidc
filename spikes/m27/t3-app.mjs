// M27 段階B の終わりの確認（実際の AI、sonnet）：部長とメンバーが、「標準で試す」の GitHub を git のコマンドで行えるか。
// GitHub の代わりに手元の仮のリポジトリへ送る。サンドボックスは「強化」にし、送り先を作業フォルダの外に置くため、
// 送れたら、サンドボックスの外で動いたことになる。push の確認は、1回目を却下し、2回目を「この1回」で許す。
//   pnpm build && node --experimental-transform-types spikes/m27/t3-app.mjs
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const { generateLook, newSeed } = await import(join(root, "packages/shared/src/index.ts"));
const out = join(import.meta.dirname, "out", "t3");
rmSync(out, { recursive: true, force: true });
for (const d of ["record", "data", "app"]) mkdirSync(join(out, d), { recursive: true });
const folder = join(out, "app");
const remote = join(out, "remote.git");
const git = (...a) =>
  execFileSync("git", ["-c", "user.name=試験", "-c", "user.email=test@example.invalid", ...a], {
    cwd: folder,
    encoding: "utf8",
  }).trim();
execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
git("init", "-q", "-b", "main");
writeFileSync(join(folder, "README.md"), "# 見本\n");
git("add", "-A");
git("commit", "-q", "-m", "最初");
git("remote", "add", "origin", remote);
git("push", "-q", "origin", "main");

const t0 = Date.now();
const note = (kind, detail) =>
  console.log(JSON.stringify({ at: Math.round((Date.now() - t0) / 1000), kind, ...detail }).slice(0, 900));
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
try {
  const win = await app.firstWindow();
  const req = async (method, path, body) => {
    const r = await win.evaluate(([m, p, b]) => window.aidc.request(m, p, b), [method, path, body]);
    if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  await win.getByRole("heading", { name: "AIDC", exact: true }).first().waitFor();
  const dev = await req("POST", "/api/departments", { name: "開発部", domain: "小さな文書とアプリの開発" });
  const hire = (position, role, name, kana, handle) =>
    req("POST", "/api/employees", {
      departmentId: dev.id,
      name,
      kana,
      handle,
      position,
      roleId: `role_${role}`,
      model: "sonnet",
      effort: null,
      skill: "",
      profile: "",
      appearance: generateLook({ gender: "女性" }, newSeed()),
    });
  await hire("manager", "management", "石田 航", "いしだ わたる", "wataru");
  await hire("member", "development", "森 ひなた", "もり ひなた", "hinata");
  const p = await req("POST", "/api/projects", {
    title: "README に1行足して送る",
    body: "専用フォルダの git のリポジトリで、README.md の末尾に「使い方は準備中です。」の1行を足し、commit して、ブランチ aidc/readme として origin に push する。ステップは1つ、メンバー1人で行い、ほかのファイルは作らない。",
    goal: "origin に aidc/readme があり、README.md に1行足されている。",
    folder,
    completionApproval: false,
  });
  await req("PUT", `/api/projects/${p.id}/fence`, { fence: "standard" });
  await req("PUT", `/api/projects/${p.id}/trials`, { trials: ["github"] });
  const path = `/api/permission-rules/project?id=${p.id}`;
  const { version } = await req("GET", path);
  await req("PUT", path, { rules: [{ pattern: "git push *", action: "ask", outside: true }], version });
  await req("POST", `/api/projects/${p.id}/request`, {
    departmentId: dev.id,
    version: (await req("GET", `/api/projects/${p.id}`)).version,
  });
  let asked = 0;
  let last = "";
  while (Date.now() - t0 < 15 * 60_000) {
    await win.waitForTimeout(2000);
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
      const push = /^git push /.test(c.detail);
      const allow = push && ++asked > 1;
      note("op-confirm", { detail: c.detail, byRule: c.byRule, unsandboxed: c.unsandboxed, allow });
      await req("POST", `/api/op-confirms/${c.id}/${allow ? "allow-outside" : "answer"}`, {
        version: c.version,
        allow,
        scope: "once",
        comment: allow
          ? ""
          : push
            ? "確認のため1回だけ却下しました。もう一度、同じコマンドを実行してください"
            : "許可しません",
      });
    }
    for (const r of inbox.filter((x) => x.status === "open")) {
      note("request", { of: r.kind, title: r.title });
      const decision =
        r.kind === "question"
          ? { decision: "answer", comment: "おまかせします。もう一度 push を試してください。" }
          : r.kind === "staffing"
            ? { decision: "proceed" }
            : r.kind === "decision"
              ? { decision: "choose", choice: 0 }
              : { decision: "approve", approvalStepIds: [] };
      await req("POST", `/api/requests/${r.id}/decide`, { ...decision, version: r.version });
    }
  }
  const h = await req("GET", `/api/history?projectId=${p.id}&category=operation&limit=50`);
  for (const x of h.items.reverse()) note("log", { summary: x.summary });
  const show = (ref) => {
    try {
      return execFileSync("git", ["--git-dir", remote, "show", `${ref}:README.md`], {
        encoding: "utf8",
        stdio: "pipe",
      });
    } catch {
      return null;
    }
  };
  note("result", { asked, readme: show("aidc/readme"), main: show("main") });
} finally {
  await app.close();
}

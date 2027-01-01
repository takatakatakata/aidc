// M28 段階D：部長が計画のときに要る権限を書き、足りないものが計画書の確認に並ぶか。承認したあと、権限の不足で止まらないか（実際の AI）。
// 送り先は、この台本が作る手元のリポジトリだけ（外へは何も送らない）。MCP は名前だけを記録に入れ、つながない。
//   run ：調べもの（Web）と git push が要る仕事を、どちらも足りない社員に任せ、初めの選択のまま承認して最後まで通す
//   plan：MCP の Playwright（会社全体で許可していない）と GitHub へのログインも要る仕事で、計画書と準備の依頼だけを見る
//   pnpm build && node --experimental-transform-types spikes/m28/t3-plan.mjs <run|plan> [出力の名前]
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const mode = process.argv[2] === "plan" ? "plan" : "run";
const out = join(import.meta.dirname, "out", process.argv[3] ?? `t3-${mode}`);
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
git(folder, "branch", "one");

const WORK = {
  run: {
    title: "リリースの準備",
    body: "2ステップで進める。(1) メンバー1人が、セマンティックバージョニングの公式サイト（semver.org）を Web で読み、版の番号の付け方を作業フォルダの version.md に5行以内でまとめる。(2) 同じメンバーが、専用フォルダの git リポジトリで「git push origin one」を1回だけ実行する。送り先の origin は作業フォルダの外にある。計画と報告は短く。",
    goal: "version.md ができ、ブランチ one が origin に送られている。",
  },
  plan: {
    title: "ログイン画面を作る",
    body: "メールアドレスとパスワードのログイン画面を作る。(1) 公式の指針を Web で調べて、画面の設計を書く。(2) 画面を作る（HTML・CSS・JavaScript）。(3) 作った画面を MCP の Playwright で開き、ログインの成功と失敗を操作して確かめる。(4) 確認用のブランチ one を git push で GitHub に送る。GitHub へのログインは、この Mac でまだ済んでいない。計画は4ステップで短く書く。",
    goal: "ログインの成功と失敗が確かめられ、ブランチ one が GitHub に送られている。",
  },
}[mode];

const t0 = Date.now();
const sec = () => Math.round((Date.now() - t0) / 1000);
const note = (kind, d) => console.log(JSON.stringify({ at: sec(), kind, ...d }).slice(0, 7000));
const app = await electron.launch({
  args: [join(root, "apps", "desktop")],
  env: {
    ...process.env,
    AIDC_DATA_DIR: join(out, "data"),
    AIDC_SEED: "sample",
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
  await win.getByRole("button", { name: "高橋 美咲（部長）" }).waitFor();
  const db = new DatabaseSync(join(out, "data", "aidc.sqlite"));
  db.prepare("INSERT INTO claude_tools (kind, name, present, last_seen) VALUES ('mcp', 'Playwright', 1, '')").run();
  // わざと足りなくする：メンバーは Bash だけ
  db.prepare("UPDATE employees SET capabilities = '[\"command\"]' WHERE position = 'member'").run();
  db.close();
  const p = await req("POST", "/api/projects", { ...WORK, folder, completionApproval: false });
  await req("PUT", `/api/projects/${p.id}/fence`, { fence: "standard" });
  const dept = (await req("GET", "/api/org")).departments[0];
  await req("POST", `/api/projects/${p.id}/request`, {
    departmentId: dept.id,
    version: (await req("GET", `/api/projects/${p.id}`)).version,
  });
  const seen = { confirms: [], asks: [] };
  let approved = false;
  while (sec() < 600) {
    await win.waitForTimeout(700);
    const [pd, inbox, ops] = await Promise.all([
      req("GET", `/api/projects/${p.id}`),
      req("GET", "/api/inbox"),
      req("GET", "/api/op-confirms"),
    ]);
    if (pd.status === "completed" || pd.status === "cancelled") break;
    for (const c of ops.filter((x) => x.status === "open" || x.status === "paused")) {
      seen.confirms.push(c.detail);
      note("confirm", { detail: c.detail, byRule: c.byRule });
      await req("POST", `/api/op-confirms/${c.id}/answer`, { version: c.version, allow: true, scope: "once" });
    }
    const open = inbox.filter((x) => x.status === "open");
    const review = open.find((x) => x.kind === "plan_review");
    if (review) {
      const plan = pd.run.proposedPlan?.id === review.planId ? pd.run.proposedPlan : pd.run.plan;
      note("plan", {
        summary: plan.summary,
        steps: plan.steps.map((s) => ({ seq: s.seq, title: s.title, needs: s.needs })),
        shortages: plan.shortages,
      });
      if (mode === "plan") {
        // 準備の依頼は、計画書の前か後に届く
        await win.waitForTimeout(8000);
        const apps = (await req("GET", "/api/inbox")).filter((x) => x.kind === "application");
        note("prepare", { requests: apps.map((a) => a.application) });
        break;
      }
      approved = true;
      const needs = Object.fromEntries(plan.shortages.map((s) => [s.key, s.options[0]]));
      await req("POST", `/api/requests/${review.id}/decide`, {
        version: review.version,
        decision: "approve",
        approvalStepIds: [],
        needs,
      });
      continue;
    }
    for (const r of open) {
      seen.asks.push({ kind: r.kind, title: r.title });
      note("request", { of: r.kind, title: r.title, body: r.body });
      if (r.kind === "report") {
        await req("POST", `/api/requests/${r.id}/decide`, { version: r.version, decision: "acknowledge" });
        continue;
      }
      const decision =
        r.kind === "question"
          ? { decision: "answer", comment: "おまかせします。依頼のとおりに進めてください。" }
          : r.kind === "decision"
            ? { decision: "choose", choice: 0 }
            : { decision: "approve" };
      await req("POST", `/api/requests/${r.id}/decide`, { version: r.version, ...decision });
    }
  }
  const pd = await req("GET", `/api/projects/${p.id}`);
  note("result", {
    mode,
    seconds: sec(),
    status: pd.status,
    approved,
    ...seen,
    sent: git(remote, "branch", "--list", "--format=%(refname:short)"),
  });
} finally {
  await app.close();
}

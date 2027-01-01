// M28 段階E：3人の社員が、スキルを1つ作って試し、プラグインを1つ導入して確かめ、使わせるところまで進むか（実際の AI）。
// 入れる・外すところだけは試験用の代わり（AIDC_TOOLS=fake）を使い、CEO の Claude Code には触れない。置き場の design-tokens も代わりが用意する。
// 出力は試験用の応答（packages/agent/fixtures/m28-install）の元にする。
//   pnpm build && node --experimental-transform-types spikes/m28/t4-install.mjs [出力の名前]
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const out = join(import.meta.dirname, "out", process.argv[2] ?? "t4-install");
rmSync(out, { recursive: true, force: true });
for (const d of ["record", "data", "cchome"]) mkdirSync(join(out, d), { recursive: true });

const WORK = {
  title: "足りないスキルと道具をそろえる",
  body: "5ステップで、上から順に進める（同時には進めない）。(1) 小林 蓮が、変更点の一覧を利用者向けのお知らせ文に直すスキル release-notes の下書きを skills/release-notes/SKILL.md に書く。本文は15行以内。(2) 中村 葵が、その下書きを導入せずに試す（依頼の try_skills で渡す）。見本の変更点3つを自分で決め、スキルなしとスキルありのお知らせ文を作って比べ、try.md に10行以内で書く。(3) 小林 蓮が、release-notes を版 0.1.0 で導入を申請する。続けて、公式の置き場 anthropics/claude-plugins-official のプラグイン design-tokens（一覧のページにはまだ載っていないが、inspect_tool では取り寄せられる）を調べ、中身を読んで導入を申請する。どちらも確かめる社員は中村 葵。(4) 導入が許可されたら、中村 葵が2つとも試し、それぞれ report_tool_check で結果を出す。design-tokens は、ボタンが1つだけの小さな page.html を作って試す。(5) CEOが使う人を決めたら、山本 大和が両方を使って、お知らせのページ news.html を作る。Web は調べなくてよい。計画・報告・調べた内容は、どれも短く書く。",
  goal: "release-notes と design-tokens を社員が使えるようになり、山本 大和が両方を使って news.html を作っている。",
};

const t0 = Date.now();
const sec = () => Math.round((Date.now() - t0) / 1000);
const note = (kind, d) => console.log(JSON.stringify({ at: sec(), kind, ...d }).slice(0, 5000));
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
    AIDC_TOOLS: "fake",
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
  db.prepare("UPDATE employees SET capabilities = '[\"command\"]' WHERE position = 'member'").run();
  db.prepare("UPDATE employees SET capabilities = '[\"command\",\"install\"]' WHERE handle = 'ren'").run();
  db.close();
  const p = await req("POST", "/api/projects", { ...WORK, completionApproval: false });
  await req("PUT", `/api/projects/${p.id}/fence`, { fence: "standard" });
  const dept = (await req("GET", "/api/org")).departments[0];
  await req("POST", `/api/projects/${p.id}/request`, {
    departmentId: dept.id,
    version: (await req("GET", `/api/projects/${p.id}`)).version,
  });
  const seen = { confirms: [], asks: [] };
  while (sec() < 1500) {
    await win.waitForTimeout(700);
    const [pd, inbox, ops] = await Promise.all([
      req("GET", `/api/projects/${p.id}`),
      req("GET", "/api/inbox"),
      req("GET", "/api/op-confirms"),
    ]);
    if (pd.status === "completed" || pd.status === "cancelled") break;
    for (const c of ops.filter((x) => x.status === "open" || x.status === "paused")) {
      seen.confirms.push(c.detail);
      note("confirm", { detail: c.detail });
      await req("POST", `/api/op-confirms/${c.id}/answer`, { version: c.version, allow: true, scope: "once" });
    }
    for (const r of inbox.filter((x) => x.status === "open")) {
      seen.asks.push({ at: sec(), kind: r.kind, title: r.title });
      note("request", { of: r.kind, title: r.title, body: r.body, tool: r.toolInstall });
      const plan = pd.run?.proposedPlan ?? pd.run?.plan;
      if (r.kind === "plan_review")
        note("plan", {
          steps: plan.steps.map((s) => ({ seq: s.seq, title: s.title, needs: s.needs })),
          shortages: plan.shortages,
        });
      const decision =
        r.kind === "plan_review"
          ? {
              decision: "approve",
              approvalStepIds: [],
              needs: Object.fromEntries(plan.shortages.map((s) => [s.key, s.options[0]])),
            }
          : r.kind === "report"
            ? { decision: "acknowledge" }
            : r.kind === "question"
              ? { decision: "answer", comment: "おまかせします。依頼のとおりに進めてください。" }
              : r.kind === "decision"
                ? { decision: "choose", choice: 0 }
                : r.kind === "tool_use"
                  ? r.toolInstall.report.result === "ok"
                    ? { decision: "approve", audience: { to: r.toolInstall.kind === "skill" ? "all" : "project" } }
                    : { decision: "return", comment: "直せるなら直して、もう一度確かめてください。" }
                  : { decision: "approve" };
      await req("POST", `/api/requests/${r.id}/decide`, { version: r.version, ...decision });
    }
  }
  const pd = await req("GET", `/api/projects/${p.id}`);
  note("result", {
    seconds: sec(),
    status: pd.status,
    ...seen,
    installs: (await req("GET", "/api/tool-installs")).map((t) => ({
      name: t.name,
      version: t.version,
      status: t.status,
      audience: t.audience,
      report: t.report,
    })),
  });
} finally {
  await app.close();
}

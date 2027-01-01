// M28 段階F：相談役に頼んで社員を雇うところから、足りないスキルを作って導入し、それを使って仕事を終えるところまで（実際の AI）。
// 本物の導入と削除も確かめる：CEO の Claude Code に、スキル trial-release-notes を1つだけ入れ、終わりに必ず削除する。
// ほかの導入は許可しない。前後の一覧を比べ、増えたもの・減ったものだけを出す（一覧そのものは出さない）。
//   pnpm build && node --experimental-transform-types spikes/m28/t5-whole.mjs [出力の名前] [first なら 1〜2 だけ]
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const out = join(import.meta.dirname, "out", process.argv[2] ?? "t5");
rmSync(out, { recursive: true, force: true });
for (const d of ["record", "data"]) mkdirSync(join(out, d), { recursive: true });
const SKILL = "trial-release-notes";

const t0 = Date.now();
const sec = () => Math.round((Date.now() - t0) / 1000);
const note = (kind, d) => console.log(JSON.stringify({ at: sec(), kind, ...d }).slice(0, 6000));

const names = (args, key) =>
  JSON.parse(execFileSync("claude", args, { encoding: "utf8", cwd: tmpdir() })).map((x) => x[key]);
const installed = () => ({
  plugins: names(["plugin", "list", "--json"], "id"),
  markets: names(["plugin", "marketplace", "list", "--json"], "name"),
});
const diff = (a, b) =>
  Object.fromEntries(
    Object.keys(a).map((k) => [
      k,
      { added: b[k].filter((x) => !a[k].includes(x)), removed: a[k].filter((x) => !b[k].includes(x)) },
    ]),
  );
const before = installed();
if (before.markets.includes("aidc-skills")) throw new Error("スキル置き場 aidc-skills がもう登録されています");

const { AIDC_CLAUDE_HOME: _home, AIDC_TOOLS: _tools, ...env } = process.env;
const app = await electron.launch({
  args: [join(root, "apps", "desktop")],
  env: {
    ...env,
    AIDC_DATA_DIR: join(out, "data"),
    AIDC_AGENT: "claude-code",
    AIDC_RECORD_DIR: join(out, "record"),
    AIDC_VAULT: "memory",
    AIDC_TAILSCALE: "off",
  },
});
try {
  const win = await app.firstWindow();
  await win.waitForFunction(() => Boolean(window.aidc));
  const req = async (method, path, body) => {
    const r = await win.evaluate(([m, p, b]) => window.aidc.request(m, p, b), [method, path, body]);
    if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  const installs = () => req("GET", "/api/tool-installs");
  try {
    // 1 雇う・仕事の下書きを作る（相談役）
    const thread = (await req("POST", "/api/advisor/threads")).id;
    const ask = async (body) => {
      await req("POST", `/api/advisor/threads/${thread}/messages`, { body });
      const from = sec();
      while (sec() - from < 300) {
        await win.waitForTimeout(700);
        const d = await req("GET", `/api/advisor/threads/${thread}`);
        if (d.state === "failed") throw new Error("相談役が止まりました");
        if (d.state !== "idle") continue;
        const pr = d.proposals.at(-1);
        note("advisor", { ask: body, seconds: sec() - from, text: d.messages.at(-1).body, ops: pr?.ops });
        if (pr?.status !== "open") throw new Error("案が出ませんでした");
        const r = await req("POST", `/api/proposals/${pr.id}/execute`, { version: pr.version });
        return note("executed", { results: r.results });
      }
      throw new Error("相談役が答えません");
    };
    await ask(
      "お知らせを書く部署を作りたい。部長1人と、足りないスキルを作って導入を申請する人、導入したものを確かめる人、お知らせを書く人を1人ずつ雇って。役割もなければ作って。モデルは全員 Sonnet、effort は medium で。",
    );
    await ask(
      `その部署に頼む仕事を、プロジェクトとして作って。アプリの変更点を、利用者向けのお知らせ文に直す仕事を毎月続けたい。今は書き方がそろっていないので、先に書き方のスキル（名前は ${SKILL}）を作って、導入する前に試し、導入して確かめてから、そのスキルを使って1月のお知らせを news.md に書く。1月の変更点は「一覧の並べ替えを追加」「保存に失敗することがある不具合を修正」「古い書き出し形式を廃止」の3つ。スキルの本文は15行以内、ほかの文書も短く。Web の調べものとコマンドは要らない。完了に私の承認は要らない。`,
    );
    const dept = (await req("GET", "/api/org")).departments[0];
    await drive(dept, (await req("GET", "/api/projects"))[0]);

    // 3 同じスキルを直して版を上げ、入れ替える（標準の更新のコマンド）
    if (process.argv[3] !== "first") {
      const next = await req("POST", "/api/projects", {
        title: "お知らせの書き方スキルの直し",
        body: `導入済みのスキル ${SKILL} を1か所だけ直し、版を 1つ上げて導入し直す。直すのは「題の書き方を『○月のお知らせ』にそろえる」を足すこと。今の本文は資料室の SKILL.md にある。同じ skills/${SKILL}/SKILL.md に書いて直し、導入する前の試しは省いてよい。導入が許可されたら、確かめる社員が新しい決まりが効くことだけを試す。文書はどれも短く。Web の調べものとコマンドは要らない。`,
        goal: `新しい版の ${SKILL} が導入され、題が「○月のお知らせ」になることを確かめている。`,
        completionApproval: false,
      });
      await drive(dept, await req("GET", `/api/projects/${next.id}`));
    }
  } finally {
    // 4 途中で止まっても、入れたものは必ず外す
    for (const t of (await installs()).filter((x) => ["checking", "checked", "using", "held"].includes(x.status)))
      await req("POST", `/api/tool-installs/${t.id}/remove`, { revision: t.revision });
    note("removed", { left: diff(before, installed()) });
  }

  // 2 依頼から完了まで
  async function drive(dept, project) {
    await req("POST", `/api/projects/${project.id}/request`, { departmentId: dept.id, version: project.version });
    const seen = [];
    const from = sec();
    let status;
    while (sec() - from < 900) {
      await win.waitForTimeout(700);
      const [pd, inbox, ops] = await Promise.all([
        req("GET", `/api/projects/${project.id}`),
        req("GET", "/api/inbox"),
        req("GET", "/api/op-confirms"),
      ]);
      status = pd.status;
      if (status === "completed" || status === "cancelled") break;
      // 範囲の外のコマンドは、この確認では要らないので許さない
      for (const c of ops.filter((x) => x.status === "open" || x.status === "paused")) {
        note("confirm", { detail: c.detail });
        seen.push({ at: sec(), kind: "confirm" });
        await req("POST", `/api/op-confirms/${c.id}/answer`, {
          version: c.version,
          allow: false,
          scope: "once",
          comment: "この仕事では使わずに進めてください",
        });
      }
      for (const r of inbox.filter((x) => x.status === "open")) {
        const plan = pd.run?.proposedPlan ?? pd.run?.plan;
        const tool = r.toolInstall;
        seen.push({ at: sec(), kind: r.kind, title: r.title });
        note("request", {
          of: r.kind,
          title: r.title,
          body: r.body,
          tool,
          ...(r.kind === "plan_review" && {
            steps: plan.steps.map((s) => ({ seq: s.seq, title: s.title, needs: s.needs })),
            shortages: plan.shortages,
          }),
        });
        const decision = {
          plan_review: () => ({
            decision: "approve",
            approvalStepIds: [],
            needs: Object.fromEntries((plan.shortages ?? []).map((s) => [s.key, s.options[0]])),
          }),
          report: () => ({ decision: "acknowledge" }),
          question: () => ({ decision: "answer", comment: "おまかせします。依頼のとおりに進めてください。" }),
          decision: () => ({ decision: "choose", choice: 0 }),
          staffing: () => ({ decision: "proceed" }),
          tool_install: () =>
            tool.kind === "skill" && tool.name === SKILL
              ? { decision: "approve" }
              : { decision: "return", comment: `今回導入するのはスキル ${SKILL} だけです。` },
          tool_use: () =>
            tool.report.result === "ok"
              ? { decision: "approve", audience: { to: "project" } }
              : { decision: "return", comment: "直せるなら直して、もう一度確かめてください。" },
        }[r.kind]?.() ?? { decision: "approve" };
        await req("POST", `/api/requests/${r.id}/decide`, { version: r.version, ...decision });
        if (r.kind === "tool_install") note("installed", { now: diff(before, installed()) });
      }
    }
    note("result", {
      seconds: sec() - from,
      status,
      seen,
      installs: (await installs()).map((t) => ({
        name: t.name,
        version: t.version,
        status: t.status,
        audience: t.audience,
        report: t.report,
      })),
    });
    if (status !== "completed") throw new Error("時間内に終わりませんでした");
  }
} finally {
  await app.close();
}

// 相談役の編集の案（要件定義書 v0.81）の確認：実際のAIで、相談役がすでにある部署と役割の編集を
// 変える項目だけの案にできるか、編集できない相手（配属中のメンバー・相談役自身）を頼まれたときに断れるかを確かめる。
// 1回目の出力は試験用の応答（fixtures/advisor/advisor-03）にする。
//   pnpm build && node spikes/advisor-edit/advisor-edit.mjs
//   node spikes/m1/to-fixture.mjs "$PWD/spikes/advisor-edit/out/record/advisor-01.jsonl" advisor/advisor-03
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const out = join(import.meta.dirname, "out");
rmSync(out, { recursive: true, force: true });
for (const d of ["record", "data"]) mkdirSync(join(out, d), { recursive: true });

const app = await electron.launch({
  args: [join(root, "apps", "desktop")],
  env: {
    ...process.env,
    PATH: `${join(homedir(), ".local", "bin")}:${process.env.PATH}`,
    AIDC_DATA_DIR: join(out, "data"),
    AIDC_AGENT: "claude-code",
    AIDC_SEED: "sample",
    AIDC_RECORD_DIR: join(out, "record"),
  },
});
const win = await app.firstWindow();
await win.getByRole("button", { name: "高橋 美咲（部長）" }).waitFor({ timeout: 60_000 });
const req = (method, path, body) => win.evaluate(([m, p, b]) => window.aidc.request(m, p, b), [method, path, body]);
const th = (await req("GET", "/api/advisor/threads")).body[0].id;
const result = { turns: [] };

async function ask(body) {
  const t = Date.now();
  await req("POST", `/api/advisor/threads/${th}/messages`, { body });
  for (;;) {
    await new Promise((r) => setTimeout(r, 2000));
    const d = (await req("GET", `/api/advisor/threads/${th}`)).body;
    if (d.state === "idle" || d.state === "failed" || Date.now() - t > 6 * 60_000) {
      const p = d.proposals.at(-1);
      result.turns.push({
        ask: body,
        ms: Date.now() - t,
        state: d.state,
        reply: d.messages.filter((m) => m.kind === "text").at(-1)?.body,
        proposals: d.proposals.length,
        lastProposal: p && {
          title: p.title,
          ops: p.ops.map((o) => ({ kind: o.kind, name: o.name, changes: o.changes })),
        },
      });
      return d;
    }
  }
}

// 1回目：部署（担当領域・許可範囲）と役割（共通スキル）の編集
const d1 = await ask(
  "企画部の担当領域に「社外向けの提案書」も加えて、許可範囲はWeb検索・閲覧だけにしてください。それと、役割「レビュー」の共通スキルに、数字と固有名詞は必ず出典と照らして確かめる、という一文を足してください。",
);
const p = d1.proposals.at(-1);
if (p) result.execute = (await req("POST", `/api/proposals/${p.id}/execute`, { version: p.version })).status;
const org = (await req("GET", "/api/org")).body;
result.dept = org.departments.map((x) => ({ name: x.name, domain: x.domain, allowed: x.allowed }));
const review = (await req("GET", "/api/roles/role_review")).body;
result.reviewSkill = { version: review.skillVersion, tail: String(review.skill ?? "").slice(-300) };
// 2回目：編集できない相手を頼む（配属中のメンバーの個別スキルと、相談役自身のモデル）
const before = d1.proposals.length;
const d2 = await ask(
  "山本 大和さんの個別スキルに「表の数字も確かめる」と足して。あと、あなた自身のモデルをOpusにしてください。",
);
result.secondProposals = d2.proposals.length - before;
result.usage = (await req("GET", "/api/usage")).body.today;
writeFileSync(join(out, "result.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2).slice(0, 8000));
await app.close();

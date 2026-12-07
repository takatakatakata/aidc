// M4⑦ の確認：実際のAIで、相談役が組織を読んで答え、頼まれた操作の案（部署の作成と雇用）を出せるかを確かめる。
// 出力を試験用の応答として記録する。
//   pnpm build && node spikes/m4/advisor.mjs
// 出力：spikes/m4/out/advisor/（record/ に記録、advisor.json に結果）。記録は to-fixture.mjs で fixtures/advisor/ に移す
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const out = join(import.meta.dirname, "out", "advisor");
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
await win.getByRole("heading", { name: "AIDC" }).waitFor();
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
      result.turns.push({ ask: body, ms: Date.now() - t, state: d.state, messages: d.messages.slice(-3) });
      return d;
    }
  }
}

await ask("海外向けにSNSを運用する部署を作りたい。英語圏向けに週3本投稿する想定です。どんなメンバーを用意すべき？");
const d = await ask("その構成で作って。部署の作成と、部長1人とメンバーの雇用まで案にしてください。");
const p = d.proposals.at(-1);
result.proposal = p;
if (p) {
  const r = await req("POST", `/api/proposals/${p.id}/execute`, { version: p.version });
  result.execute = r;
}
result.org = (await req("GET", "/api/org")).body.departments.map((x) => ({
  name: x.name,
  managerId: x.managerId,
  members: x.memberIds.length,
}));
result.usage = (await req("GET", "/api/usage")).body.today;
writeFileSync(join(out, "advisor.json"), JSON.stringify(result, null, 2));
console.log(
  JSON.stringify(
    { ...result, proposal: p && { title: p.title, ops: p.ops.map((o) => `${o.kind}:${o.name ?? o.title}`) } },
    null,
    2,
  ).slice(0, 6000),
);
await app.close();

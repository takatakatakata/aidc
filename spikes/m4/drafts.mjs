// M4④ の確認：実際のAIで、相談役が雇用の案と部長の権限の案を作れるかを確かめ、出力を試験用の応答として記録する。
//   pnpm build && node spikes/m4/drafts.mjs
// 出力：spikes/m4/out/（record/ に記録、drafts.json に結果）。記録は to-fixture.mjs で fixtures/draft/ に移す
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
await win.getByRole("heading", { name: "AIDC" }).waitFor();
const req = (method, path, body) => win.evaluate(([m, p, b]) => window.aidc.request(m, p, b), [method, path, body]);
const org = (await req("GET", "/api/org")).body;
const dept = org.departments[0];
const result = {};
let t = Date.now();
result.hire = await req("POST", "/api/drafts/hire", {
  profile:
    "社内向けツールの動作テスト。合格条件に沿ってテスト項目を作り、結果を記録する。漏れのないテスト項目を作れて、再現手順を正確に書ける人。",
  roleId: "role_review",
  position: "member",
  departmentId: dept.id,
});
result.hireMs = Date.now() - t;
t = Date.now();
result.authority = await req("POST", "/api/drafts/authority", {
  text: "調べもののためのWeb検索は部長の判断で進めてよい。コマンドの実行はCEOに確認すること。",
  departmentId: dept.id,
});
result.authorityMs = Date.now() - t;
result.usage = (await req("GET", "/api/usage")).body.today;
writeFileSync(join(out, "drafts.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
await app.close();

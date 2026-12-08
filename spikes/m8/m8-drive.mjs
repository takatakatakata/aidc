// M8 の段階の終わりの確認：実際のAIで、新規雇用の案（名前・ID・個別スキル・見た目の条件）を作り、
// 見た目を生成して下書きに保存する。画面を閉じて開き直し、下書きから続けて雇用すると下書きが消えることを確かめる。
//   pnpm build && node spikes/m8/m8-drive.mjs
// 出力：spikes/m8/out/drive/（log.json に経過、result.json に結果、shots/ に画面）
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const out = join(import.meta.dirname, "out", "drive");
rmSync(out, { recursive: true, force: true });
for (const d of ["record", "data", "shots"]) mkdirSync(join(out, d), { recursive: true });

const log = [];
const t0 = Date.now();
const note = (kind, detail = {}) => {
  const e = { at: Math.round((Date.now() - t0) / 1000), kind, ...detail };
  log.push(e);
  console.log(JSON.stringify(e).slice(0, 400));
  writeFileSync(join(out, "log.json"), JSON.stringify(log, null, 2));
};
const checks = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok: Boolean(ok), detail });
  note(ok ? "pass" : "FAIL", { name, detail });
};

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
await win.setViewportSize({ width: 1440, height: 900 });
const req = async (method, path, body) => {
  const r = await win.evaluate(([m, p, b]) => window.aidc.request(m, p, b), [method, path, body]);
  if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
let shotN = 0;
const shot = (name) => win.screenshot({ path: join(out, "shots", `${String(shotN++).padStart(2, "0")}-${name}.png`) });
const dock = () => win.getByRole("navigation", { name: "ツールバー" });
const openHire = async () => {
  await dock().getByRole("button", { name: "人事", exact: true }).click();
  await win.getByRole("button", { name: "新規雇用" }).click();
};

let result = "error";
try {
  await win.locator(".of-canvas").waitFor();
  const health = await req("GET", "/api/health");
  if (!health.agent.available || health.agent.loggedIn === false) throw new Error("Claude Code が使えません");
  note("started", { agent: health.agent.version });

  // 1. 担当業務と人材像から、実際のAIで案を作り、見た目を生成して下書きに保存する
  await openHire();
  const hire = win.getByRole("dialog", { name: "新規雇用" });
  await win
    .locator("#h-profile")
    .fill("社内向けの手引きや早見表の文章の見直し。分かりにくい言い回しを直し、新人にも読める言葉にする。");
  await hire.getByRole("button", { name: "案を作る" }).click();
  await hire.getByRole("button", { name: "案を作り直す" }).waitFor({ timeout: 180_000 });
  const proposed = {
    name: await win.locator("#h-name").inputValue(),
    handle: await win.locator("#h-id").inputValue(),
    skill: await win
      .locator("#h-skill")
      .inputValue()
      .catch(() => ""),
  };
  note("proposal", proposed);
  check("AIが名前とIDの案を作った", proposed.name && proposed.handle, proposed);
  await hire.getByRole("button", { name: "生成する" }).click();
  await hire.getByRole("button", { name: "再生成する" }).waitFor();
  await hire.getByRole("button", { name: "下書きに保存" }).click();
  await hire.getByText(/下書きに保存しました/).waitFor();
  await shot("saved");
  const saved = await req("GET", "/api/form-drafts?kind=hire");
  check(
    "案と見た目を下書きに残した",
    saved.length === 1 && saved[0].title === proposed.name && saved[0].data.form.appearance && saved[0].data.drafted,
    saved.map((d) => d.title),
  );
  await win.getByRole("button", { name: "閉じる", exact: true }).click();
  check("保存した後は尋ねずに閉じた", (await win.getByRole("alertdialog").count()) === 0);

  // 2. 開き直し、下書きから続けて雇用する
  await openHire();
  await hire
    .getByRole("region", { name: "下書き（1件）" })
    .getByRole("button", { name: proposed.name, exact: true })
    .click();
  const reopened = {
    name: await win.locator("#h-name").inputValue(),
    handle: await win.locator("#h-id").inputValue(),
  };
  check("下書きの案を読み込んだ", reopened.name === proposed.name && reopened.handle === proposed.handle, reopened);
  await shot("reopened");
  await hire.getByRole("button", { name: "この内容で雇用する" }).click();
  await win.getByRole("dialog", { name: new RegExp(proposed.name) }).waitFor();
  await shot("hired");
  const org = await req("GET", "/api/org");
  const emp = org.employees.find((e) => e.handle === proposed.handle);
  check("雇用した", emp && emp.name === proposed.name && emp.appearance, emp?.name);
  check("下書きが消えた", (await req("GET", "/api/form-drafts?kind=hire")).length === 0);
  result = checks.every((c) => c.ok) ? "pass" : "fail";
} catch (e) {
  note("error", { error: String(e?.stack ?? e) });
  await shot("error").catch(() => {});
}
writeFileSync(
  join(out, "result.json"),
  JSON.stringify({ result, minutes: ((Date.now() - t0) / 60000).toFixed(1), checks }, null, 2),
);
note("result", { result });
await app.close();

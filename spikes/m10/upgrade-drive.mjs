// M10 の段階の終わりの確認：古い版（M8、保存データの版16）で使っていたデータ領域を、インストール版（.app）に置き換えて開く。
// - 古い版で会社名を変えて閉じる
// - インストール版を Finder から開いたときと同じ最小の環境変数で起動し、更新の前のバックアップ・保存データの移行・
//   データが残ること・初回の案内が出ないことを確かめる
// - 実際のAI（インストール済みの Claude Code）で相談役に1回相談し、答えが返ることを確かめる
// - 閉じると実行サービスが止まる（印のファイルが消える）ことを確かめる
//   使い方：古い版を別の場所に用意してビルドし（git worktree add <old> da86eaf; pnpm install; pnpm build）、
//   インストール版を作ってから（pnpm package:mac）
//   OLD=<old> node spikes/m10/upgrade-drive.mjs
// 出力：spikes/m10/out/upgrade/（log.json に経過、result.json に結果、shots/ に画面）
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const old = process.env.OLD;
if (!old) throw new Error("OLD に古い版の場所を指定してください");
const out = join(import.meta.dirname, "out", "upgrade");
rmSync(out, { recursive: true, force: true });
const dataDir = join(out, "data");
for (const d of ["data", "shots"]) mkdirSync(join(out, d), { recursive: true });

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
const api = (win, method, path, body) =>
  win.evaluate(async ([m, p, b]) => (await window.aidc.request(m, p, b)).body, [method, path, body]);
const shot = (win, name) => win.screenshot({ path: join(out, "shots", `${name}.png`) });

// 1. 古い版
{
  const app = await electron.launch({
    args: [join(old, "apps", "desktop")],
    cwd: old,
    env: { ...process.env, AIDC_DATA_DIR: dataDir, AIDC_AGENT: "replay", AIDC_SEED: "sample", AIDC_TAILSCALE: "off" },
  });
  const win = await app.firstWindow();
  await win.getByRole("navigation", { name: "ツールバー" }).waitFor();
  const health = await api(win, "GET", "/api/health");
  const org = await api(win, "GET", "/api/org");
  await api(win, "POST", "/api/company", {
    name: "検証商事",
    ceoName: org.employees.find((e) => e.id === org.company.ceoId).name,
    ceoHandle: "ceo",
    version: org.company.version,
  });
  note("old", { schema: health.store.schemaVersion, departments: org.departments.map((d) => d.name) });
  await shot(win, "1-old");
  await app.close();
}

// 2. インストール版（Finder から開いたときと同じ最小の環境変数）
const exe = join(root, "apps", "desktop", "release", "mac-arm64", "AIDC.app", "Contents", "MacOS", "AIDC");
const env = {
  HOME: homedir(),
  USER: process.env.USER,
  LOGNAME: process.env.USER,
  SHELL: "/bin/zsh",
  TMPDIR: tmpdir(),
  PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
  AIDC_DATA_DIR: dataDir,
  AIDC_TAILSCALE: "off",
};
const app = await electron.launch({ executablePath: exe, env });
const win = await app.firstWindow();
await win.setViewportSize({ width: 1280, height: 800 });
await win.getByRole("navigation", { name: "ツールバー" }).waitFor();
const health = await api(win, "GET", "/api/health");
const backups = await api(win, "GET", "/api/data/backups");
const org = await api(win, "GET", "/api/org");
const setup = await api(win, "GET", "/api/setup");
const history = await api(win, "GET", "/api/history?limit=50");
const update = backups.backups.find((b) => b.reason === "update");
check(
  "インストール版で開いた",
  health.appVersion === JSON.parse(readFileSync(join(root, "apps", "desktop", "package.json"), "utf8")).version,
  { app: health.appVersion, agent: health.agent },
);
check("Claude Code とログインを見つけた", health.agent.mode === "claude-code" && health.agent.available, health.agent);
check("保存データを最新の版に移行した", health.store.schemaVersion === backups.schemaVersion, health.store);
check("移行の前にバックアップを作った", update && update.schemaVersion < health.store.schemaVersion, update);
check("会社名と部署が残っている", org.company.name === "検証商事" && org.departments.some((d) => d.name === "企画部"), {
  company: org.company.name,
  departments: org.departments.map((d) => d.name),
});
check("部署がある会社には初回の案内を出さない", setup.done === true, { done: setup.done });
check(
  "移行したことを業務履歴に残した",
  JSON.stringify(history).includes("移行しました"),
  (history.items ?? history).slice?.(0, 3),
);
await shot(win, "2-installed");

// 3. 実際のAIで相談役に1回相談する
await win.getByRole("navigation", { name: "ツールバー" }).getByRole("button", { name: "Message", exact: true }).click();
await win
  .getByRole("navigation", { name: "部屋" })
  .getByRole("button", { name: /^相談役/ })
  .click();
await win.getByLabel("メッセージ").fill("いまの会社の部署と、それぞれの人数を短く教えてください。");
await win.getByRole("button", { name: "送信" }).click();
note("asked");
// 相談役の答え（CEOの発言の次の発言）を待つ
const answers = win.locator(".msg article.m");
try {
  await win.waitForFunction(() => document.querySelectorAll(".msg article.m").length >= 2, null, { timeout: 240_000 });
  await win.getByText(/が答えています/).waitFor({ state: "hidden", timeout: 30_000 });
  const text = (await answers.last().locator(".m-text").textContent()) ?? "";
  check("相談役（実際のAI）が答え、会社の部署を踏まえていた", text.includes("企画部"), text.slice(0, 300));
} catch (e) {
  check("相談役（実際のAI）が答え、会社の部署を踏まえていた", false, String(e).slice(0, 200));
}
await win.waitForTimeout(2000);
await shot(win, "3-advisor");
const usage = await api(win, "GET", "/api/usage");
note("usage", { auth: usage.auth, today: usage.today });

// 4. 閉じると実行サービスが止まる
await app.close();
await new Promise((r) => setTimeout(r, 1000));
check("閉じると実行サービスが止まった", !existsSync(join(dataDir, "service.pid")));
check(
  "バックアップの中身が残っている",
  readdirSync(join(dataDir, "backups")).length > 0,
  readdirSync(join(dataDir, "backups")),
);

const ok = checks.every((c) => c.ok);
writeFileSync(join(out, "result.json"), JSON.stringify({ ok, checks }, null, 2));
note(ok ? "ALL PASS" : "SOME FAILED", { passed: checks.filter((c) => c.ok).length, total: checks.length });
process.exit(ok ? 0 : 1);

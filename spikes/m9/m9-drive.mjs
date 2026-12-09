// M9 の段階の終わりの確認：実際のAIと実際の Tailscale で、スマホ（このMacの Chrome を iPhone の大きさにして、
// Tailscale の名前で開く）から登録・本人確認の鍵の登録・プロジェクトの作成と依頼を行い、部長（実際のAI）の
// 計画書の確認をスマホで Face ID（Chrome の仮想の認証器）を通して承認する。PCから後で同じ依頼を操作すると
// 「すでに対応済み」と出ることと、スマホから中断できることを確かめる。
//   pnpm build && node spikes/m9/m9-drive.mjs
// 出力：spikes/m9/out/drive/（log.json に経過、result.json に結果、shots/ に画面）
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron, chromium, devices } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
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
const browser = await chromium.launch({ channel: "chrome", headless: true });
const ctx = await browser.newContext({ ...devices["iPhone 15"], locale: "ja-JP" });
const page = await ctx.newPage();
const shot = (n, p = page) => p.screenshot({ path: join(out, "shots", `${n}.png`) });
const call = (p, method, path, body) =>
  p.evaluate(
    ([m, u, b]) =>
      window.aidc.request(m, u, b).then(
        (r) => r,
        (e) => ({ status: 0, body: { error: e.message } }),
      ),
    [method, path, body],
  );
const pc = async (method, path, body) => {
  const r = await call(win, method, path, body);
  if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
let result = "fail";
try {
  await win.locator(".of-canvas").waitFor();
  note("agent", { status: (await pc("GET", "/api/health")).agent });

  // 登録：PCでQRコードのURLを出し、スマホで申し込み、PCで許可する
  const pairing = await pc("POST", "/api/devices/pairings");
  note("pairing", { url: pairing.url.replace(/#.*/, "#pair=…") });
  await page.goto(pairing.url);
  await page.getByRole("button", { name: "登録を申し込む" }).click();
  await page.getByText("PCの許可を待っています").waitFor();
  const pending = (await pc("GET", "/api/devices")).find((d) => d.status === "pending");
  await pc("POST", `/api/devices/${pending.id}/approve`, { version: pending.version });
  await page.getByText("件の対応待ち").waitFor({ timeout: 60_000 });
  check("スマホを登録した", true, pending.name);

  // 本人確認の鍵：Chrome の仮想の認証器を Face ID の代わりにする
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
    },
  });
  const tabs = page.getByRole("navigation", { name: "画面の切り替え" });
  await tabs.getByRole("button", { name: "設定" }).click();
  await page.getByRole("button", { name: "Face ID を登録する" }).click();
  await page.getByText("Face ID などで確認します（鍵を登録済み）").waitFor();
  check("本人確認の鍵を登録した", true);

  // スマホからプロジェクトを作成し、企画部に依頼する
  await tabs.getByRole("button", { name: "プロジェクト" }).click();
  await page.getByRole("button", { name: "プロジェクトを作成" }).first().click();
  await page.getByLabel("プロジェクト名").fill("来客時の受付対応の手順を1枚にまとめる");
  await page
    .getByRole("textbox", { name: "内容" })
    .fill(
      "受付に来たお客様への対応（挨拶、用件の確認、担当者への連絡、待合の案内）を、新人でも迷わない1枚の手順にしたい。",
    );
  await page
    .getByLabel("目標・合格条件")
    .fill("A4で1ページ。手順が5〜8個の番号付きで、よくある例外（担当者不在・アポなし）の対応が書かれている。");
  await shot("1-create");
  await page.getByRole("button", { name: "作成する" }).click();
  await page.getByRole("button", { name: "部署に依頼" }).click();
  await page.getByRole("radio", { name: /企画部/ }).check();
  await page.getByRole("button", { name: "依頼する" }).click();
  await page.waitForTimeout(1500);
  const project = (await pc("GET", "/api/projects")).find((p) => p.title.startsWith("来客時の受付対応"));
  check("スマホから依頼した", project && project.status !== "draft", project?.status);
  const hist = await pc("GET", "/api/history?limit=50").catch(() => null);
  note("history", { sample: JSON.stringify(hist)?.slice(0, 300) });
  await shot("2-requested");

  // 部長（実際のAI）の計画書の確認を待つ
  await tabs.getByRole("button", { name: "受信箱" }).click();
  const card = page.getByRole("article", { name: /^計画書の確認/ });
  await card.waitFor({ timeout: 15 * 60_000 });
  note("plan", { title: await card.locator("b").first().textContent() });
  await shot("3-inbox");
  await card.getByRole("button", { name: "計画書を確認する" }).click();
  await page.waitForTimeout(1000);
  await shot("4-plan");
  await page.getByRole("button", { name: /^承認する/ }).click();
  await page.getByRole("button", { name: "Face ID で確認する" }).click();
  await page.waitForTimeout(2000);
  const req = (await pc("GET", "/api/inbox")).find((r) => r.kind === "plan_review");
  check("スマホで Face ID を通して承認した", req?.status === "approved" && req.decidedDevice === "スマホ（iPhone）", {
    status: req?.status,
    device: req?.decidedDevice,
  });
  await page
    .getByRole("button", { name: "戻る" })
    .click()
    .catch(() => {});
  await shot("5-approved");

  // PCから後で同じ依頼を操作する
  const late = await call(win, "POST", `/api/requests/${req.id}/decide`, {
    decision: "approve",
    version: 1,
    approvalStepIds: [],
  });
  check(
    "PCの後の操作に「すでに対応済み」と出る",
    late.status === 409 && /すでに対応済みです（スマホ（iPhone）で承認済み）/.test(late.body.error),
    late.body.error,
  );
  await win.waitForTimeout(500);

  // これ以上AIを使わないよう、スマホから中断する
  const p2 = (await pc("GET", "/api/projects")).find((p) => p.id === project.id);
  const paused = await call(page, "POST", `/api/projects/${project.id}/pause`, { version: p2.version });
  check("スマホから中断した", paused.status === 200, paused.body?.status ?? paused.body?.error);
  result = checks.every((c) => c.ok) ? "pass" : "fail";
} catch (e) {
  note("error", { error: String(e?.stack ?? e) });
  await shot("error").catch(() => {});
  await shot("error-pc", win).catch(() => {});
}
// 後片付け：登録を解除し、Tailscale の中継を外す
try {
  for (const d of (await pc("GET", "/api/devices")).filter((x) => x.status === "active"))
    await pc("POST", `/api/devices/${d.id}/revoke`, { version: d.version });
  await pc("POST", "/api/mobile/stop");
} catch (e) {
  note("cleanup", { error: String(e) });
}
writeFileSync(
  join(out, "result.json"),
  JSON.stringify({ result, minutes: ((Date.now() - t0) / 60000).toFixed(1), checks }, null, 2),
);
note("result", { result });
await browser.close();
await app.close();

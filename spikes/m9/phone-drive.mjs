// M9③④の確認のスマホの側：このMacの Chrome（使い捨ての利用者設定）を iPhone の画面の大きさにして、
// pair-drive.mjs が出した登録用の URL を開き、申し込み・PCの許可待ち・受信箱までを撮る。
//   node spikes/m9/phone-drive.mjs
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const { chromium, devices } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const out = join(import.meta.dirname, "out", "pair");
const urlFile = join(out, "url.txt");
for (let i = 0; i < 120 && !existsSync(urlFile); i++) await new Promise((r) => setTimeout(r, 1000));
const url = readFileSync(urlFile, "utf8").trim();
mkdirSync(join(out, "phone"), { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true });
const ctx = await browser.newContext({ ...devices["iPhone 15"], locale: "ja-JP" });
const page = await ctx.newPage();
const shot = (n) => page.screenshot({ path: join(out, "phone", `${n}.png`) });
const log = [];
page.on("console", (m) => log.push(`${m.type()}: ${m.text()}`));
try {
  await page.goto(url);
  await page.getByRole("button", { name: "登録を申し込む" }).waitFor();
  await shot("1-pair");
  await page.getByRole("button", { name: "登録を申し込む" }).click();
  await page.getByText("PCの許可を待っています").waitFor();
  await shot("2-waiting");
  await page.getByText("件の対応待ち").waitFor({ timeout: 60_000 });
  await shot("3-inbox");
  await page.getByRole("button", { name: "設定" }).click();
  await shot("4-settings");
  // 開き直しても登録のまま（クッキー）
  await page.goto(url.split("#")[0]);
  await page.getByText("件の対応待ち").waitFor();
  console.log("ok", page.url());
} catch (e) {
  console.error(e);
  await shot("error").catch(() => {});
}
console.log(log.slice(-10).join("\n"));
await browser.close();

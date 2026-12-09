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
  const tabs = page.getByRole("navigation", { name: "画面の切り替え" });
  await tabs.getByRole("button", { name: "Message" }).click();
  await shot("4-rooms");
  await page.locator(".ph-row").nth(1).click();
  await page.locator(".ph-room .composer").waitFor();
  await shot("5-room");
  await tabs.getByRole("button", { name: "プロジェクト" }).click();
  await page.waitForTimeout(500);
  await shot("6-projects");
  await page
    .locator(".ph-sheet-root .rowlink, .ph-sheet-root tbody tr")
    .first()
    .click()
    .catch(() => {});
  await page.waitForTimeout(500);
  await shot("7-project");
  await tabs.getByRole("button", { name: "人事" }).click();
  await page.waitForTimeout(500);
  await shot("8-people");
  await page.locator(".ph-seg").getByRole("button", { name: "部署", exact: true }).click();
  await page.waitForTimeout(500);
  await shot("9-depts");
  await tabs.getByRole("button", { name: "設定" }).click();
  await shot("10-settings");
  await page.getByRole("button", { name: /^利用枠/ }).click();
  await page.waitForTimeout(500);
  await shot("11-usage");
  await page.getByRole("button", { name: "戻る" }).click();
  await page.getByRole("button", { name: /^設定/ }).first().click();
  await page.waitForTimeout(500);
  await shot("12-settings-sheet");
  // 本人確認：Chrome の仮想の認証器（Face ID の代わり）で、鍵の登録と操作の前の確認を通す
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
  await page.getByRole("button", { name: "戻る" }).click();
  await shot("13-settings-passkey");
  await page.getByRole("button", { name: "Face ID を登録する" }).click();
  await page.getByText("Face ID などで確認します（鍵を登録済み）").waitFor();
  await shot("14-registered");
  const pending = page.evaluate(() => window.aidc.request("POST", "/api/requests/none/decide", { action: "approve" }));
  await page.getByRole("button", { name: "Face ID で確認する" }).waitFor();
  await shot("15-verify");
  await page.getByRole("button", { name: "Face ID で確認する" }).click();
  console.log("verified op", JSON.stringify(await pending));
  const cancelled = page.evaluate(() =>
    window.aidc.request("POST", "/api/requests/none/decide", { action: "approve" }),
  );
  await page.getByRole("button", { name: "やめる" }).click();
  console.log("cancelled op", JSON.stringify(await cancelled));
  // PCに接続できないとき：帯を出して操作を断り、開き直しても覚えている入れ物で開き、つながったら戻る
  await tabs.getByRole("button", { name: "受信箱" }).click();
  await page.waitForTimeout(1500);
  await ctx.setOffline(true);
  const refused = await page.evaluate(() =>
    window.aidc.request("POST", "/api/projects/x/pause", {}).then(
      (r) => r.status,
      (e) => e.message,
    ),
  );
  console.log("offline op", refused);
  await page.getByText("PCに接続できません").first().waitFor({ timeout: 20_000 });
  await shot("16-offline");
  await page.reload().catch((e) => console.log("reload", e.message));
  await page.getByText("PCに接続できません").first().waitFor({ timeout: 20_000 });
  await shot("17-offline-reopen");
  await ctx.setOffline(false);
  await page.getByText("件の対応待ち").waitFor({ timeout: 30_000 });
  console.log("back online");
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

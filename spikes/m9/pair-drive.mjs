// M9③④の確認：AIDC を起動し、PCの側で登録用のQRコード（URL）を出して、申し込みが来たら許可する。
// スマホの側は、実機か、このMacのブラウザで URL を開いて操作する。
//   pnpm build && node spikes/m9/pair-drive.mjs [分]
// 出力：spikes/m9/out/pair/（url.txt、shots/）
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const out = join(import.meta.dirname, "out", "pair");
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "data"), { recursive: true });
const minutes = Number(process.argv[2] ?? 10);

const app = await electron.launch({
  args: [join(root, "apps", "desktop")],
  env: { ...process.env, AIDC_DATA_DIR: join(out, "data"), AIDC_AGENT: "replay", AIDC_SEED: "sample" },
});
const win = await app.firstWindow();
await win.setViewportSize({ width: 1440, height: 900 });
const req = async (method, path, body) => {
  const r = await win.evaluate(([m, p, b]) => window.aidc.request(m, p, b), [method, path, body]);
  if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
try {
  await win.locator(".of-canvas").waitFor();
  console.log("mobile", JSON.stringify(await req("GET", "/api/mobile")));
  // 受信箱に1件あるよう、計画書の確認を待つ状態にはしない（初期データのまま）。画面のQRコードも出す
  await win.getByRole("navigation", { name: "ツールバー" }).getByRole("button", { name: "設定" }).click();
  await win.getByRole("button", { name: "通知設定" }).click();
  await win.screenshot({ path: join(out, "pc-notify.png") });
  await win.getByRole("button", { name: "スマホからの操作" }).click();
  await win
    .getByText("次にやること")
    .waitFor({ timeout: 30_000 })
    .catch(() => {});
  await win.screenshot({ path: join(out, "pc-mobile.png") });
  await win.getByRole("button", { name: "端末を追加" }).click();
  await win.locator(".pair-qr").waitFor({ timeout: 90_000 });
  await win.screenshot({ path: join(out, "pc-qr.png") });
  // 画面のQRコードの中身は読めないので、このMacのブラウザで開く分はAPIで別に作る（どちらも使い捨て）
  const pairing = await req("POST", "/api/devices/pairings");
  writeFileSync(join(out, "url.txt"), pairing.url);
  console.log("url", pairing.url);
  const deadline = Date.now() + minutes * 60_000;
  let approved = false;
  while (Date.now() < deadline) {
    const list = await req("GET", "/api/devices");
    const pending = list.find((d) => d.status === "pending");
    if (pending && !approved) {
      await win.screenshot({ path: join(out, "pc-pending.png") });
      await win.getByRole("button", { name: "許可する" }).click();
      approved = true;
      console.log("approved", pending.name);
      await win.waitForTimeout(1000);
      await win.screenshot({ path: join(out, "pc-approved.png") });
    }
    await win.waitForTimeout(1000);
  }
  // 終わりに：登録を解除し、受け付けをやめる
  for (const d of (await req("GET", "/api/devices")).filter((x) => x.status === "active"))
    await req("POST", `/api/devices/${d.id}/revoke`, { version: d.version });
  await win.getByRole("button", { name: "受け付けをやめる" }).click();
  await win.getByRole("alert").getByRole("button", { name: "受け付けをやめる" }).click();
  await win.getByText("受け付けていません").waitFor({ timeout: 30_000 });
  await win.getByText(/解除した端末/).click();
  await win.getByText(/解除した端末/).scrollIntoViewIfNeeded();
  await win.screenshot({ path: join(out, "pc-stopped.png") });
  console.log("stopped", JSON.stringify(await req("GET", "/api/mobile")));
} catch (e) {
  console.error(e);
  await win.screenshot({ path: join(out, "error.png") }).catch(() => {});
}
await app.close();

// M7⑦ 見た目の点検：試験用の応答で起動し、M7で作った画面と主な画面を撮る。
// 使い方：pnpm build のあと node spikes/m7/shots.mjs（出力は spikes/m7/out/shots/）

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const out = join(root, "spikes", "m7", "out", "shots");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const dataDir = mkdtempSync(join(tmpdir(), "aidc-shots-"));

const app = await electron.launch({
  args: [join(root, "apps", "desktop")],
  env: { ...process.env, AIDC_DATA_DIR: dataDir, AIDC_AGENT: "replay", AIDC_SEED: "sample", AIDC_SAVE_DIR: dataDir },
});
const win = await app.firstWindow();
await win.setViewportSize({ width: 1440, height: 900 });
await win.getByRole("heading", { name: "AIDC" }).waitFor();
await win.waitForTimeout(800);
const shot = async (name) => {
  await win.waitForTimeout(300);
  await win.screenshot({ path: join(out, `${name}.png`) });
};
/** 開いているシートの中で、縦に流れる部分を動かす */
const scroll = (top) =>
  win.evaluate((y) => {
    document.querySelector(".scrim")?.scrollTo(0, y);
  }, top);
const tab = async (name) => {
  await win.getByRole("button", { name, exact: true }).click();
  await shot(`settings-${name}`);
};
await shot("office");
await win.getByRole("button", { name: "設定", exact: true }).click();
await shot("settings-AI接続");
await tab("実行管理");
await scroll(900);
await shot("settings-実行管理-2");
await tab("オフィス表示");
await tab("アクセス権限");
await win.getByRole("button", { name: "データ管理" }).click();
await win.getByRole("button", { name: "今すぐバックアップ" }).click();
await win.getByRole("cell", { name: "手動" }).waitFor();
await shot("settings-データ管理");
for (const [i, y] of [700, 1400, 2100].entries()) {
  await scroll(y);
  await shot(`settings-データ管理-${i + 2}`);
}
await win.getByRole("button", { name: "閉じる" }).click();
// 最初に開くエリアを企画部にして、部署の札を部署名だけにして開き直す
await win.evaluate(async () => {
  const w = window;
  const org = (await w.aidc.request("GET", "/api/org")).body;
  const s = (await w.aidc.request("GET", "/api/settings")).body;
  await w.aidc.request("POST", "/api/settings", {
    values: { "office.start": org.departments[0].id, "office.plate": "name", "office.names": "hover" },
    version: s.version,
  });
});
await win.reload();
await win.getByRole("heading", { name: "AIDC" }).waitFor();
await win.waitForTimeout(1200);
await shot("office-企画部から");
await app.close();
rmSync(dataDir, { recursive: true, force: true });
console.log("saved to", out);

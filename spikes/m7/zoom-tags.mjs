// M7⑧ 名前の札の重なりの確認：全体表示を縮めて、札どうしが重なる状態を撮る（出力は spikes/m7/out/shots/）
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const out = join(root, "spikes", "m7", "out", "shots");
mkdirSync(out, { recursive: true });
const dataDir = mkdtempSync(join(tmpdir(), "aidc-zoom-"));
const app = await electron.launch({
  args: [join(root, "apps", "desktop")],
  env: { ...process.env, AIDC_DATA_DIR: dataDir, AIDC_AGENT: "replay", AIDC_SEED: "sample" },
});
const win = await app.firstWindow();
await win.setViewportSize({ width: 1440, height: 900 });
await win.getByRole("heading", { name: "AIDC" }).waitFor();
await win.waitForTimeout(800);
await win.mouse.move(640, 260);
await win.keyboard.down("Control");
for (let i = 0; i < 4; i++) {
  await win.mouse.wheel(0, 20);
  await win.waitForTimeout(150);
}
await win.keyboard.up("Control");
await win.waitForTimeout(800);
await win.screenshot({ path: join(out, "office-縮小.png") });
const n = await win.evaluate(
  () => [...document.querySelectorAll(".of-name")].filter((e) => getComputedStyle(e).display !== "none").length,
);
console.log("shown name tags:", n);
await app.close();
rmSync(dataDir, { recursive: true, force: true });

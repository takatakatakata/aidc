// 本番の描き方で社員の見た目を並べた画像を作る：node spikes/look/sheet.mjs
// → out/sheet-parts-*.png（パーツ）、out/sheet-acts-*.png（動き）、out/sheet-random-*.png（おまかせ）、out/sheet-ears-*.png（動物の耳と肌）、out/sheet-hair-*.png（髪の長さと目）
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron } from "@playwright/test";

const here = import.meta.dirname;
const root = join(here, "..", "..");
const out = join(here, "out");
mkdirSync(out, { recursive: true });
const js = execFileSync(
  join(root, "node_modules/.bin/esbuild"),
  [join(here, "sheet.ts"), "--bundle", "--format=iife", "--charset=utf8"],
  { encoding: "utf8" },
);
const css = `body{margin:0;padding:24px;font:13px/1.5 "Hiragino Sans",sans-serif;background:#fff}
canvas{image-rendering:pixelated;display:block}h2{font-size:16px;margin:16px 0 8px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(var(--w),1fr));gap:8px}
.card{border:1px solid #e4e1da;border-radius:6px;padding:8px 4px;text-align:center}
.row{display:flex;justify-content:center;gap:4px}`;
const dir = mkdtempSync(join(tmpdir(), "aidc-look-"));
const html = join(dir, "sheet.html");
writeFileSync(
  join(dir, "main.cjs"),
  `const{app,BrowserWindow}=require("electron");app.setPath("userData",${JSON.stringify(join(dir, "profile"))});app.whenReady().then(()=>new BrowserWindow({show:false}).loadURL("about:blank"));`,
);
const app = await electron.launch({
  executablePath: join(root, "apps/desktop/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"),
  args: [join(dir, "main.cjs")],
});
try {
  const win = await app.firstWindow();
  for (const [view, cell] of [
    ["parts", 184],
    ["acts", 72],
    ["random", 100],
    ["ears", 250],
    ["hair", 250],
  ]) {
    writeFileSync(
      html,
      `<!doctype html><meta charset="utf-8"><style>:root{--w:${cell}px}${css}</style><body><script>${js}</script>`,
    );
    await win.setViewportSize({ width: 1400, height: 1200 });
    await win.goto("about:blank");
    await win.goto(`file://${html}#${view}`);
    await win.waitForTimeout(200);
    const height = await win.evaluate(() => document.documentElement.scrollHeight);
    for (let i = 0; i * 1200 < height; i++) {
      await win.evaluate((y) => window.scrollTo(0, y), i * 1200);
      await win.screenshot({ path: join(out, `sheet-${view}-${i}.png`) });
    }
    console.log(view, height);
  }
} finally {
  await app.close();
}

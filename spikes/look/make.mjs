// 見た目のパーツを増やす見本を作る：node spikes/look/make.mjs
// out/look-sample.html（さわれる見本）と、その画面・パーツの一覧・組み合わせの例の画像を出す
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron } from "@playwright/test";

const here = import.meta.dirname;
const root = join(here, "..", "..");
const out = join(here, "out");
mkdirSync(out, { recursive: true });

const js = execFileSync(
  join(root, "node_modules/.bin/esbuild"),
  [join(here, "sample.ts"), "--bundle", "--format=iife", "--charset=utf8", "--minify"],
  { encoding: "utf8" },
);
const css =
  readFileSync(join(root, "apps/web/src/styles.css"), "utf8") + readFileSync(join(here, "sample.css"), "utf8");
const html = join(out, "look-sample.html");
writeFileSync(
  html,
  `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>見た目を選ぶ（見本）</title><style>${css}</style></head><body><div id="root"></div><script>${js.replaceAll("</script", "<\\/script")}</script></body></html>`,
);

const dir = mkdtempSync(join(tmpdir(), "aidc-look-"));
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
  const errors = [];
  win.on("pageerror", (e) => errors.push(e.message));
  const open = async (w, h, hash = "") => {
    await win.setViewportSize({ width: w, height: h });
    await win.goto("about:blank");
    await win.goto(`file://${html}${hash}`);
    await win.waitForTimeout(200);
  };
  const shot = (name, fullPage = false) => win.screenshot({ path: join(out, `${name}.png`), fullPage });
  for (const name of ["parts1", "parts2"]) {
    await open(1680, 800, `#${name}`);
    const height = await win.evaluate(() => document.querySelector(".all").scrollHeight);
    await win.setViewportSize({ width: 1680, height });
    await shot(name);
  }
  await open(560, 400, "#try");
  await win.addStyleTag({
    content:
      ".all{width:1000px}.people .fig{overflow:hidden;height:240px}.people .fig canvas{transform:scale(1.6) translateY(34px)}",
  });
  await shot("try");
  await open(1000, 1320, "#random");
  await win.addStyleTag({ content: ".all{width:1000px}" });
  await shot("random");
  await open(1000, 760, "#people");
  await win.addStyleTag({ content: ".all{width:1000px}" });
  await shot("people");
  for (const [i, name] of ["hair", "face", "cloth", "item"].entries()) {
    await open(1180, 820);
    await win.evaluate((t) => globalThis.sample({ tab: t, lock: ["style", "hair", "outfit"] }), i);
    await shot(`editor-${name}`);
  }
  await open(390, 844);
  await win.evaluate(() => globalThis.sample({ tab: 2, lock: ["outfit"] }));
  await shot("phone");
  const over = await win.evaluate(
    () =>
      [...document.querySelectorAll(".pick, .pick *")].filter(
        (e) => !e.closest(".sws") && e.getBoundingClientRect().right > 391,
      ).length,
  );
  console.log("スマホ幅ではみ出した部品", over);
  // 操作の確かめ：選ぶと固定され、おまかせでも変わらず、1つ戻せる
  await open(1180, 820);
  const now = (i) => win.locator(".ph .now").nth(i).textContent();
  await win.getByRole("button", { name: "アフロ", exact: true }).click();
  const picked = [await now(0), await now(1)];
  const seen = new Set();
  for (let i = 0; i < 30; i++) {
    await win.getByRole("button", { name: "おまかせで作る" }).click();
    seen.add(await now(0));
  }
  console.log("選ぶ→おまかせ30回", picked, [...seen]);
  await win.getByRole("button", { name: "髪型を固定" }).click();
  for (let i = 0; i < 30; i++) {
    await win.getByRole("button", { name: "おまかせで作る" }).click();
    seen.add(await now(0));
  }
  console.log("固定を外すと変わる", seen.size > 1);
  for (let i = 0; i < 61; i++) await win.getByRole("button", { name: "1つ戻す" }).click();
  console.log("最初に戻る", await now(0));
  console.log("エラー", errors);
} finally {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
}

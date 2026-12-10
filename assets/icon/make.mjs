// アイコンの画像（PNG）を、icon-mac.svg と icon-phone.svg から作る：node assets/icon/make.mjs
// 絵を変えるときは、SVG を直してから動かす
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron } from "@playwright/test";

const here = import.meta.dirname;
const root = join(here, "..", "..");
const web = join(root, "apps", "web", "public");
const IMAGES = [
  ["icon-mac.svg", 1024, join(here, "icon-mac.png")],
  ["icon-phone.svg", 512, join(web, "icon-512.png")],
  ["icon-phone.svg", 192, join(web, "icon-192.png")],
  ["icon-phone.svg", 180, join(web, "icon-180.png")],
];

// 透明な背景と sRGB の色を保つため、Electron の中の canvas に描いて取り出す
const dir = mkdtempSync(join(tmpdir(), "aidc-icon-"));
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
  for (const [svg, size, to] of IMAGES) {
    const src = `data:image/svg+xml;base64,${readFileSync(join(here, svg)).toString("base64")}`;
    const png = await win.evaluate(
      async ([src, size]) => {
        const image = new Image();
        image.src = src;
        await image.decode();
        const canvas = new OffscreenCanvas(size, size);
        const ctx = canvas.getContext("2d");
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(image, 0, 0, size, size);
        const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
        return Array.from(bytes);
      },
      [src, size],
    );
    writeFileSync(to, Buffer.from(png));
    console.log(`${to.slice(root.length + 1)}（${size}×${size}）`);
  }
} finally {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
}

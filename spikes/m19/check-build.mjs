// 書き出したもの（<dir>/build/index.html）を、AIDC のブラウザでの確認で開き、描画と矢印キーを確かめる
//   node spikes/m19/check-build.mjs <プロジェクトのフォルダ>
import { checkInBrowser, normalizeInput } from "../../packages/engine/src/browser.ts";

const proj = process.argv[2];
const steps = [
  { wait: 6 },
  {
    eval: `(() => { const c = document.querySelector("canvas"); return c ? "canvas " + c.width + "x" + c.height : "no canvas"; })()`,
  },
  { screenshot: "start.png" },
  { key: "ArrowLeft", action: "down" },
  { wait: 1 },
  { key: "ArrowLeft", action: "up" },
  { screenshot: "moved.png" },
];
const r = await checkInBrowser(
  proj,
  normalizeInput(proj, { file: "build/index.html", steps, width: 800, height: 600 }),
  { limitSeconds: 60 },
);
console.log(
  JSON.stringify(
    {
      steps: r.steps.slice(0, 3),
      console: r.console.filter((l) => !l.includes("AIDC_BALL")).slice(0, 10),
      ball: r.console.filter((l) => l.includes("AIDC_BALL")).length,
      errors: r.errors,
    },
    null,
    1,
  ),
);
process.exit(0);

// M25 段階E：社員が作った○×ゲームで、サーバーを止めて戻したときに、画面がすぐつなぎ直せるかを見る。AIは使わない。
// ゲームには「12秒何も来なければつなぎ直す」処理があるため、それより早く戻るかで、確認の道具の中継が切れたことを伝えたかが分かる。
//   node --experimental-transform-types spikes/m25/ox-stop.mjs spikes/m25/out/ox-<時刻> [比べる browser.ts]
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const work = join(resolve(process.argv[2]), "work");
const { checkInBrowser, normalizeInput } = await import(
  resolve(process.argv[3] ?? join(root, "packages/engine/src/browser.ts"))
);
const { startServer } = createRequire(import.meta.url)(join(work, "server.js"));
let game = await startServer({ port: 0 });
const { port } = game;
const watch = `window.t0 = Date.now(); window.seen = []; let last;
setInterval(() => { if (link !== last) seen.push((last = link) + "@" + ((Date.now() - t0) / 1000).toFixed(1)); }, 50); 1`;
setTimeout(() => void game.close(), 4_000);
setTimeout(async () => {
  game = await startServer({ port });
}, 7_000);
const steps = [
  { who: "A", eval: watch },
  { who: "B", eval: watch },
  { wait: 10 },
  { who: "A", eval: "seen.join(' ')" },
  { who: "B", eval: "seen.join(' ')" },
];
const url = `http://127.0.0.1:${port}/`;
const r = await checkInBrowser(work, normalizeInput(work, { url, people: 2, steps }, [port]), { ports: [port] });
console.log(r.steps.slice(-2).join("\n"));
await game.close();
process.exit(0);

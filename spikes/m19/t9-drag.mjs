// （過去の記録。v0.169 で packages/engine/src/browser.ts を外したため、今は動かない）
// 技術検証 M19 t9：ブラウザでの確認のドラッグとタッチが、Godot の Web 版に本物の入力として届くか。
// 前回のゲーム（くらげころころ）の Web 版の写しを spikes/m19/out/kurage/web に置き、試験の細工の1文を外して使う。
// node --experimental-transform-types spikes/m19/t9-drag.mjs <手順の JSON のファイル>
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { checkInBrowser, normalizeInput, resultText } from "../../packages/engine/src/browser.ts";

const root = resolve("spikes/m19/out/kurage");
const spec = JSON.parse(readFileSync(process.argv[2], "utf8"));
const input = normalizeInput(root, { file: "web/index.html", ...spec });
const r = await checkInBrowser(root, input);
console.log(resultText(r));

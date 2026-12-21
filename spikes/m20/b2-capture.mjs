// M20 段階B：本番の captureApp で、書き出した Mac 版か Godot のプロジェクトを写して確かめる
//   node --experimental-transform-types spikes/m20/b2-capture.mjs <作業フォルダ> <入力の JSON>
import { homedir } from "node:os";
import { join } from "node:path";
import { captureApp, captureResultText, normalizeCaptureInput } from "../../packages/engine/src/app-capture.ts";
import { CREDENTIAL_DIRS } from "../../packages/engine/src/command-fence.ts";

const [root, json] = process.argv.slice(2);
const o = normalizeCaptureInput(root, JSON.parse(json));
const godot = { bin: "/Applications/Godot.app/Contents/MacOS/Godot", version: "4.8" };
const r = await captureApp(root, o, {
  denyRead: CREDENTIAL_DIRS.map((p) => join(homedir(), p)),
  allowRead: [root],
  godot,
});
console.log(captureResultText(root, o, r));

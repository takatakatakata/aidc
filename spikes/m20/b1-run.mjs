// M20 段階B：本番の UnityHost で、本物の Unity を動かして確かめる
//   node --experimental-transform-types spikes/m20/b1-run.mjs <作業フォルダ> <入力の JSON> [main]
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CREDENTIAL_DIRS } from "../../packages/engine/src/command-fence.ts";
import { planUnity, readUnity } from "../../packages/engine/src/unity.ts";
import {
  LicensingClient,
  normalizeUnityInput,
  UnityHost,
  unityResultText,
} from "../../packages/engine/src/unity-run.ts";

const [dir, json, main] = process.argv.slice(2);
const root = realpathSync(dir);
const { use, view } = planUnity(readUnity());
if (!use) throw new Error(view.missing.join("\n"));
// HUB=off：Unity Hub を閉じたときと同じに、Hub の部品を使わせず、AIDC が動かした部品だけにつなぐ
const host = new UnityHost({ licensing: new LicensingClient(process.env.HUB !== "off") });
const o = normalizeUnityInput(root, JSON.parse(json));
const denyWrite = (process.env.DENY ?? "")
  .split(":")
  .filter(Boolean)
  .map((p) => join(root, p));
const r = await host.run(
  use,
  { root, main, denyWrite, denyRead: CREDENTIAL_DIRS.map((p) => join(homedir(), p)), allowRead: [root] },
  o,
);
if (process.env.RAW) console.log(r.lines.filter((l) => /licens/i.test(l)).join("\n"));
console.log(unityResultText(o, r));
host.stop();

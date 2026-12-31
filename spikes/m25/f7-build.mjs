// M25 F7：Unity の見本のチャットを、画面なしの Unity で書き出す（M20 のサンドボックスの中）。
//   node --no-warnings --experimental-transform-types spikes/m25/f7-build.mjs Mac|Simulator|Device
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { unity } from "../m20/fence.mjs";

const wd = join(import.meta.dirname, "out", "f7", "unity");
for (const d of ["Assets/Editor", "Packages", ".aidc-cache"]) mkdirSync(join(wd, d), { recursive: true });
cpSync(join(import.meta.dirname, "f7-unity"), join(wd, "Assets"), { recursive: true });
const manifest = join(wd, "Packages", "manifest.json");
if (!existsSync(manifest))
  writeFileSync(
    manifest,
    JSON.stringify({
      dependencies: Object.fromEntries(
        ["imgui", "jsonserialize", "ui"].map((m) => [`com.unity.modules.${m}`, "1.0.0"]),
      ),
    }),
  );
// 版の印がないと、古いプロジェクトからの移行とみなされ、外から部品を取ろうとして止まる
mkdirSync(join(wd, "ProjectSettings"), { recursive: true });
const version = join(wd, "ProjectSettings", "ProjectVersion.txt");
if (!existsSync(version)) writeFileSync(version, "m_EditorVersion: 6000.7.1f1\n");
const method = process.argv[2] ?? "Mac";
const target = method === "Mac" ? "StandaloneOSX" : "iOS";
console.log(JSON.stringify(await unity(wd, { method: `MakeChat.${method}`, target, limit: 560 }), null, 1));

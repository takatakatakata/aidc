// M27 段階B の技術検証：Unity と実機のコマンドを、サンドボックスの外で動かすコマンド（excludedCommands）として社員が使えるか。
// 実機は、端末の中のアプリの一覧を読むだけにする（入れる・消すは CEO の確認のときに行う）。
//   node --experimental-transform-types spikes/m27/t2-tools.mjs <unity|unityInside|device>
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildArgs } from "../../packages/agent/src/index.ts";

const U = `/Applications/Unity/Hub/Editor/${readdirSync("/Applications/Unity/Hub/Editor").find((x) => /^\d/.test(x))}/Unity.app/Contents/MacOS/Unity`;
const build = (dir) =>
  `${U} -batchmode -quit -projectPath ${dir}/game -executeMethod Build.Mac -logFile ${dir}/build.log`;
const CASES = {
  unity: { ex: [`${U} *`], cmd: build },
  unityInside: { ex: [], cmd: build },
  device: { ex: ["xcrun devicectl *"], cmd: () => `xcrun devicectl device info apps --device "${process.env.DEVICE}"` },
};
const name = process.argv[2];
const c = CASES[name];
const cwd = join(import.meta.dirname, "out", `t2-${name}`);
rmSync(cwd, { recursive: true, force: true });
for (const d of ["Assets/Editor", "Packages", "ProjectSettings"]) mkdirSync(join(cwd, "game", d), { recursive: true });
writeFileSync(join(cwd, "game/Packages/manifest.json"), '{"dependencies":{}}');
writeFileSync(
  join(cwd, "game/Assets/Editor/Build.cs"),
  `using UnityEditor; using UnityEditor.SceneManagement;
public static class Build { public static void Mac() {
  var s = EditorSceneManager.NewScene(NewSceneSetup.DefaultGameObjects); EditorSceneManager.SaveScene(s, "Assets/Main.unity");
  var r = BuildPipeline.BuildPlayer(new[] { "Assets/Main.unity" }, "Build/Game.app", BuildTarget.StandaloneOSX, BuildOptions.None);
  EditorApplication.Exit(r.summary.result == UnityEditor.Build.Reporting.BuildResult.Succeeded ? 0 : 1); } }`,
);
const args = buildArgs({
  prompt: "",
  cwd,
  model: "sonnet",
  tools: ["Read", "Bash"],
  sandbox: true,
  permissionMode: "acceptEdits",
  allowWrite: [process.env.HOME],
});
const at = args.indexOf("--settings") + 1;
const settings = JSON.parse(args[at]);
settings.sandbox.excludedCommands = c.ex;
args[at] = JSON.stringify(settings);
const t = Date.now();
const child = spawn("claude", args, { cwd, stdio: ["pipe", "pipe", "inherit"] });
child.stdin.end(
  `次のコマンドを Bash で、timeout を 540000 にして、そのまま1回だけ実行し、終了コードと結果を2行で報告してください。ほかのことはしません。端末の番号は報告に書かないでください。\n${c.cmd(cwd)}`,
);
let out = "";
child.stdout.on("data", (d) => (out += d));
await new Promise((r) => child.on("close", r));
writeFileSync(join(cwd, "out.jsonl"), out);
const last = out
  .trim()
  .split("\n")
  .map((l) => JSON.parse(l))
  .findLast((m) => m.type === "result");
let made = [];
try {
  made = readdirSync(join(cwd, "game/Build"));
} catch {}
console.log(name, `${Math.round((Date.now() - t) / 1000)}秒`, { made }, last?.result?.slice(0, 600));

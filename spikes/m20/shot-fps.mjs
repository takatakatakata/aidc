// M20：写した直後に fps が落ちる件の試作（v0.1.40 の AidcShot.cs。結果は docs/proposals/unity.md 15）。
// 小さな Unity のプロジェクト（2つの場面、6秒で B に移る）を out/shotfps/game に作り、書き出した Mac 版を窓なしで動かして、
// 1秒ごとの fps と遅いコマを、写した時刻と並べる。
//   node --experimental-transform-types spikes/m20/shot-fps.mjs prepare        作って書き出す（初回）
//   node --experimental-transform-types spikes/m20/shot-fps.mjs remake         試作の C# を入れ直し、場面を作り直して書き出す
//   node --experimental-transform-types spikes/m20/shot-fps.mjs build          いまの SHOT_CS を入れて書き出し直す
//   node --experimental-transform-types spikes/m20/shot-fps.mjs run <名前> <at> [回数] [-probe <mode>] [ほかの引数…]
//     at：写す時刻（"3,4,5,6,7,8,9,12"）。"none" は写さない（12.5秒に1枚だけ。数え終わる 12秒より後）
//     -probe：AidcShot ではなく、試作の ProbeShot（v0.1.40 の写しに時間の記録と部分の外しを足したもの）で写す。
//       mode は外す部分をカンマで並べる（noeof・norender・noread・noencode・nowrite。外さないなら x）
//   node --experimental-transform-types spikes/m20/shot-fps.mjs capture <at>   本番の captureApp（囲いの中）で1回写す
//   node --experimental-transform-types spikes/m20/shot-fps.mjs clean          大きな出力（Library・Build など）を消す
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { captureApp, normalizeCaptureInput } from "../../packages/engine/src/app-capture.ts";
import { CREDENTIAL_DIRS } from "../../packages/engine/src/command-fence.ts";
import { planUnity, readUnity } from "../../packages/engine/src/unity.ts";
import { runSealed, sealPlaces, sealProfile } from "../../packages/engine/src/unity-fence.ts";
import { UnityHost } from "../../packages/engine/src/unity-run.ts";

const here = import.meta.dirname;
const root = join(here, "out", "shotfps");
const game = join(root, "game");
const macDir = join(game, "Build/mac");
const app = existsSync(macDir) ? join(macDir, readdirSync(macDir).find((f) => f.endsWith(".app")) ?? "") : "";
const bin = () => join(app, "Contents/MacOS", readdirSync(join(app, "Contents/MacOS"))[0]);
const [cmd, ...rest] = process.argv.slice(2);

async function unity(o) {
  const { use } = planUnity(readUnity());
  if (!use) throw new Error("Unity を使えません");
  const host = new UnityHost();
  try {
    const r = await host.run(
      use,
      { root, denyWrite: [], denyRead: [], allowRead: [root] },
      { project: "game", target: "mac", graphics: false, ...o },
    );
    console.log(o.action, o.method ?? "", r.code, r.timedOut ? "時間切れ" : `${r.seconds}秒`, r.output ?? "");
    for (const l of r.notable.slice(0, 30)) console.log("  ", l);
    if (r.code !== 0) process.exit(1);
  } finally {
    host.stop();
  }
}

// captureApp と同じに、囲いの中で、起動ごとに使い捨てのホームフォルダを使って動かす。
// 囲いの中では Metal のシェーダーの控え（DARWIN_USER_CACHE_DIR）を書けないため、起動のたびにシェーダーを作り直す
async function play(args) {
  const home = join(root, "home");
  rmSync(home, { recursive: true, force: true });
  for (const d of ["Library/Application Support", "Library/Logs"]) mkdirSync(join(home, d), { recursive: true });
  const r = await runSealed({
    profile: sealProfile({
      kind: "player",
      ...sealPlaces(),
      write: [root],
      denyRead: CREDENTIAL_DIRS.map((p) => join(homedir(), p)),
      allowRead: [root],
    }),
    cmd: bin(),
    args: ["-batchmode", "-logFile", "-", ...args],
    cwd: root,
    env: { HOME: home, CFFIXED_USER_HOME: home },
    timeoutMs: 60_000,
    exitLine: /^AIDC_EXIT (\d+)/,
  });
  return r.lines;
}

if (cmd === "prepare") {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  await unity({ action: "create" });
  cpSync(join(here, "unity/shotfps"), join(game, "Assets/Spike"), { recursive: true });
  await unity({ action: "run", method: "SpikeMake.Make" });
  await unity({ action: "build" });
} else if (cmd === "remake") {
  for (const f of ["Assets/Scenes/A.unity", "Assets/Scenes/B.unity"]) rmSync(join(game, f), { force: true });
  rmSync(join(game, "Assets/Spike"), { recursive: true, force: true });
  cpSync(join(here, "unity/shotfps"), join(game, "Assets/Spike"), { recursive: true });
  await unity({ action: "run", method: "SpikeMake.Make" });
  await unity({ action: "build" });
} else if (cmd === "build") {
  cpSync(join(here, "unity/shotfps"), join(game, "Assets/Spike"), { recursive: true });
  await unity({ action: "build" });
} else if (cmd === "run") {
  const [name, at, times = "1", ...more] = rest;
  const probe = more[0] === "-probe";
  const mode = probe ? more[1] : "";
  const extra = probe ? more.slice(2) : more;
  const shots = join(root, "shots", name);
  const all = [];
  for (let i = 0; i < Number(times); i++) {
    rmSync(shots, { recursive: true, force: true });
    mkdirSync(shots, { recursive: true });
    const lines = await play([
      probe ? "-probeShot" : "-aidcShot",
      shots,
      "-aidcAt",
      at === "none" ? "12.5" : at,
      "-aidcSize",
      "1280x720",
      ...(mode ? ["-probeMode", mode] : []),
      ...extra,
    ]);
    const pick = lines.filter((l) => /^AIDC /.test(l) || /Exception/.test(l));
    for (const l of pick) console.log(`  ${l}`);
    const m = /avg=([\d.]+) min1s=([\d.]+)/.exec(lines.find((l) => l.startsWith("AIDC SPIKE FPS")) ?? "");
    if (m) all.push([Number(m[1]), Number(m[2])]);
    console.log(`== ${name} #${i + 1} at=${at} ${mode} avg=${m?.[1]} min1s=${m?.[2]}`);
  }
  if (all.length > 1)
    console.log(
      `== ${name} 平均：avg=${(all.reduce((s, x) => s + x[0], 0) / all.length).toFixed(1)} min1s の最低=${Math.min(...all.map((x) => x[1]))}`,
    );
} else if (cmd === "capture") {
  const o = normalizeCaptureInput(root, { app: "game/Build/mac/game.app", at: rest[0].split(",").map(Number) });
  const r = await captureApp(root, o, {
    denyRead: CREDENTIAL_DIRS.map((p) => join(homedir(), p)),
    allowRead: [root],
  });
  console.log(JSON.stringify({ ok: r.ok, shots: r.shots.length, seconds: r.seconds }));
  for (const l of r.notable) console.log(`  ${l}`);
} else if (cmd === "clean") {
  for (const d of ["Library", "Temp", "Logs", "Build", "obj", "UserSettings"])
    rmSync(join(game, d), { recursive: true, force: true });
  rmSync(join(root, "shots"), { recursive: true, force: true });
  rmSync(join(root, ".aidc-cache"), { recursive: true, force: true });
} else {
  console.log("prepare | build | run <名前> <at> [回数] [-probe <mode>] | capture <at> | clean");
}

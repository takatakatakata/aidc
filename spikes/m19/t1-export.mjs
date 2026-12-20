// 技術検証 M19 t1：Godot 4.8 で小さな 3D の見本を Web 用（1スレッド）に書き出し、AIDC のブラウザでの確認で描画できるかを見る。
// AI は使わない。Godot は spikes/m19/out/godot に置いたものを、画面を出さずに（--headless）動かす。
//   node spikes/m19/t1-export.mjs
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { checkInBrowser, normalizeInput } from "../../packages/engine/src/browser.ts";
import { writeSample } from "./sample.mjs";

const out = join(import.meta.dirname, "out");
const dl = join(out, "dl");
const godotDir = join(out, "godot");
export const GODOT = join(godotDir, "Godot.app", "Contents", "MacOS", "Godot");
const tplDir = join(out, "templates");
export const WEB_TPL = join(tplDir, "web_nothreads_release.zip");

export function prepare() {
  if (!existsSync(GODOT)) {
    mkdirSync(godotDir, { recursive: true });
    execFileSync("unzip", ["-q", "-o", join(dl, "Godot_v4.8-stable_macos.arm64.zip"), "-d", godotDir]);
  }
  if (!existsSync(WEB_TPL)) {
    mkdirSync(tplDir, { recursive: true });
    execFileSync("unzip", [
      "-q",
      "-o",
      "-j",
      join(dl, "Godot_v4.8-stable_export_templates.tpz"),
      "templates/web_nothreads_release.zip",
      "-d",
      tplDir,
    ]);
  }
}

const userDirs = () =>
  ["Library/Application Support/Godot", "Library/Caches/Godot"]
    .map((p) => join(homedir(), p))
    .filter((p) => existsSync(p));

if (import.meta.main) {
  prepare();
  const before = userDirs();
  const proj = join(out, "t1-project");
  rmSync(proj, { recursive: true, force: true });
  writeSample(proj, WEB_TPL);
  const t0 = Date.now();
  // 1回目はプロジェクトの読み込み（.godot の作成）、2回目で書き出し
  const imp = spawnSync(GODOT, ["--headless", "--path", proj, "--import"], { encoding: "utf8", timeout: 180000 });
  const exp = spawnSync(GODOT, ["--headless", "--path", proj, "--export-release", "Web", "build/index.html"], {
    encoding: "utf8",
    timeout: 300000,
  });
  const secs = Math.round((Date.now() - t0) / 100) / 10;
  console.log(`import exit=${imp.status} export exit=${exp.status} ${secs}s`);
  console.log(
    (exp.stdout + exp.stderr)
      .split("\n")
      .filter((l) => /ERROR|WARNING|error/i.test(l))
      .slice(0, 15)
      .join("\n"),
  );
  const build = join(proj, "build");
  console.log(
    "build:",
    existsSync(build)
      ? readdirSync(build)
          .map((f) => `${f} ${Math.round(statSync(join(build, f)).size / 1024)}KB`)
          .join(", ")
      : "なし",
  );
  console.log(
    "ホームに作られた Godot の場所:",
    userDirs().filter((p) => !before.includes(p)),
  );
  if (!existsSync(join(build, "index.html"))) process.exit(1);
  const shots = join(out, "t1-shots");
  rmSync(shots, { recursive: true, force: true });
  mkdirSync(shots, { recursive: true });
  const ev = (e) => ({ eval: e });
  const pixel = `(() => { const c = document.querySelector("canvas"); if (!c) return "no canvas"; const g = c.getContext("webgl2") || c.getContext("webgl"); return "canvas " + c.width + "x" + c.height + " ctx=" + (g ? "webgl" : "none"); })()`;
  const steps = [
    { wait: 6 },
    ev(pixel),
    { screenshot: "start.png" },
    { key: "ArrowLeft", action: "down" },
    { wait: 1.5 },
    { key: "ArrowLeft", action: "up" },
    { key: "ArrowUp", action: "down" },
    { wait: 1 },
    { key: "ArrowUp", action: "up" },
    { wait: 0.5 },
    { screenshot: "moved.png" },
  ];
  const input = normalizeInput(proj, { file: "build/index.html", steps, width: 800, height: 600 });
  const r = await checkInBrowser(proj, input, { limitSeconds: 90 });
  console.log(
    JSON.stringify(
      {
        steps: r.steps,
        console: r.console.slice(-12),
        errors: r.errors,
        blocked: r.blocked,
        shots: r.shots,
        timedOut: r.timedOut,
      },
      null,
      1,
    ),
  );
  process.exit(0);
}

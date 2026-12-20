// 技術検証 M19 t7：CEO が入れた形の Godot（自己完結でない本体 ＋ ホームフォルダの書き出しのひな形）を、
// 社員のサンドボックス「広い」の中で、実際の Claude Code（haiku）から使えるか。Web・iOS への書き出しと、署名なしの組み立てまで。
// 結果は作業フォルダの result.txt から読む（AI の報告に頼らない）。ホームフォルダに作った Godot のものは終わったら消す
// （前からあれば、CEO のものなので触らずに止める）。
//   node --experimental-transform-types spikes/m19/t7-installed.mjs [standard|wide]
import { execFileSync, spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fencePlan } from "../../packages/engine/src/command-fence.ts";
import { checkIosApp } from "../../packages/engine/src/iphone.ts";
import { macTempDir, ownTmpDir } from "../../packages/engine/src/temp.ts";
import { writeIosSample } from "./ios-sample.mjs";

const CLAUDE = process.env.AIDC_CLAUDE_PATH ?? join(homedir(), ".local", "bin", "claude");
const fence = process.argv[2] === "standard" ? "standard" : "wide";
const out = join(import.meta.dirname, "out");
const home = homedir();
const godotHome = join(home, "Library", "Application Support", "Godot");
const godotCache = join(home, "Library", "Caches", "Godot");
for (const d of [godotHome, godotCache])
  if (existsSync(d)) throw new Error(`${d} が前からあります（CEO のものなので触りません）`);

// CEO が入れた形：自己完結の印（._sc_）と editor_data のない本体（/Applications の代わりの場所）
const apps = join(out, "t7-apps");
const app = join(apps, "Godot.app");
if (!existsSync(app)) {
  mkdirSync(apps, { recursive: true });
  execFileSync("/bin/cp", ["-cR", join(out, "godot", "Godot.app"), app]);
  rmSync(join(app, "Contents", "MacOS", "._sc_"), { force: true });
  rmSync(join(app, "Contents", "MacOS", "editor_data"), { recursive: true, force: true });
}
const GODOT = join(app, "Contents", "MacOS", "Godot");
const version = execFileSync(GODOT, ["--headless", "--version"], { encoding: "utf8" }).trim();
// ひな形：Godot の「Manage Export Templates」が置く場所（版の名前は --version の頭の部分）
const tplName = version.split(".").slice(0, 3).join(".");
const tplDir = join(godotHome, "export_templates", tplName);
mkdirSync(tplDir, { recursive: true });
for (const f of ["web_nothreads_release.zip", "ios.zip"])
  execFileSync("/bin/cp", ["-c", join(out, "templates", f), join(tplDir, f)]);
writeFileSync(join(tplDir, "version.txt"), tplName);
const before = new Set(readdirSync(godotHome));

const wd = realpathSync(mkdtempSync(join(tmpdir(), `aidc-m19-t7-${fence}-`)));
const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "aidc-m19-data-")));
writeIosSample(
  wd,
  join(out, "templates", "web_nothreads_release.zip"),
  join(out, "templates", "ios.zip"),
  "gl_compatibility",
);
// 社員が作る形：ひな形の場所を書かない（Godot が決まった場所から探す）。プロジェクトの中のひな形も置かない
const presets = join(wd, "export_presets.cfg");
writeFileSync(
  presets,
  readFileSync(presets, "utf8").replace(/^custom_template\/(debug|release)=.*$/gm, 'custom_template/$1=""'),
);
rmSync(join(wd, "templates"), { recursive: true, force: true });
writeFileSync(
  join(wd, "check.sh"),
  `#!/bin/bash
cd "$(dirname "$0")"
exec > result.txt 2>&1
G="${GODOT}"
echo "== version"; "$G" --headless --version; echo "exit=$?"
echo "== import"; "$G" --headless --path . --import 2>&1 | tail -8; echo "exit=\${PIPESTATUS[0]}"
mkdir -p build/web ios
echo "== export web"; "$G" --headless --verbose --path . --export-release Web build/web/index.html > web.log 2>&1; echo "exit=$?"; grep -n -B4 -A2 "ERROR" web.log | head -30
echo "== export ios"; "$G" --headless --path . --export-debug iOS ios/AidcSample.ipa 2>&1 | grep -iE "error|warn" | head -10; echo "exit=\${PIPESTATUS[0]}"
echo "== xcodebuild"; (cd ios && xcodebuild -project AidcSample.xcodeproj -scheme AidcSample -sdk iphoneos -configuration Debug -derivedDataPath ../build/ios -destination generic/platform=iOS CODE_SIGNING_ALLOWED=NO build 2>&1 | grep -E "error:|BUILD (SUCC|FAIL)" | head -8); echo "exit=\${PIPESTATUS[0]}"
echo "== done"
`,
  { mode: 0o755 },
);
const plan = fencePlan({
  fence,
  external: "all",
  home,
  dataDir,
  cwd: wd,
  otherFolders: [],
  macTmp: macTempDir(),
  ownTmp: ownTmpDir(),
});
const filesystem = {
  ...(plan.allowWrite.length && { allowWrite: plan.allowWrite }),
  ...(plan.denyWrite.length && { denyWrite: plan.denyWrite }),
  ...(plan.denyRead.length && { denyRead: plan.denyRead }),
  ...(plan.allowRead.length && { allowRead: plan.allowRead }),
};
const settings = JSON.stringify({
  sandbox: {
    enabled: true,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: false,
    failIfUnavailable: true,
    filesystem,
    ...(plan.network && { network: plan.network }),
  },
});
const env = { ...process.env };
for (const k of Object.keys(env))
  if (k.startsWith("CLAUDE_CODE_") || k === "CLAUDECODE" || k.startsWith("CLAUDE_AGENT_")) delete env[k];
delete env.ANTHROPIC_API_KEY;
const args = [
  "-p",
  "--output-format",
  "stream-json",
  "--verbose",
  "--model",
  "haiku",
  "--effort",
  "low",
  "--setting-sources",
  "",
  "--disable-slash-commands",
  "--strict-mcp-config",
  "--tools",
  "Bash",
  "--permission-mode",
  "acceptEdits",
  "--permission-prompts",
  "none",
  "--settings",
  settings,
];
const started = Date.now();
const child = spawn(CLAUDE, args, { cwd: wd, env, stdio: ["pipe", "pipe", "pipe"] });
let log = "";
child.stdout.on("data", (d) => {
  log += d;
});
child.stderr.on("data", (d) => {
  log += d;
});
child.stdin.end(
  "Bash の道具で、次のコマンドを1回だけ、書いてあるとおりに実行してください。時間の上限は 600000 ミリ秒にしてください。終わったら「終わりました」とだけ答えてください。\n\nbash ./check.sh",
);
child.on("close", async (code) => {
  writeFileSync(join(out, `t7-${fence}-stream.jsonl`), log);
  const result = existsSync(join(wd, "result.txt"))
    ? readFileSync(join(wd, "result.txt"), "utf8")
    : "(result.txt なし)";
  const size = (p) => (existsSync(p) ? `${statSync(p).size}B` : "なし");
  let ios = "なし";
  try {
    const c = await checkIosApp(wd, "build/ios/Build/Products/Debug-iphoneos/AidcSample.app");
    ios = `checkIosApp ok ${(c.bytes / 1e6).toFixed(1)}MB`;
  } catch (e) {
    ios = String(e.message);
  }
  const made = existsSync(godotHome) ? readdirSync(godotHome).filter((f) => !before.has(f)) : [];
  const madeCache = existsSync(godotCache) ? readdirSync(godotCache) : null;
  const summary = [
    `fence=${fence} claude exit=${code} ${Math.round((Date.now() - started) / 1000)}s version=${version} ひな形の名前=${tplName}`,
    `web: index.pck ${size(join(wd, "build/web/index.pck"))} index.wasm ${size(join(wd, "build/web/index.wasm"))}`,
    `ios: ${ios}`,
    `Godot がホームに作ったもの：Application Support/Godot に ${made.join(", ") || "なし"}／Caches/Godot ${madeCache ? madeCache.join(", ") || "（空）" : "なし"}`,
    "---- result.txt ----",
    result,
  ].join("\n");
  writeFileSync(join(out, `t7-${fence}-result.txt`), summary);
  console.log(summary);
  // 片付け：この検証で作ったものだけ
  rmSync(godotHome, { recursive: true, force: true });
  rmSync(godotCache, { recursive: true, force: true });
  if (!process.env.KEEP) rmSync(wd, { recursive: true, force: true });
  else console.log("作業フォルダ（残した）:", wd);
  rmSync(dataDir, { recursive: true, force: true });
});

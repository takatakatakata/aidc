// 技術検証 M19 t4：社員のサンドボックス（「作業フォルダだけ」「広い」）の中で、Godot で iOS 用に書き出し、xcodebuild で実機向け（署名なし）に組み立てられるか。
// AIDC と同じ決め方（engine の fencePlan）で sandbox の設定を作り、実際の Claude Code（haiku）に check.sh を1回だけ実行させる。
// 結果は作業フォルダの result.txt から読む（AI の報告に頼らない）。
//   node --experimental-transform-types spikes/m19/t4-xcodebuild.mjs [standard|wide]
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fencePlan } from "../../packages/engine/src/command-fence.ts";
import { macTempDir, ownTmpDir } from "../../packages/engine/src/temp.ts";
import { writeIosSample } from "./ios-sample.mjs";
import { prepare, WEB_TPL } from "./t1-export.mjs";

const GODOT = join(import.meta.dirname, "out", "godot", "Godot.app", "Contents", "MacOS", "Godot");

const CLAUDE = process.env.AIDC_CLAUDE_PATH ?? join(homedir(), ".local", "bin", "claude");
const fence = process.argv[2] === "wide" ? "wide" : "standard";
// tmpdir を付けると、一時フォルダ（TMPDIR）を作業フォルダの .aidc-cache/tmp に向ける
const ownTmp = process.argv[3] === "tmpdir";
// darwin-tmp：Mac の決まった一時フォルダを書ける場所に足す。godot-file：Godot が書くファイル1つだけを足す
const extra = process.argv[3] === "darwin-tmp" || process.argv[3] === "godot-file" ? process.argv[3] : "";
const darwinTmp = realpathSync(execFileSync("getconf", ["DARWIN_USER_TEMP_DIR"], { encoding: "utf8" }).trim());
const outDir = join(import.meta.dirname, "out");
prepare();
const wd = realpathSync(mkdtempSync(join(tmpdir(), `aidc-m19-ios-${fence}-`)));
const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "aidc-m19-data-")));
writeIosSample(wd, WEB_TPL, join(outDir, "templates", "ios.zip"));
const own = ownTmpDir();
const godotHome = join(homedir(), "Library/Application Support/Godot");
const hadHome = existsSync(godotHome);
writeFileSync(
  join(wd, "check.sh"),
  `#!/bin/bash
cd "$(dirname "$0")"
exec > result.txt 2>&1
G="${GODOT}"
${ownTmp ? 'mkdir -p "$PWD/.aidc-cache/tmp"; export TMPDIR="$PWD/.aidc-cache/tmp"\n' : ""}echo "TMPDIR=$TMPDIR"
echo "== version"; "$G" --headless --version; echo "exit=$?"
echo "== import"; "$G" --headless --path . --import > import.log 2>&1; echo "exit=$?"
mkdir -p ios
echo "== export ios"; "$G" --headless --path . --export-debug iOS ios/AidcSample.ipa 2>&1 | grep -E "ERROR|error" | head -10; echo "exit=\${PIPESTATUS[0]}"; ls ios
echo "== xcodebuild"; (cd ios && xcodebuild -project AidcSample.xcodeproj -scheme AidcSample -sdk iphoneos -configuration Debug -derivedDataPath ../dd -destination "generic/platform=iOS" CODE_SIGNING_ALLOWED=NO build > ../xcodebuild.log 2>&1; echo "exit=$?"); grep -E "BUILD (SUCC|FAIL)|error:|Operation not permitted|denied" xcodebuild.log | sort | uniq -c | head -15
ls dd/Build/Products/Debug-iphoneos/ 2>&1 | head -3
echo "== write mac tmp"; touch "${macTempDir()}/aidc-m19-probe" && echo wrote; rm -f "${macTempDir()}/aidc-m19-probe"
echo "== write aidc-own"; touch "${own}/aidc-m19-probe" && echo wrote
echo "== done"
`,
  { mode: 0o755 },
);
// AIDC と同じく、Mac の一時フォルダ（「広い」で書ける）と AIDC 自身の一時ファイルのフォルダ（書けない）を渡す（v0.113）
const plan = fencePlan({
  fence,
  external: "all",
  home: homedir(),
  dataDir,
  cwd: wd,
  otherFolders: [],
  macTmp: macTempDir(),
  ownTmp: own,
});
if (extra === "darwin-tmp") plan.allowWrite.push(darwinTmp);
if (extra === "godot-file") plan.allowWrite.push(join(darwinTmp, "tmpproject.binary"));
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
child.on("close", (code) => {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, `t4-${fence}-stream.jsonl`), log);
  const result = existsSync(join(wd, "result.txt"))
    ? readFileSync(join(wd, "result.txt"), "utf8")
    : "(result.txt なし)";
  const build = join(wd, "build");
  const summary = [
    `fence=${fence} tmpdir=${ownTmp} extra=${extra || "なし"} claude exit=${code} ${Math.round((Date.now() - started) / 1000)}s`,
    `build: ${existsSync(build) ? readdirSync(build).join(", ") : "なし"}`,
    `~/Library/Application Support/Godot: ${hadHome ? "前からある" : existsSync(godotHome) ? "作られた" : "作られていない"}`,
    `作業フォルダ: ${wd}`,
    "---- result.txt ----",
    result,
  ].join("\n");
  writeFileSync(join(outDir, `t4-${fence}-result.txt`), summary);
  console.log(summary);
});

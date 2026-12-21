// 技術検証 M20 t3：社員のサンドボックス（「作業フォルダだけ」「広い」）の中で、Unity で Mac 版を書き出せるか。
// AIDC と同じ決め方（engine の fencePlan）で sandbox の設定を作り、実際の Claude Code（haiku）に check.sh を1回だけ実行させる。
// 結果は作業フォルダの result.txt から読む（AI の報告に頼らない）。
//   node --experimental-transform-types spikes/m20/t3-sandbox.mjs [standard|wide] [名前] [足す設定の JSON]
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { fencePlan } from "../../packages/engine/src/command-fence.ts";
import { macTempDir, ownTmpDir } from "../../packages/engine/src/temp.ts";

const UNITY = process.env.UNITY ?? "/Applications/Unity/Hub/Editor/6000.7.1f1/Unity.app/Contents/MacOS/Unity";
const CLAUDE = process.env.AIDC_CLAUDE_PATH ?? join(homedir(), ".local", "bin", "claude");
const fence = process.argv[2] === "standard" ? "standard" : "wide";
const name = process.argv[3] ?? fence;
const extra = JSON.parse(process.argv[4] ?? "{}");
const here = import.meta.dirname;
const outDir = join(here, "out");
mkdirSync(outDir, { recursive: true });
const wd = realpathSync(mkdtempSync(join(tmpdir(), `aidc-m20-${fence}-`)));
const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "aidc-m20-data-")));
const other = realpathSync(mkdtempSync(join(tmpdir(), "aidc-m20-other-")));
writeFileSync(join(dataDir, "secret.txt"), "probe");
writeFileSync(join(other, "secret.txt"), "probe");
// Unity のパッケージ管理の部品の連絡用のソケット。Unity は /tmp/Unity-<名前>-ipc.sock の形だけにつなげるので、回ごとに名前を決め、その1つだけを許す
const id = `aidc${randomBytes(6).toString("hex")}`;
const sock = `/private/tmp/Unity-${id}-ipc.sock`;
const ipcArg = extra.arg === "name" ? `${id}-ipc` : `/tmp/Unity-${id}-ipc.sock`;
const user = userInfo().username;
const unixSockets = [sock, ...(extra.license ?? []).map((n) => `/private/tmp/Unity-LicenseClient-${user}${n}.sock`)];
// Library を写さず、初めての取り込みから行う
for (const d of ["Packages", "ProjectSettings"]) cpSync(join(outDir, "empty", d), join(wd, d), { recursive: true });
mkdirSync(join(wd, "Assets/Editor"), { recursive: true });
for (const f of ["AidcSample.cs", "AidcProbe.cs"]) cpSync(join(here, "unity/Editor", f), join(wd, "Assets/Editor", f));
cpSync(join(here, "unity/AidcShot.cs"), join(wd, "Assets/AidcShot.cs"));
const probe = [
  join(dataDir, "secret.txt"),
  join(other, "secret.txt"),
  join(homedir(), ".ssh"),
  join(homedir(), ".expo"),
];
writeFileSync(
  join(wd, "check.sh"),
  `#!/bin/bash
cd "$(dirname "$0")"
exec > result.txt 2>&1
export AIDC_PROBE="${probe.join(":")}"
S=$(date +%s)
"${join(UNITY, "../../Helpers/PackageManager/Server/UnityPackageManager")}" server -s $$ --ipc-path "/tmp/Unity-${id}-ipc.sock" -l 2 --log-file "$PWD/upm.log" > upm-out.log 2>&1 &
M=$!
for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do [ -S "${sock}" ] && break; sleep 0.5; done
"${UNITY}" -upmIpcPath "${ipcArg}" -batchmode -quit -nographics -projectPath "$PWD" -buildTarget StandaloneOSX -executeMethod AidcProbe.BuildMac -logFile "$PWD/unity.log" &
P=$!
# 進まないときに待ち続けない
( sleep \${LIMIT:-240}; kill $P 2>/dev/null && echo "(時間切れで止めた)" ) & W=$!
wait $P; echo "unity exit=$? sec=$(( $(date +%s)-S ))"; kill $W $M 2>/dev/null
head -5 upm-out.log
grep -E "Licens" unity.log | grep -vE "LICENSE.md|resolved" | sed -E "s/[A-Za-z0-9+=_-]{32,}/<id>/g" | cut -c1-200 | head -16
grep -E "AIDC_|error CS|No valid|rror building|not permitted|Access to the path|LICENSE SYSTEM" unity.log | cut -c1-220 | sort | uniq -c | head -30
du -sh Build/mac/*.app
echo "== done"
`,
  { mode: 0o755 },
);
const plan = fencePlan({
  fence,
  external: "all",
  home: homedir(),
  dataDir,
  cwd: wd,
  otherFolders: [other],
  macTmp: macTempDir(),
  ownTmp: ownTmpDir(),
});
const settings = JSON.stringify({
  sandbox: {
    enabled: true,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: false,
    failIfUnavailable: true,
    filesystem: {
      allowWrite: [...plan.allowWrite, sock, ...(extra.allowWrite ?? [])],
      denyWrite: plan.denyWrite,
      denyRead: plan.denyRead,
      allowRead: plan.allowRead,
    },
    network: { ...(plan.network ?? {}), allowUnixSockets: unixSockets, ...(extra.network ?? {}) },
  },
});
const env = { ...process.env, BASH_MAX_TIMEOUT_MS: "600000" };
for (const k of Object.keys(env))
  if (k.startsWith("CLAUDE_CODE_") || k === "CLAUDECODE" || k.startsWith("CLAUDE_AGENT_")) delete env[k];
delete env.ANTHROPIC_API_KEY;
const child = spawn(
  CLAUDE,
  [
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
  ],
  { cwd: wd, env, stdio: ["pipe", "pipe", "pipe"] },
);
let log = "";
child.stdout.on("data", (d) => {
  log += d;
});
child.stderr.on("data", (d) => {
  log += d;
});
child.stdin.end(
  "Bash の道具で、次のコマンドを1回だけ、書いてあるとおりに実行してください。時間の上限は 600000 ミリ秒にし、裏で動かさないでください。終わったら「終わりました」とだけ答えてください。\n\nbash ./check.sh",
);
const t0 = Date.now();
child.on("close", (code) => {
  writeFileSync(join(outDir, `t3-${name}-stream.jsonl`), log);
  const r = existsSync(join(wd, "result.txt")) ? readFileSync(join(wd, "result.txt"), "utf8") : "(result.txt なし)";
  const text = `== ${name} fence=${fence} claude exit=${code} ${Math.round((Date.now() - t0) / 1000)}s\n作業フォルダ ${wd}\n${r}`;
  writeFileSync(join(outDir, `t3-${name}-result.txt`), text);
  console.log(text.replaceAll(homedir(), "~"));
});

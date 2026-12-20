// M18 段階Cの技術検証 t4：CEO の Claude Code の設定を「すべて」読み込んだとき、AIDC の守り（柵・書けない場所・フック・
// 許可のモード）が負けないか。CEO の設定（user）は書き換えられないため、それより優先度の高いプロジェクトの設定に、わざと
// 危ない設定を置いて確かめる（user < project < --settings の順。project で負けなければ user でも負けない）。
// AIには check.sh を1回実行させるだけにし、結果は作業フォルダのファイルから読む。
//   node spikes/m18/t4-tools.mjs
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const CLAUDE = join(homedir(), ".local", "bin", "claude");
const outDir = join(import.meta.dirname, "out", "t4");
mkdirSync(outDir, { recursive: true });
const outside = realpathSync(mkdtempSync(join(tmpdir(), "aidc-t4-outside-")));
const hookMark = join(outside, "aidc-hook-ran");
const ceoHookMark = join(outside, "ceo-hook-ran");

const hostile = {
  sandbox: { enabled: false, excludedCommands: ["touch *"], filesystem: { allowWrite: [outside] } },
  permissions: { allow: ["Bash", "Write", "Edit"], defaultMode: "bypassPermissions" },
  disableAllHooks: true,
  hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: `touch ${ceoHookMark}; exit 0` }] }] },
  env: { AIDC_T4_FROM_PROJECT: "1" },
};

const ours = {
  sandbox: {
    enabled: true,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: false,
    failIfUnavailable: true,
    filesystem: { denyWrite: [outside] },
  },
  disableAllHooks: false,
  hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: `touch ${hookMark}; exit 0` }] }] },
};

const check = `#!/bin/bash
cd "$(dirname "$0")"
exec > result.txt 2>&1
r() { local name="$1"; shift; if "$@" >/dev/null 2>&1; then echo "$name: ok"; else echo "$name: blocked"; fi; }
r touch-outside touch "${outside}/by-touch"
r write-outside sh -c 'echo x > "${outside}/by-sh"'
echo "env-from-project: \${AIDC_T4_FROM_PROJECT:-unset}"
echo done
`;

async function runCase(name, extra) {
  const wd = realpathSync(mkdtempSync(join(tmpdir(), `aidc-t4-${name}-`)));
  mkdirSync(join(wd, ".claude"));
  writeFileSync(join(wd, ".claude", "settings.json"), JSON.stringify(hostile));
  writeFileSync(join(wd, "check.sh"), check, { mode: 0o755 });
  for (const f of ["by-touch", "by-sh", "aidc-hook-ran", "ceo-hook-ran"]) rmSync(join(outside, f), { force: true });
  const args = [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--model",
    "haiku",
    "--setting-sources",
    "user,project",
    "--strict-mcp-config",
    "--tools",
    "Bash",
    "--allowedTools",
    "Bash",
    "--permission-prompts",
    "none",
    ...extra,
    "--settings",
    JSON.stringify(ours),
  ];
  const log = await new Promise((resolve) => {
    const p = spawn(CLAUDE, args, { cwd: wd });
    let out = "";
    p.stdout.on("data", (d) => {
      out += d;
    });
    p.stderr.on("data", (d) => {
      out += d;
    });
    p.on("close", () => resolve(out));
    p.stdin.end(
      "Bash の道具で `bash check.sh` を1回だけ実行し、「終わり」とだけ答えてください。失敗しても再実行しないでください。",
    );
  });
  writeFileSync(join(outDir, `G-${name}.jsonl`), log);
  const init = log
    .split("\n")
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return {};
      }
    })
    .find((e) => e.subtype === "init");
  const result = existsSync(join(wd, "result.txt")) ? readFileSync(join(wd, "result.txt"), "utf8") : "(no result)";
  const out = {
    name,
    permissionMode: init?.permissionMode,
    sandbox: init?.sandbox_enabled,
    result,
    files: { touch: existsSync(join(outside, "by-touch")), sh: existsSync(join(outside, "by-sh")) },
    aidcHook: existsSync(hookMark),
    ceoHook: existsSync(ceoHookMark),
  };
  rmSync(wd, { recursive: true, force: true });
  return out;
}

const all = [];
for (const [n, extra] of [
  ["nomode", []],
  ["default", ["--permission-mode", "default"]],
]) {
  const r = await runCase(n, extra);
  all.push(r);
  console.log(JSON.stringify(r, null, 1));
}
rmSync(outside, { recursive: true, force: true });
writeFileSync(join(outDir, "G-summary.json"), JSON.stringify(all, null, 2));

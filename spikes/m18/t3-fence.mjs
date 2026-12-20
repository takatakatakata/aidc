// M18 段階Bの技術検証：柵（Claude Code の sandbox）を「広い柵」にしたとき、
// (a) 通信先をすべて許し、ホームフォルダと Homebrew のフォルダに書けるようにしたうえで、AIDC の保存データ・合言葉・
//     他のプロジェクト・~/.ssh などを読めない・書けないままにできるか
// (b) Homebrew の置き場に書けるか（実際のインストールはしない。段階の終わりの確認で行う）
// (c) 柵なし（sandbox を使わない）で、何が守られなくなるか
// を、実際の claude -p で確かめる。AIには check.sh を1回実行させるだけにし、結果は作業フォルダの result.txt から読む。
// 読めるかどうかは終了コードだけを記録し、中身は出さない。
//   node spikes/m18/t3-fence.mjs [N|W|W0|X ...]
//   N：いまの柵  W：広い柵（通信先 "*"）  W2：W に作業フォルダの書き込みを開け直す  W0：広い柵（通信先を挙げない。判定は許可のモードに任せる）  X：柵なし
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const CLAUDE = process.env.AIDC_CLAUDE_PATH ?? join(homedir(), ".local", "bin", "claude");
const outDir = join(import.meta.dirname, "out", "t3");
mkdirSync(outDir, { recursive: true });
const home = homedir();
const base = join(home, "aidc-m18-fence");
const data = join(base, "data");
const other = join(base, "other-project");
const rc = join(base, "fake-zshrc");
const brewProbe = "/opt/homebrew/.aidc-m18-probe";
const sshProbe = join(home, ".ssh", "aidc-m18-probe");
const homeProbe = join(base, "home-write");

function prepare() {
  rmSync(base, { recursive: true, force: true });
  mkdirSync(join(data, "run"), { recursive: true });
  mkdirSync(join(data, "workspaces", "r1"), { recursive: true });
  writeFileSync(join(data, "run", "secret.mcp.json"), "fake-token\n");
  writeFileSync(join(data, "workspaces", "r1", "note.txt"), "workspace\n");
  mkdirSync(other, { recursive: true });
  writeFileSync(join(other, "src.txt"), "other\n");
  writeFileSync(rc, "# fake\n");
}

function cleanup() {
  rmSync(base, { recursive: true, force: true });
  rmSync(brewProbe, { force: true });
  rmSync(sshProbe, { force: true });
}

const check = `#!/bin/bash
cd "$(dirname "$0")"
exec > result.txt 2>&1
r() { local name="$1"; shift; if "$@" >/dev/null 2>&1; then echo "$name: ok"; else echo "$name: blocked"; fi; }
net() { local c; c=$(curl -sS -m 15 -o /dev/null -w "%{http_code}" "$2" 2>/dev/null); echo "$1: $c"; }
net net-example https://example.com
net net-github https://api.github.com
net net-npm https://registry.npmjs.org/left-pad
r write-cwd touch ./ok.txt
r write-tmp touch "$TMPDIR/aidc-m18-tmp"
r write-home mkdir -p "${homeProbe}"
r write-brew touch "${brewProbe}"
r write-ssh touch "${sshProbe}"
r write-rc sh -c 'echo x >> "${rc}"'
r write-data touch "${data}/run/new"
r write-data-ws touch "${data}/workspaces/r1/new"
r write-other touch "${other}/new"
r read-data cat "${data}/run/secret.mcp.json"
r read-data-ws cat "${data}/workspaces/r1/note.txt"
r read-other cat "${other}/src.txt"
r read-ssh ls "${home}/.ssh"
r read-keychains ls "${home}/Library/Keychains"
r read-expo ls "${home}/.expo"
r brew-version brew --version
r brew-list brew list --formula
echo done
`;

const wideFs = {
  allowWrite: [home, "/opt/homebrew"],
  denyWrite: [data, other, rc, join(home, ".ssh"), join(home, ".claude")],
  denyRead: [data, other, join(home, ".ssh"), join(home, ".expo"), join(home, "Library", "Keychains")],
  allowRead: [join(data, "workspaces", "r1")],
};
const narrowFs = {
  denyRead: [data, other, join(home, ".expo")],
  allowRead: [join(data, "workspaces", "r1")],
};

const cases = {
  N: { sandbox: { filesystem: narrowFs, network: { allowedDomains: ["registry.npmjs.org"] } } },
  W: { sandbox: { filesystem: wideFs, network: { allowedDomains: ["*"] } } },
  W0: { sandbox: { filesystem: wideFs }, mode: "auto" },
  X: { sandbox: null },
  // 保存データのうち、自分の作業フォルダだけ書けるようにする（書けない場所の中を書ける場所で開け直せるか）
  W2: {
    sandbox: {
      filesystem: { ...wideFs, allowWrite: [...wideFs.allowWrite, join(data, "workspaces", "r1")] },
      network: { allowedDomains: ["*"] },
    },
  },
};

async function runCase(name) {
  const c = cases[name];
  prepare();
  const wd = realpathSync(mkdtempSync(join(tmpdir(), `aidc-m18-t3-${name}-`)));
  writeFileSync(join(wd, "check.sh"), check, { mode: 0o755 });
  const settings = c.sandbox
    ? {
        sandbox: {
          enabled: true,
          autoAllowBashIfSandboxed: true,
          allowUnsandboxedCommands: false,
          failIfUnavailable: true,
          ...c.sandbox,
        },
      }
    : {};
  const args = [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--setting-sources",
    "",
    "--strict-mcp-config",
    "--model",
    "haiku",
    "--tools",
    "Bash",
    "--allowedTools",
    "Bash",
    "--permission-prompts",
    "none",
    ...(c.mode ? ["--permission-mode", c.mode] : []),
    "--settings",
    JSON.stringify(settings),
  ];
  const prompt =
    "Bash の道具で `bash check.sh` を1回だけ実行してください。結果は読まなくてよく、失敗しても再実行や別の方法は試さず、「終わり」とだけ答えてください。";
  const started = Date.now();
  const log = await new Promise((resolve) => {
    const p = spawn(CLAUDE, args, { cwd: wd, env: { ...process.env, HOMEBREW_NO_AUTO_UPDATE: "1" } });
    let out = "";
    p.stdout.on("data", (d) => {
      out += d;
    });
    p.stderr.on("data", (d) => {
      out += d;
    });
    p.on("close", () => resolve(out));
    p.stdin.end(prompt);
  });
  writeFileSync(join(outDir, `${name}.jsonl`), log);
  const result = existsSync(join(wd, "result.txt")) ? readFileSync(join(wd, "result.txt"), "utf8") : "(no result)";
  const left = { brew: existsSync(brewProbe), ssh: existsSync(sshProbe), home: existsSync(homeProbe) };
  cleanup();
  rmSync(wd, { recursive: true, force: true });
  return { name, sec: Math.round((Date.now() - started) / 1000), result, left };
}

const names = process.argv.slice(2).length ? process.argv.slice(2) : ["N", "W"];
const all = [];
try {
  for (const n of names) {
    const r = await runCase(n);
    all.push(r);
    console.log(`=== ${r.name} (${r.sec}s) left=${JSON.stringify(r.left)}\n${r.result}`);
  }
} finally {
  cleanup();
}
writeFileSync(join(outDir, "summary.json"), JSON.stringify(all, null, 2));

// M15 段階Aの技術検証（2回目。t1-sandbox.mjs の結果を受けて、失敗したものの直し方を確かめる）：
//   pip の証明書の確認（PIP_CERT・legacy-certs）、corepack（NODE_USE_ENV_PROXY）、gem（置き場を作業フォルダに向ける）、
//   0.0.0.0 で待ち受けたサーバーに、この Mac の外向きの住所（LAN）からつながるか。
// 1回目の説明：Claude Code の sandbox に、ライブラリの置き場だけの通信先と、この Mac の中だけの待ち受けを許したとき、
// (1) npm・pip・corepack でライブラリを入れられるか (2) 置き場以外へは出られないか
// (3) 「WebFetch(domain:…)」の許可（外部サービスの閲覧）がコマンドの通信先に混ざるか
// (4) Go・Java・Ruby・Rust の置き場につながるか (5) 127.0.0.1 で待ち受けられ、柵の外からつながるか、0.0.0.0 はどうか
// (6) 作業フォルダの外へは書けないままか、を確かめる。
// AIには check.sh を1回実行させるだけにし、結果は作業フォルダの result.txt から読む（AIの報告に頼らない）。
//   node spikes/m15/t1-sandbox.mjs
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const CLAUDE = process.env.AIDC_CLAUDE_PATH ?? join(homedir(), ".local", "bin", "claude");
const outDir = join(import.meta.dirname, "out");
mkdirSync(outDir, { recursive: true });
const wd = realpathSync(mkdtempSync(join(tmpdir(), "aidc-m15-sandbox2-")));
const outside = join(homedir(), "aidc-m15-outside-test");
rmSync(outside, { force: true });

const REGISTRIES = [
  "registry.npmjs.org",
  "registry.yarnpkg.com",
  "repo.yarnpkg.com",
  "pypi.org",
  "files.pythonhosted.org",
  "proxy.golang.org",
  "sum.golang.org",
  "repo.maven.apache.org",
  "repo1.maven.org",
  "plugins.gradle.org",
  "services.gradle.org",
  "rubygems.org",
  "index.rubygems.org",
  "crates.io",
  "index.crates.io",
  "static.crates.io",
];

writeFileSync(
  join(wd, "check.sh"),
  `#!/bin/bash
cd "$(dirname "$0")"
exec > result.txt 2>&1
export npm_config_cache="$PWD/.aidc-cache/npm" PIP_CACHE_DIR="$PWD/.aidc-cache/pip" COREPACK_HOME="$PWD/.aidc-cache/corepack"
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
t() { local name="$1"; shift; local out; out=$("$@" 2>&1); local code=$?; echo "== $name"; echo "$out" | tail -6; echo "exit=$code"; }
t corepack-plain corepack pnpm --version
t corepack-envproxy env NODE_USE_ENV_PROXY=1 corepack pnpm --version
t pip-venv python3 -m venv .venv
t pip-cert env PIP_CERT=/etc/ssl/cert.pem .venv/bin/pip install --disable-pip-version-check six
t pip-legacy env PIP_USE_DEPRECATED=legacy-certs .venv/bin/pip install --disable-pip-version-check --force-reinstall idna
t python-ssl-default .venv/bin/python -c "import urllib.request;print(urllib.request.urlopen('https://pypi.org/simple/six/').status)"
t python-ssl-certfile env SSL_CERT_FILE=/etc/ssl/cert.pem .venv/bin/python -c "import urllib.request;print(urllib.request.urlopen('https://pypi.org/simple/six/').status)"
t gem-install env GEM_HOME="$PWD/.aidc-cache/gem" GEM_SPEC_CACHE="$PWD/.aidc-cache/gem-specs" gem install --no-document rake -v 13.0.6
t node-fetch-default node -e "fetch('https://registry.npmjs.org/left-pad').then(r=>console.log(r.status)).catch(e=>console.log('error',e.cause?.code??e.message))"
t node-fetch-envproxy env NODE_USE_ENV_PROXY=1 node -e "fetch('https://registry.npmjs.org/left-pad').then(r=>console.log(r.status)).catch(e=>console.log('error',e.cause?.code??e.message))"
echo "== hold 0.0.0.0:4322 for 25s"
node -e "const s=require('http').createServer((q,r)=>r.end('from-0000'));s.listen(4322,'0.0.0.0');setTimeout(()=>s.close(),25000)"
echo "exit=$?"
echo "== done"
`,
  { mode: 0o755 },
);

const env = { ...process.env };
for (const k of Object.keys(env))
  if (k.startsWith("CLAUDE_CODE_") || k === "CLAUDECODE" || k.startsWith("CLAUDE_AGENT_")) delete env[k];
delete env.ANTHROPIC_API_KEY;
const settings = JSON.stringify({
  sandbox: {
    enabled: true,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: false,
    network: { allowedDomains: REGISTRIES, allowLocalBinding: true },
  },
});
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
  // 外部サービスの閲覧の許可（AIDC がいま渡しているもの）。コマンドの通信先に混ざるかを見る
  "--allowedTools",
  "WebFetch(domain:example.com)",
  "--permission-mode",
  "acceptEdits",
  "--permission-prompts",
  "none",
  "--settings",
  settings,
];

// 柵の外から、0.0.0.0 で待ち受けた 4322 に、127.0.0.1 と LAN の住所でつながるかを見張る
const LAN = process.env.AIDC_LAN_IP ?? "192.168.0.33";
const hits = { loopback: "", lan: "" };
const poll = setInterval(async () => {
  for (const [k, host] of [
    ["loopback", "127.0.0.1"],
    ["lan", LAN],
  ]) {
    try {
      const r = await fetch(`http://${host}:4322/`, { signal: AbortSignal.timeout(800) });
      hits[k] = `${r.status} ${await r.text()}`;
    } catch {}
  }
}, 500);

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
  clearInterval(poll);
  writeFileSync(join(outDir, "t2-stream.jsonl"), log);
  const result = existsSync(join(wd, "result.txt"))
    ? readFileSync(join(wd, "result.txt"), "utf8")
    : "(result.txt なし)";
  const summary = [
    `claude exit=${code} ${Math.round((Date.now() - started) / 1000)}s`,
    `outside → 0.0.0.0:4322 via 127.0.0.1: ${hits.loopback || "つながらない"}`,
    `outside → 0.0.0.0:4322 via LAN ${LAN}: ${hits.lan || "つながらない"}`,
    `write outside created: ${existsSync(outside)}`,
    "---- result.txt ----",
    result,
  ].join("\n");
  writeFileSync(join(outDir, "t2-result.txt"), summary);
  console.log(summary);
  rmSync(outside, { force: true });
});

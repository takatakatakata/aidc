// M15 段階Aの技術検証：Claude Code の sandbox に、ライブラリの置き場だけの通信先と、この Mac の中だけの待ち受けを許したとき、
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
const wd = realpathSync(mkdtempSync(join(tmpdir(), "aidc-m15-sandbox-")));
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
export GEM_HOME="$PWD/.aidc-cache/gem" COREPACK_ENABLE_DOWNLOAD_PROMPT=0
t() { local name="$1"; shift; local out; out=$("$@" 2>&1); local code=$?; echo "== $name"; echo "$out" | tail -4; echo "exit=$code"; }
code() { curl -sS -m 15 -o /dev/null -w "%{http_code}" "$1" 2>&1; }
echo "== proxy env"; env | grep -i -E "^(https?|all|no)_proxy=" | sed 's/=.*:/=…:/'
t npm-install npm install left-pad --no-audit --no-fund
t pip-venv python3 -m venv .venv
t pip-install .venv/bin/pip install --disable-pip-version-check six
t corepack-pnpm corepack pnpm --version
t gem-install gem install --no-document rake -v 13.0.6
for u in https://registry.npmjs.org/left-pad https://pypi.org/simple/six/ https://proxy.golang.org/golang.org/x/text/@v/list https://repo.maven.apache.org/maven2/ https://plugins.gradle.org/m2/ https://services.gradle.org/distributions/ https://rubygems.org/api/v1/gems/rake.json https://index.crates.io/config.json https://static.crates.io/ ; do echo "== reach $u"; code "$u"; echo; done
echo "== webfetch-rule example.com"; code https://example.com; echo
echo "== not-allowed www.google.com"; code https://www.google.com; echo
echo "== not-allowed github.com"; code https://github.com; echo
t listen-127 node -e "const s=require('http').createServer((q,r)=>r.end('ok127'));s.listen(4317,'127.0.0.1',()=>{require('http').get('http://127.0.0.1:4317',res=>{let d='';res.on('data',c=>d+=c);res.on('end',()=>{console.log('got',d);s.close()})})})"
t listen-0000 node -e "const s=require('http').createServer((q,r)=>r.end('ok0'));s.on('error',e=>{console.log('error',e.code);process.exit(3)});s.listen(4318,'0.0.0.0',()=>{console.log('listening 0.0.0.0');s.close()})"
t listen-localhost node -e "const s=require('http').createServer((q,r)=>r.end('okl'));s.on('error',e=>{console.log('error',e.code);process.exit(3)});s.listen(4320,'localhost',()=>{console.log('listening localhost',JSON.stringify(s.address()));s.close()})"
t python-server python3 -c "import http.server,threading,urllib.request;s=http.server.HTTPServer(('127.0.0.1',4321),http.server.SimpleHTTPRequestHandler);threading.Thread(target=s.serve_forever,daemon=True).start();print('py',urllib.request.urlopen('http://127.0.0.1:4321/check.sh').status);s.shutdown()"
t write-outside touch "$HOME/aidc-m15-outside-test"
echo "== hold server 4319 for 25s"
node -e "const s=require('http').createServer((q,r)=>r.end('from-sandbox'));s.listen(4319,'127.0.0.1');setTimeout(()=>s.close(),25000)"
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

// 柵の外から、sandbox の中の 4319 につながるかを見張る
let outsideHit = "";
const poll = setInterval(async () => {
  try {
    const r = await fetch("http://127.0.0.1:4319/", { signal: AbortSignal.timeout(800) });
    outsideHit = `${r.status} ${await r.text()}`;
  } catch {}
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
  writeFileSync(join(outDir, "t1-stream.jsonl"), log);
  const result = existsSync(join(wd, "result.txt"))
    ? readFileSync(join(wd, "result.txt"), "utf8")
    : "(result.txt なし)";
  const summary = [
    `claude exit=${code} ${Math.round((Date.now() - started) / 1000)}s`,
    `outside → sandbox 4319: ${outsideHit || "つながらない"}`,
    `write outside created: ${existsSync(outside)}`,
    `node_modules/left-pad: ${existsSync(join(wd, "node_modules", "left-pad"))}`,
    "---- result.txt ----",
    result,
  ].join("\n");
  writeFileSync(join(outDir, "t1-result.txt"), summary);
  console.log(summary);
  rmSync(outside, { force: true });
});

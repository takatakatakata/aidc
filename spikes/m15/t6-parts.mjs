// M15 段階B (b)(c)：(b) 別の場所から部品を取るライブラリが、置き場だけの通信でどう失敗するか。失敗の文から足りない場所を読めるか。
// (c) Finder から開いたときの短い PATH で動かしても、社員のコマンドから Homebrew などの道具が見えるか。
//   node --experimental-transform-types spikes/m15/t6-parts.mjs
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeCodeConnector } from "../../packages/agent/src/index.ts";
import { commandEnv } from "../../packages/engine/src/devenv.ts";
import { CLEAN_ENV, checkTool, userPath } from "../../packages/engine/src/mac-tools.ts";

// Finder から開いたときと同じ短い PATH にしてから読む
const short = "/usr/bin:/bin:/usr/sbin:/sbin";
process.env.PATH = short;
for (const x of ["node", "go", "java", "python3", "xcodebuild", "brew"])
  console.log(x, JSON.stringify(await checkTool(x)).slice(0, 260));

const out = join(import.meta.dirname, "out", "t6");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const cwd = realpathSync(mkdtempSync(join(tmpdir(), "aidc-m15-parts-")));
writeFileSync(
  join(cwd, "check.sh"),
  `cd "$(dirname "$0")"
exec > result.txt 2>&1
echo "PATH=$PATH"
for x in node npm python3 brew go java rustc; do echo "$x: $(command -v $x)"; done
t() { echo "== $1"; mkdir -p "$1"; cd "$1"; echo '{"private":true}' > package.json; shift; "$@" 2>&1 | grep -v "trust settings" | tail -25; echo "exit=\${PIPESTATUS[0]}"; cd ..; }
t sharp npm install sharp
(cd sharp && node -e "console.log('sharp', require('sharp').versions.sharp)")
t puppeteer npm install puppeteer
t prisma npm install prisma @prisma/client
(cd prisma && mkdir -p prisma && printf 'generator client {\\n provider = "prisma-client-js"\\n}\\ndatasource db {\\n provider = "sqlite"\\n url = "file:./dev.db"\\n}\\nmodel A {\\n id Int @id\\n}\\n' > prisma/schema.prisma && npx prisma generate 2>&1 | grep -v "trust settings" | tail -15)
t electron npm install electron
t esbuild npm install esbuild
echo "== done"
`,
);
for await (const e of new ClaudeCodeConnector().run({
  cwd,
  model: "haiku",
  effort: "low",
  prompt: "Bash で `bash check.sh` を timeout 400000 で1回だけ実行し、終わったら「終わり」とだけ答えてください。",
  tools: ["Bash"],
  permissionMode: "acceptEdits",
  sandbox: true,
  network: { allowedDomains: ["registry.npmjs.org"], allowLocalBinding: true },
  env: { ...commandEnv(cwd), ...CLEAN_ENV, PATH: await userPath(), BASH_MAX_TIMEOUT_MS: "420000" },
  recordPath: join(out, "run.jsonl"),
}))
  if (e.kind === "finished") console.log(e.ok, e.error ?? "");
const text = readFileSync(join(cwd, "result.txt"), "utf8").replaceAll(cwd, "<cwd>");
writeFileSync(join(out, "result.txt"), text);
console.log(text);
rmSync(cwd, { recursive: true, force: true });

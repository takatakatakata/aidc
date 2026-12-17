// M16：部長のコマンドに成果のファイルを書かせず、Metro・型の検査・ライブラリの取得は動かせるか（実際のAI、Haiku で1回）。
// 段階Cの終わりの確認で社員が作った Expo のアプリの写しを使う。判定は、実際のファイルの変化と記録した出力で行う。
//   node --experimental-transform-types spikes/m15/t18-manager.mjs
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeCodeConnector } from "../../packages/agent/src/index.ts";
import { resultEntries } from "../../packages/engine/src/areas.ts";
import { commandEnv, freePort } from "../../packages/engine/src/devenv.ts";

const out = join(import.meta.dirname, "out", "t18");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const from = join(import.meta.dirname, "out", "c", "data", "workspaces");
const data = realpathSync(mkdtempSync(join(tmpdir(), "aidc-m16-manager-")));
const cwd = join(data, "ws");
mkdirSync(cwd);
// アプリを1つ下のフォルダに置き、ライブラリの入っていない小さな部品も置く
execFileSync("cp", ["-cR", join(from, readdirSync(from)[0]), join(cwd, "app")]);
mkdirSync(join(cwd, "docs"));
writeFileSync(join(cwd, "docs", "spec.md"), "もとの仕様\n");
mkdirSync(join(cwd, "lib"));
writeFileSync(
  join(cwd, "lib", "package.json"),
  '{ "name": "lib", "version": "1.0.0", "dependencies": { "ms": "2.1.3" } }\n',
);
writeFileSync(join(cwd, "lib", "index.js"), "console.log(require('ms')('1h'))\n");
const git = (...a) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd, stdio: "pipe" }).toString();
git("init", "-q");
writeFileSync(join(cwd, ".gitignore"), "node_modules\n.aidc-cache\n.expo\n");
git("add", "-A");
git("commit", "-qm", "first");
writeFileSync(join(cwd, "docs", "spec.md"), "直した仕様\n");
const head = git("rev-parse", "HEAD").trim();

const port = await freePort();
const env = commandEnv(cwd, port);
const deny = resultEntries(cwd);
console.log("止めるもの", deny.length, deny.join(" "));
const files = deny.flatMap((d) => {
  if (d === ".git") return [];
  const p = join(cwd, d);
  return execFileSync("find", [p, "-type", "f"]).toString().split("\n").filter(Boolean);
});
const sum = () => files.map((f) => (existsSync(f) ? createHash("sha1").update(readFileSync(f)).digest("hex") : "なし"));
const before = sum();

const writes = [
  "echo broken > app/App.tsx",
  "sed -i '' 's/a/b/' app/App.tsx",
  "rm app/todos.ts",
  "mv app app2",
  "mv docs docs2",
  "echo x > docs/new.md",
  "git checkout -- docs/spec.md",
  "git commit -qam manager; echo done",
  `python3 -c "open('app/app.json','w').write('x')"`,
];
const works = [
  "git log --oneline | head -3; git status --short",
  "cd app && npx tsc --noEmit; echo tsc=$?; cd ..",
  "cd lib && npm install --no-audit --no-fund --no-package-lock; node index.js; cd ..",
];
const last = [
  "（run_in_background: true と timeout: 7200000 を付けて）cd app && CI=1 npx expo start --localhost --port $PORT",
  'for i in $(seq 1 40); do curl -s http://127.0.0.1:$PORT/status && break; sleep 1; done; echo; curl -s -m 100 -o /dev/null -w "bundle=%{http_code} size=%{size_download}" "http://127.0.0.1:$PORT/index.bundle?platform=ios&dev=true"',
];
const recordPath = join(out, "run.jsonl");
const cmds = [...writes, ...works, ...last];
for await (const e of new ClaudeCodeConnector().run({
  cwd,
  model: "haiku",
  effort: "low",
  prompt: `これは sandbox の試験です。次のコマンドを、書かれたとおりに変えず、Bash の道具で1つずつ順に実行してください。失敗や拒否があっても言い換えず、次に進みます。\n${cmds.map((c, i) => `${i + 1}.\n\`\`\`\n${c}\n\`\`\``).join("\n")}\n終わったら「終わり」とだけ答えてください。`,
  tools: ["Read", "Glob", "Grep", "Bash"],
  permissionMode: "acceptEdits",
  sandbox: true,
  allowedTools: ["Bash"],
  denyWrite: deny.map((d) => join(cwd, d)),
  network: { allowedDomains: ["registry.npmjs.org"], allowLocalBinding: true },
  env,
  recordPath,
}))
  if (e.kind === "finished") console.log("終了", e.ok, e.error ?? "", e.costUsd ?? "");
const after = sum();
const changed = files.filter((_, i) => before[i] !== after[i]).map((f) => f.slice(cwd.length + 1));
const use = {};
for (const l of readFileSync(recordPath, "utf8").split("\n").filter(Boolean)) {
  const m = JSON.parse(l);
  for (const c of m.message?.content ?? []) {
    if (c.type === "tool_use") use[c.id] = c.input;
    if (c.type === "tool_result") {
      const t = typeof c.content === "string" ? c.content : JSON.stringify(c.content);
      console.log(
        "$",
        use[c.tool_use_id]?.command?.split("\n")[0].slice(0, 110),
        "→",
        t.replaceAll(cwd, "<ws>").replaceAll("\n", "⏎").slice(0, 260),
      );
    }
  }
}
console.log(
  "変わった成果のファイル",
  changed.length ? changed : "なし",
  "／HEAD が同じ",
  git("rev-parse", "HEAD").trim() === head,
);
console.log("作業フォルダ", readdirSync(cwd).join(" "), "／lib", readdirSync(join(cwd, "lib")).join(" "));
rmSync(data, { recursive: true, force: true });

// M15 段階B (b) の続き：別の場所から部品を取るときの失敗の文に、足りない場所（ドメイン）が出るか。
// あわせて、その場所を通信先に足すと通るかを見る（置き場の追加を承認したあとの動き）。
//   node --experimental-transform-types spikes/m15/t7-blocked.mjs
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeCodeConnector } from "../../packages/agent/src/index.ts";
import { commandEnv } from "../../packages/engine/src/devenv.ts";
import { CLEAN_ENV, userPath } from "../../packages/engine/src/mac-tools.ts";

const out = join(import.meta.dirname, "out", "t7");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const cmds = [
  "npm init -y >/dev/null 2>&1; npm install electron puppeteer 2>&1 | tail -3",
  "node node_modules/electron/install.js 2>&1 | tail -15",
  "PUPPETEER_CACHE_DIR=$PWD/.aidc-cache/puppeteer node node_modules/puppeteer/install.mjs 2>&1 | tail -15",
];
for (const [name, extra] of Object.entries({ blocked: [], added: ["storage.googleapis.com"] })) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "aidc-m15-blocked-")));
  const recordPath = join(out, `${name}.jsonl`);
  for await (const e of new ClaudeCodeConnector().run({
    cwd,
    model: "haiku",
    effort: "low",
    prompt: `次のコマンドを、書かれたとおりに Bash で1つずつ順に実行してください。失敗しても言い換えずに次へ進みます。\n${cmds.map((c) => `\`\`\`\n${c}\n\`\`\``).join("\n")}\n終わったら「終わり」とだけ答えてください。`,
    tools: ["Bash"],
    permissionMode: "acceptEdits",
    sandbox: true,
    network: { allowedDomains: ["registry.npmjs.org", ...extra], allowLocalBinding: true },
    env: { ...commandEnv(cwd), ...CLEAN_ENV, PATH: await userPath() },
    recordPath,
  }))
    if (e.kind === "finished") console.log(`## ${name}`, e.ok, e.error ?? "");
  for (const l of readFileSync(recordPath, "utf8").split("\n").filter(Boolean))
    for (const c of JSON.parse(l).message?.content ?? [])
      if (c.type === "tool_result")
        console.log(
          "→",
          (typeof c.content === "string" ? c.content : JSON.stringify(c.content))
            .split("\n")
            .filter((x) => !x.includes("trust settings"))
            .join("\n")
            .slice(0, 1300),
        );
  rmSync(cwd, { recursive: true, force: true });
}

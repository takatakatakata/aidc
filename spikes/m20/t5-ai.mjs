// 技術検証 M20 t5：実際の AI に、同じ小さな場面を2つの方法で作らせる。社員と同じサンドボックス「広い」と、試作の道具を渡す。
// 毎回、新しいフォルダ（out/ai-<方法>-<値>）に要るものだけを写して始める
//   node --experimental-transform-types spikes/m20/t5-ai.mjs <csharp|yaml> [モデル]
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fencePlan } from "../../packages/engine/src/command-fence.ts";
import { macTempDir, ownTmpDir } from "../../packages/engine/src/temp.ts";
import { unity } from "./fence.mjs";

const [way = "csharp", model = "sonnet"] = process.argv.slice(2);
const here = import.meta.dirname;
const out = join(here, "out");
const wd = mkdtempSync(join(out, `ai-${way}-`));
const skip = ["Build", "Assets/Scenes", "Assets/Scenes.meta", ".aidc-cache"].map((p) => join(out, "base", p));
cpSync(join(out, "base"), wd, { recursive: true, mode: 2, filter: (from) => !skip.includes(from) });
cpSync(join(here, "unity/Editor/AidcCheck.cs"), join(wd, "Assets/Editor/AidcCheck.cs"));

const how =
  way === "csharp"
    ? "場面・プレハブ・マテリアルは、編集用の C#（Assets/Editor/ に置く静的メソッド）で組み立てて保存してください。.unity・.prefab・.mat のファイルを文字で直接書かないでください。"
    : "場面・プレハブ・マテリアルは、.unity・.prefab・.mat のファイル（と要る .meta）を文字（YAML）で直接書いてください。場面を組み立てる編集用の C# は書かないでください。";
const prompt = `あなたは Unity 6.7（URP 設定済み）でゲームを作る社員です。作業フォルダは Unity のプロジェクトです。次の小さな場面を作ってください。

- 場面 Assets/Scenes/Main.unity：夕暮れの小さな神社の境内。Unity の基本の形（箱・円柱・球・平面）だけで、鳥居、石畳の参道、社（やしろ）、木を数本
- 灯籠をプレハブ Assets/Prefabs/Lantern.prefab にし、参道の両側に計6つ置く。灯籠は光る（点の光と、光る素材）
- 夕方の太陽の光と影、霧、色の付いた空。にじむ光（Bloom）と色の調整（後処理の Volume）
- 灯籠の光がゆっくり揺らぐ C#（Assets/Scripts/Flicker.cs）を、プレハブに付ける
- ${how}

Unity は unity_run の道具で動かします（コマンドでは動かせません）。書き出しは unity_run の method に AidcSample.BuildMac を指定します（Main.unity があればそれを書き出します）。書き出したら unity_shot で写し、Read で絵を見て、よくない所を直してください。直すのは2回までで十分です。最後に unity_run で AidcCheck.Run を動かし、壊れた参照がないことを確かめてください。
終わったら、したことと、つまずいた所を短く答えてください。`;

const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "aidc-m20-data-")));
const plan = fencePlan({
  fence: "wide",
  external: "all",
  home: homedir(),
  dataDir,
  cwd: wd,
  otherFolders: [],
  macTmp: macTempDir(),
  ownTmp: ownTmpDir(),
});
const settings = JSON.stringify({
  autoMemoryEnabled: false,
  sandbox: {
    enabled: true,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: false,
    failIfUnavailable: true,
    filesystem: {
      allowWrite: plan.allowWrite,
      denyWrite: plan.denyWrite,
      denyRead: plan.denyRead,
      allowRead: plan.allowRead,
    },
    network: plan.network,
  },
});
const mcp = JSON.stringify({
  mcpServers: {
    unity: {
      command: process.execPath,
      args: ["--no-warnings", "--experimental-transform-types", join(here, "unity-mcp.mjs"), wd],
    },
  },
});
const env = { ...process.env, MCP_TOOL_TIMEOUT: "600000", MCP_TIMEOUT: "30000" };
for (const k of Object.keys(env))
  if (k.startsWith("CLAUDE_CODE_") || k === "CLAUDECODE" || k.startsWith("CLAUDE_AGENT_")) delete env[k];
delete env.ANTHROPIC_API_KEY;
const args = [
  ["-p", "--output-format", "stream-json", "--verbose", "--model", model, "--setting-sources", ""],
  ["--disable-slash-commands", "--strict-mcp-config", "--mcp-config", mcp, "--tools", "Bash,Read,Write,Edit,Glob,Grep"],
  ["--allowedTools", "Bash,mcp__unity__unity_run,mcp__unity__unity_shot", "--permission-mode", "acceptEdits"],
  ["--permission-prompts", "none", "--max-turns", "80", "--settings", settings],
].flat();
const c = spawn(process.env.AIDC_CLAUDE_PATH ?? join(homedir(), ".local/bin/claude"), args, {
  cwd: wd,
  env,
  stdio: ["pipe", "pipe", "pipe"],
});
console.log(`作業フォルダ ${wd}`);
let log = "";
for (const s of [c.stdout, c.stderr])
  s.on("data", (d) => {
    log += d;
  });
c.stdin.end(prompt);
c.on("close", async (code) => {
  writeFileSync(join(out, `t5-${way}-stream.jsonl`), log);
  let r = {};
  for (const l of log.split("\n")) {
    try {
      const v = JSON.parse(l);
      if (v.type === "result") r = v;
    } catch {}
  }
  const cost = (r.total_cost_usd ?? 0).toFixed(2);
  console.log(
    `== ${way} ${model} exit=${code} ${Math.round((r.duration_ms ?? 0) / 1000)}s turns=${r.num_turns} $${cost}`,
  );
  console.log(r.result ?? "");
  const k = await unity(wd, { method: "AidcCheck.Run" });
  console.log(`check ${k.code} ${k.lines.filter((l) => /AIDC_CHECK|error|Exception/i.test(l)).join("\n")}`);
  console.log(`shot ${existsSync(join(wd, ".aidc-cache/shot.png"))}`);
});

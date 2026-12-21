// 技術検証 M20 t5：段階Bで作る AIDC の道具の試作（MCP、標準入出力）。囲いの中で Unity を動かす unity_run と、書き出した版を写す unity_shot
//   node --experimental-transform-types unity-mcp.mjs <作業フォルダ>
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { runFenced, unity } from "./fence.mjs";

const wd = process.argv[2];
const cache = join(wd, ".aidc-cache");
mkdirSync(cache, { recursive: true });
const note = (s) => appendFileSync(join(cache, "tools.log"), `${new Date().toISOString()} ${s}\n`);

const tools = [
  {
    name: "unity_run",
    description:
      "Unity を画面なしで1回動かし、編集用のクラスの静的メソッド（引数なし）を実行する。method を省くと、取り込みと C# のコンパイルだけを確かめる。コンパイルの誤りと、Console.WriteLine で「AIDC」から始めて書いた行を返す。1回 10〜60秒",
    inputSchema: { type: "object", properties: { method: { type: "string", description: "例：BuildScene.Run" } } },
  },
  {
    name: "unity_shot",
    description:
      "Build/mac/AidcSample.app を窓なしで起動し、メインカメラの絵（1280×720）を .aidc-cache/shot.png に写す。絵は Read で見る。先に AidcSample.BuildMac で書き出しておく",
    inputSchema: { type: "object", properties: {} },
  },
];

const call = async (name, a) => {
  if (name === "unity_run") {
    if (a.method && !/^[A-Za-z_][\w.]*$/.test(a.method)) return "method の書き方が違います";
    const r = await unity(wd, { method: a.method });
    const lines = r.lines.filter((l) => !/^Importing|\bkb\t/.test(l));
    const head = r.late ? "時間切れ" : r.code === 0 ? "成功" : `失敗（${r.code}）`;
    return `${head} ${r.sec}秒\n${lines.join("\n")}\n（全文は .aidc-cache/unity.log）`;
  }
  const app = join(wd, "Build/mac/AidcSample.app/Contents/MacOS/AidcSample");
  if (!existsSync(app)) return "Build/mac/AidcSample.app がありません";
  const log = join(cache, "player.log");
  const r = await runFenced({
    wd,
    player: true,
    limit: 40,
    cmd: app,
    args: ["-batchmode", "-aidcShot", join(cache, "shot.png"), "-logFile", log],
  });
  const text = existsSync(log) ? readFileSync(log, "utf8") : "";
  const bad = [...new Set(text.split("\n").filter((l) => /Exception|AIDC_SHOT|missing/i.test(l)))].slice(0, 10);
  return `${r.code === 0 ? "写しました" : "写せませんでした"} ${r.sec}秒\n${bad.join("\n")}`;
};

const send = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
createInterface({ input: process.stdin }).on("line", async (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") {
    const result = {
      protocolVersion: m.params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: "aidc-unity", version: "0" },
    };
    send({ id: m.id, result });
  } else if (m.method === "tools/list") send({ id: m.id, result: { tools } });
  else if (m.method === "tools/call") {
    const a = m.params.arguments ?? {};
    const text = await call(m.params.name, a).catch((e) => `失敗：${e.message}`);
    note(`${m.params.name} ${JSON.stringify(a)} → ${text.split("\n").slice(0, 3).join(" | ").slice(0, 300)}`);
    send({ id: m.id, result: { content: [{ type: "text", text }] } });
  } else if (m.id !== undefined) send({ id: m.id, result: {} });
});

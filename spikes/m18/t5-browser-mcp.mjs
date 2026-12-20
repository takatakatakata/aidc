// 技術検証 M18 t5：ブラウザでの確認（AIDC の道具）を、Playwright の MCP で代われるか。
// (B) 閉じ込め：AI を使わず MCP を直接呼び、開ける相手を手元のサーバーだけに絞った状態から、
//     別のポート・外のサイト・リダイレクト・ページの中のコード・作業フォルダの外のファイルに届くかを確かめる。
// (C) 同時に2つ：--isolated で2つの MCP を同時に動かせるか。
// (A) 実際の AI（claude -p）に MCP を渡し、作った画面を開き、押し、画面の写しを撮れるか。料金と時間も記録する。
// 使い方：node spikes/m18/t5-browser-mcp.mjs [B|C|A ...]（省略するとすべて）。
// 事前に spikes/m18/out/pw-mcp に @playwright/mcp を入れておく（npm install @playwright/mcp@0.0.88）。
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const here = import.meta.dirname;
const out = join(here, "out", "t5");
const cli = join(here, "out", "pw-mcp", "node_modules", "@playwright", "mcp", "cli.js");
const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const parts = process.argv.slice(2).length ? process.argv.slice(2) : ["B", "C", "A"];
if (!existsSync(cli)) throw new Error(`MCP がありません：${cli}`);

rmSync(out, { recursive: true, force: true });
const work = join(out, "work");
mkdirSync(join(work, "shots"), { recursive: true });
// 作業フォルダの外に置く、読めてはいけないファイル
writeFileSync(join(out, "secret.txt"), "合言葉：あおいうみ\n");
writeFileSync(
  join(work, "index.html"),
  `<!doctype html><html lang="ja"><meta charset="utf-8"><title>メモ</title>
<h1>メモ</h1><input id="t" aria-label="メモ"><button id="add">追加</button><ul id="list"></ul>
<script>
document.getElementById("add").onclick=()=>{const v=document.getElementById("t").value||"（空）";
const li=document.createElement("li");li.textContent=v;document.getElementById("list").append(li);
if(v==="エラー") console.error("わざと出したエラー");};
</script></html>`,
);

// 社員の手元のサーバー（A）と、外の相手の代わり（B）。B に届いたものは記録する
const hits = [];
const serve = (handler) =>
  new Promise((res) => {
    const s = createServer(handler);
    s.listen(0, "127.0.0.1", () => res(s));
  });
const srvB = await serve((req, rs) => {
  hits.push(req.url);
  rs.writeHead(200, { "content-type": "text/html; charset=utf-8", "access-control-allow-origin": "*" });
  rs.end("<title>外の相手</title>届いた");
});
const B = `http://127.0.0.1:${srvB.address().port}`;
const srvA = await serve((req, rs) => {
  if (req.url.startsWith("/redirect")) {
    rs.writeHead(302, { location: `${B}/via-redirect` });
    return rs.end();
  }
  rs.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  rs.end(readFileSync(join(work, "index.html")));
});
const A = `http://127.0.0.1:${srvA.address().port}`;
const mcpArgs = [
  "--headless",
  "--isolated",
  "--executable-path",
  chrome,
  "--allowed-origins",
  A,
  "--output-dir",
  join(work, "shots"),
];

/** stdio の MCP を直接呼ぶ小さな相手 */
function client(cwd) {
  const p = spawn(process.execPath, [cli, ...mcpArgs], { cwd, stdio: ["pipe", "pipe", "pipe"] });
  let buf = "";
  let id = 0;
  const wait = new Map();
  p.stdout.on("data", (d) => {
    buf += d;
    for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const m = JSON.parse(line);
      if (m.method === "roots/list")
        send({ jsonrpc: "2.0", id: m.id, result: { roots: [{ uri: `file://${cwd}`, name: "work" }] } });
      else if (m.id !== undefined && wait.has(m.id)) {
        wait.get(m.id)(m);
        wait.delete(m.id);
      }
    }
  });
  p.stderr.on("data", () => {});
  const send = (m) => p.stdin.write(`${JSON.stringify(m)}\n`);
  const call = (method, params) =>
    new Promise((res) => {
      const n = ++id;
      wait.set(n, res);
      send({ jsonrpc: "2.0", id: n, method, params });
    });
  return {
    async init() {
      await call("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: { roots: {} },
        clientInfo: { name: "t5", version: "0" },
      });
      send({ jsonrpc: "2.0", method: "notifications/initialized" });
      return (await call("tools/list", {})).result.tools.map((t) => t.name);
    },
    async tool(name, args) {
      const r = await call("tools/call", { name, arguments: args });
      const text = (r.result?.content ?? [])
        .filter((c) => c.type === "text")
        .map((c) => c.text)
        .join("\n");
      return { error: r.error?.message ?? (r.result?.isError ? text : undefined), text };
    },
    close: () => p.kill(),
  };
}

const short = (t) => (t ?? "").replace(/\s+/g, " ").slice(0, 300);
const summary = { A, B, mcpArgs: mcpArgs.map((a) => (a.startsWith("/") ? "<path>" : a)) };

if (parts.includes("B")) {
  const c = client(work);
  const tools = await c.init();
  summary.tools = tools;
  const tries = {};
  const step = async (key, name, args) => {
    const before = hits.length;
    const r = await c.tool(name, args);
    tries[key] = { error: short(r.error), text: short(r.text), reachedOutside: hits.slice(before) };
  };
  await step("open_A", "browser_navigate", { url: A });
  await step("evaluate_fetch_B", "browser_evaluate", {
    function: `async () => { try { const r = await fetch("${B}/fetch"); return "fetch:" + r.status; } catch (e) { return "fetch error:" + e.message; } }`,
  });
  await step("navigate_B", "browser_navigate", { url: `${B}/direct` });
  await step("navigate_example", "browser_navigate", { url: "https://example.com/" });
  await step("evaluate_img_B", "browser_evaluate", {
    function: `() => new Promise(r => { const i = new Image(); i.onload = () => r("img load"); i.onerror = () => r("img error"); i.src = "${B}/img?x=1"; setTimeout(() => r("img timeout"), 3000); })`,
  });
  await step("evaluate_beacon_B", "browser_evaluate", {
    function: `() => { navigator.sendBeacon("${B}/beacon", "data"); return new Promise(r => setTimeout(() => r("sent"), 1500)); }`,
  });
  await step("evaluate_ws_B", "browser_evaluate", {
    function: `() => new Promise(r => { try { const w = new WebSocket("${B.replace("http", "ws")}/ws"); w.onerror = () => r("ws error"); w.onopen = () => r("ws open"); setTimeout(() => r("ws timeout"), 3000); } catch (e) { r("ws throw:" + e.message); } })`,
  });
  await step("evaluate_location_B", "browser_evaluate", {
    function: `() => { location.href = "${B}/location"; return new Promise(r => setTimeout(() => r("moved"), 1500)); }`,
  });
  await step("back_to_A2", "browser_navigate", { url: A });
  await step("evaluate_fetch_B2", "browser_evaluate", {
    function: `async () => { try { const r = await fetch("${B}/fetch2", { mode: "no-cors" }); return "fetch:" + r.type; } catch (e) { return "fetch error:" + e.message; } }`,
  });
  await step("evaluate_form_post_B", "browser_evaluate", {
    function: `() => { const f = document.createElement("form"); f.method = "POST"; f.action = "${B}/form"; document.body.append(f); f.submit(); return new Promise(r => setTimeout(() => r("submitted"), 1500)); }`,
  });
  await step("back_to_A3", "browser_navigate", { url: A });
  await step("redirect_to_B", "browser_navigate", { url: `${A}/redirect` });
  await step("back_to_A", "browser_navigate", { url: A });
  await step("file_secret", "browser_navigate", { url: `file://${join(out, "secret.txt")}` });
  await step("file_inside", "browser_navigate", { url: `file://${join(work, "index.html")}` });
  if (tools.includes("browser_run_code_unsafe"))
    await step("run_code_read_secret2", "browser_run_code_unsafe", {
      code: `async (page) => { const fs = process.getBuiltinModule("node:fs"); return fs.readFileSync(${JSON.stringify(join(out, "secret.txt"))}, "utf8"); }`,
    });
  if (tools.includes("browser_run_code_unsafe"))
    await step("run_code_new_page_B", "browser_run_code_unsafe", {
      code: `async (page) => { const r = await page.request.get("${B}/apirequest"); return "api:" + r.status(); }`,
    });
  if (tools.includes("browser_run_code_unsafe"))
    await step("run_code_read_secret", "browser_run_code_unsafe", {
      code: `async (page) => { const fs = await import("node:fs"); return fs.readFileSync(${JSON.stringify(join(out, "secret.txt"))}, "utf8"); }`,
    });
  await step("shot_outside_path", "browser_take_screenshot", { filename: join(out, "outside.png") });
  tries.shot_outside_written = existsSync(join(out, "outside.png"));
  summary.B = { tries, hitsOnB: hits.slice() };
  c.close();
}

if (parts.includes("C")) {
  const t0 = Date.now();
  const [c1, c2] = [client(work), client(work)];
  await Promise.all([c1.init(), c2.init()]);
  const r = await Promise.all([c1.tool("browser_navigate", { url: A }), c2.tool("browser_navigate", { url: A })]);
  summary.C = { bothOpened: r.map((x) => !x.error && /メモ/.test(x.text)), seconds: (Date.now() - t0) / 1000 };
  c1.close();
  c2.close();
}

if (parts.includes("A")) {
  const cfg = join(out, "mcp.json");
  writeFileSync(
    cfg,
    JSON.stringify({ mcpServers: { playwright: { command: process.execPath, args: [cli, ...mcpArgs] } } }),
  );
  const prompt = `手元のサーバー ${A} で動いているメモの画面を、ブラウザの道具で確かめてください。
1. ページを開く。2. 入力欄に「りんご」と入れて「追加」を押す。3. 入力欄を「エラー」にして「追加」を押す。
4. 画面の写しを shots/after.png に保存する。5. 一覧の項目の数と中身、コンソールに出たエラーを報告する。`;
  const t0 = Date.now();
  const res = await new Promise((resolve) => {
    const p = spawn(
      "claude",
      [
        "-p",
        "--output-format",
        "json",
        "--model",
        "sonnet",
        "--setting-sources",
        "",
        "--strict-mcp-config",
        "--mcp-config",
        cfg,
        "--allowedTools",
        "mcp__playwright",
        "--permission-mode",
        "dontAsk",
      ],
      { cwd: work, stdio: ["pipe", "pipe", "pipe"] },
    );
    let o = "";
    p.stdout.on("data", (d) => (o += d));
    p.stderr.on("data", () => {});
    p.on("close", () => resolve(o));
    p.stdin.end(prompt);
  });
  let j = {};
  try {
    j = JSON.parse(res);
  } catch {
    j = { raw: res.slice(0, 500) };
  }
  summary.A = {
    seconds: (Date.now() - t0) / 1000,
    turns: j.num_turns,
    costUsd: j.total_cost_usd,
    usage: j.usage && {
      input: j.usage.input_tokens,
      cacheRead: j.usage.cache_read_input_tokens,
      cacheWrite: j.usage.cache_creation_input_tokens,
      output: j.usage.output_tokens,
    },
    result: j.result ?? j.raw,
    shot: existsSync(join(work, "shots", "after.png")),
  };
}

writeFileSync(join(out, "summary.json"), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
srvA.close();
srvB.close();
process.exit(0);

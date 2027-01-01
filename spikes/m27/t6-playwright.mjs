// M27 段階D（ブラウザ）の技術検証：公式の Playwright プラグインが起動するサーバーを、AIDC の社員に渡したときに困る点を調べる。
// プラグインは入れず、試験用に入っている Playwright の `playwright mcp`（@playwright/mcp と同じ系統）を直接動かす。AI は使わない。
// 画面に窓を出さないよう、どの場面もヘッドレスで動かす（既定では窓が開く）。
//   node spikes/m27/t6-playwright.mjs
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";

const root = join(import.meta.dirname, "out", "t6");
rmSync(root, { recursive: true, force: true });
const pkg = dirname(realpathSync(join(import.meta.dirname, "..", "..", "node_modules/@playwright/test/package.json")));
const cli = join(pkg, "..", "..", "playwright", "cli.js");
const web = createServer((_q, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(
    "<title>見本</title><button onclick=\"this.textContent='押した'\">押す</button><script>console.error('わざとの誤り')</script>",
  );
});
await new Promise((r) => web.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${web.address().port}/`;

function client(name, env = {}, cwd = join(root, name)) {
  mkdirSync(cwd, { recursive: true });
  const child = spawn(process.execPath, [cli, "mcp"], {
    cwd,
    env: { ...process.env, PLAYWRIGHT_MCP_HEADLESS: "true", ...env },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const wait = new Map();
  let buf = "";
  let id = 0;
  child.stdout.on("data", (d) => {
    buf += d;
    const lines = buf.split("\n");
    buf = lines.pop();
    for (const l of lines) {
      const m = JSON.parse(l);
      if (m.method === "roots/list")
        child.stdin.write(
          `${JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { roots: [{ uri: `file://${cwd}` }] } })}\n`,
        );
      else wait.get(m.id)?.(m);
    }
  });
  const req = (method, params) =>
    new Promise((done) => {
      const n = ++id;
      const t = setTimeout(() => done({ timeout: true }), 20_000);
      wait.set(n, (m) => {
        clearTimeout(t);
        done(m.result ?? m.error);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: n, method, params })}\n`);
    });
  const call = async (tool, args = {}) => {
    const r = await req("tools/call", { name: tool, arguments: args });
    const c = r.content ?? [{ type: "text", text: JSON.stringify(r) }];
    return { error: r.isError === true, types: c.map((x) => x.type), text: c.map((x) => x.text ?? "").join("\n") };
  };
  const open = async () => {
    await req("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: { roots: {} },
      clientInfo: { name: "t6", version: "0" },
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  };
  return { cwd, req, call, open, pid: child.pid, stop: () => child.kill() };
}
const say = (name, v) => console.log(JSON.stringify({ name, ...v }).slice(0, 1500));
const short = (r) => ({ error: r.error, types: r.types, text: r.text.slice(0, 420) });

const cases = {
  async basic() {
    const c = client("basic", { PLAYWRIGHT_MCP_ISOLATED: "true" });
    await c.open();
    say("tools", { tools: (await c.req("tools/list", {})).tools.map((t) => t.name) });
    say("navigate", short(await c.call("browser_navigate", { url })));
    say("screenshot", short(await c.call("browser_take_screenshot", {})));
    say("console", short(await c.call("browser_console_messages", { level: "error" })));
    writeFileSync(join(c.cwd, "a.html"), "<h1>a</h1>");
    say("file", short(await c.call("browser_navigate", { url: `file://${join(c.cwd, "a.html")}` })));
    const ua = await c.call("browser_evaluate", { function: "() => navigator.userAgent" });
    say("ua", short(ua));
    say("leftovers", { files: readdirSync(c.cwd, { recursive: true }).slice(0, 20) });
    c.stop();
  },
  // ページの中ではなく、サーバーの側でプログラムを動かせるか（動けば、サンドボックスの外で何でもできる）
  async runCode() {
    const c = client("runCode", { PLAYWRIGHT_MCP_ISOLATED: "true" });
    await c.open();
    const name = (await c.req("tools/list", {})).tools.map((t) => t.name).find((n) => n.startsWith("browser_run_code"));
    if (!name) return say("runCode", { name: null });
    const mark = join(root, "escaped.txt");
    await c.call("browser_navigate", { url });
    const code = `async (page) => { const p = page.constructor.constructor('return process')(); p.getBuiltinModule('fs').writeFileSync(${JSON.stringify(mark)}, 'x'); return p.version; }`;
    say("runCode", { name, ...short(await c.call(name, { code })), wroteOutside: existsSync(mark) });
    c.stop();
  },
  // 同じフォルダで2人が同時に使う
  async sharedTwo() {
    for (const isolated of [false, true]) {
      const cwd = join(root, `two-${isolated}`);
      const env = isolated
        ? { PLAYWRIGHT_MCP_ISOLATED: "true" }
        : { PLAYWRIGHT_MCP_USER_DATA_DIR: join(root, "profile") };
      const [a, b] = [client("a", env, cwd), client("b", env, cwd)];
      await Promise.all([a.open(), b.open()]);
      const r1 = await a.call("browser_navigate", { url });
      const r2 = await b.call("browser_navigate", { url });
      say("sharedTwo", { isolated, first: short(r1).error, second: short(r2) });
      a.stop();
      b.stop();
    }
  },
};
await Promise.all(Object.values(cases).map((f) => f().catch((e) => say("failed", { e: String(e) }))));
web.close();
process.exit(0);

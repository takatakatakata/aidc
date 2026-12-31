// M25 段階D：製品のコード（try-remote.ts と tailscale.ts）を通して、社員が作ったサーバー付きのアプリを iOS の Safari で開く。
//   node --experimental-transform-types spikes/m25/d2-safari.mjs <専用フォルダ | probe>
// AIDC の画面の代わりの小さなページを1つの番号で、アプリを別の番号で中継する（前で動かし、終わると消える。443 には触れない）。
// probe は、アプリのページからの読み書き（fetch・XHR・sendBeacon・フォーム）が、鍵を付けて届くかを見る。
// 操作は 127.0.0.1:18765 で受ける：/state（記録）、/say（Mac 側から1通送る）、/revoke（登録を解く）、/quit
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const { openShelf } = await import(join(root, "packages/engine/src/try-remote.ts"));
const { tailscale } = await import(join(root, "packages/service/src/tailscale.ts"));
const relay = tailscale().tryRelay;
const state = { seen: [], server: [], fromFrame: [], mac: [] };
const free = () =>
  new Promise((ok) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });
const appPort = await free();
let child;
let WS;
const PROBE = `<!doctype html><meta charset=utf-8><body><form method=post action=/form><button>送る</button></form><script type=module>
await fetch("/get"); await fetch("/put", { method: "PUT", headers: { "content-type": "application/json" }, body: "{}" });
await fetch(new Request("/request", { method: "POST", body: "x" })); navigator.sendBeacon("/beacon", "x");
const x = new XMLHttpRequest(); x.open("DELETE", "/xhr"); x.onloadend = () => document.querySelector("button").click(); x.send();
</script>`;
if (process.argv[2] === "probe")
  createServer((q, r) => {
    state.server.push(
      `${q.method} ${q.url} origin=${q.headers.origin?.startsWith("https://") ? "アプリの住所" : q.headers.origin} 合言葉=${Boolean(q.headers.cookie)}`,
    );
    r.setHeader("content-type", q.url === "/" ? "text/html; charset=utf-8" : "text/plain");
    r.end(q.url === "/" ? PROBE : "ok");
  }).listen(appPort, "127.0.0.1");
else {
  const cwd = resolve(process.argv[2]);
  child = spawn("node", ["server.js"], { cwd, env: { ...process.env, PORT: String(appPort) }, stdio: "ignore" });
  WS = createRequire(join(cwd, "server.js"))("ws").WebSocket;
}

let active = true;
let changed = () => {};
let shelf;
const page = createServer((q, r) => {
  if (q.method === "POST") {
    let b = "";
    q.on("data", (d) => {
      b += d;
    });
    q.on("end", () => {
      state.fromFrame.push(JSON.parse(b).aidcTry);
      r.end();
    });
    return;
  }
  r.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "set-cookie": "d2_device=phone; Path=/; HttpOnly; Secure; SameSite=Strict",
  });
  r.end(`<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<style>body{margin:0;display:grid;grid-template-rows:auto 1fr;height:100dvh}button{font-size:20px;padding:12px}iframe{border:0;width:100%;height:100%}</style>
<button id=again>再読み込み</button><div id=box></div><script>
const boxed = { all: {}, session: {}, key: ${JSON.stringify(shelf.key("phone"))} };
const open1 = () => { const f = document.createElement("iframe"); f.setAttribute("sandbox", "allow-scripts allow-forms"); f.referrerPolicy = "no-referrer"; f.name = JSON.stringify(boxed); f.src = ${JSON.stringify(shelf.url)}; box.replaceChildren(f); };
onmessage = (e) => { if (e.data.aidcTry === "store") boxed.all = e.data.all; if (e.data.aidcTry === "session") boxed.session = e.data.all; fetch("/", { method: "POST", body: JSON.stringify(e.data) }); };
again.onclick = open1; open1();</script>`);
});
await new Promise((ok) => page.listen(0, "127.0.0.1", ok));
const aidc = await relay.open(page.address().port);
shelf = await openShelf({
  site: { host: "127.0.0.1", port: appPort, over: new Promise(() => {}), stop: async () => {} },
  relay,
  aidc: new URL(aidc.url).origin,
  gate: {
    device: (c) => (c === "phone" && active ? c : undefined),
    active: () => active,
    watch: (fn) => {
      changed = fn;
      return () => {};
    },
  },
  cookieOf: (req) => {
    const h = req.headers;
    const at = new URL(shelf?.url ?? "http://x").origin;
    state.seen.push(
      `${req.method} ${req.url} origin=${h.origin} referer=${h.referer?.startsWith(at) ? "アプリの住所" : (h.referer && "ほか") || "なし"} site=${h["sec-fetch-site"]} 合言葉=${/d2_device/.test(h.cookie ?? "")}`,
    );
    return /d2_device=(\w+)/.exec(h.cookie ?? "")?.[1];
  },
  onUse() {},
  onClose() {},
});
let mac;
const quit = async () => {
  await shelf.close();
  await aidc.close();
  child?.kill();
  process.exit(0);
};
createServer(async (q, r) => {
  const u = new URL(q.url, "http://x");
  if (u.pathname === "/say") {
    if (!mac) {
      mac = new WS(`ws://127.0.0.1:${appPort}/`);
      mac.on("message", (m) => state.mac.push(String(m)));
      await new Promise((ok) => mac.once("open", ok));
    }
    mac.send(u.searchParams.get("m"));
    await new Promise((ok) => setTimeout(ok, 300));
  }
  if (u.pathname === "/revoke") {
    active = false;
    changed();
  }
  r.setHeader("content-type", "application/json; charset=utf-8");
  r.end(JSON.stringify({ ...state, mac: state.mac.slice(-2) }, null, 1));
  if (u.pathname === "/quit") void quit();
}).listen(18765, "127.0.0.1");
setTimeout(quit, 10 * 60_000);
console.log(aidc.url);

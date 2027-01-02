// M27 段階E（B の判断材料）：AIDC の「ブラウザでの確認」を外す前に残る3つを、公式のプラグインの道具だけで確かめる。AI は使わない。
//   2人分の画面（browser_tabs の isolatedContext）／指の操作（browser_evaluate で作る。--mobile でも比べる）／file:// を開けるか
// プラグインと同じ @playwright/mcp（npx で取ってあるもの）を使う。何も入れない。約30秒。
//   node spikes/m27/t21-plugin-gaps.mjs
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";

const npx = join(homedir(), ".npm/_npx");
const cli = readdirSync(npx)
  .map((d) => join(npx, d, "node_modules/@playwright/mcp/cli.js"))
  .find((p) => {
    try {
      return readdirSync(join(p, "..")).length > 0;
    } catch {
      return false;
    }
  });
const cwd = join(import.meta.dirname, "out", "t21");
mkdirSync(cwd, { recursive: true });

// 2人がつながる見本：人ごとの番号は localStorage、やり取りは SSE。frames は描画が続いているか
const CHAT = `<!doctype html><meta charset="utf-8"><title>2人</title><p id="me"></p><input id="t"><button id="s">送る</button><ul id="l"></ul>
<script>localStorage.me ??= Math.random().toString(36).slice(2,8);me.textContent=localStorage.me;frames=0;(function f(){frames++;requestAnimationFrame(f)})();
new EventSource("/ev").onmessage=e=>{const li=document.createElement("li");li.textContent=e.data;l.append(li)};
s.onclick=()=>fetch("/say",{method:"POST",body:localStorage.me+":"+t.value})</script>`;
const TOUCH = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{margin:0}#p{width:300px;height:300px;background:#ccc;touch-action:none}</style><div id="p"></div>
<script>log=[];for(const k of ["touchstart","touchmove","touchend","pointerdown","pointermove","pointerup","click"])p.addEventListener(k,e=>log.push(k+":"+(e.pointerType??"")+":"+Math.round(e.touches?.[0]?.clientX??e.clientX??-1)+":"+e.isTrusted))</script>`;
writeFileSync(join(cwd, "file.html"), "<title>file で開けた</title>");
const listeners = new Set();
const web = createServer((q, r) => {
  if (q.url === "/ev") {
    r.writeHead(200, { "content-type": "text/event-stream" });
    r.write(":\n\n");
    listeners.add(r);
    return q.on("close", () => listeners.delete(r));
  }
  if (q.url === "/say") {
    let b = "";
    q.on("data", (d) => {
      b += d;
    });
    return q.on("end", () => {
      for (const l of listeners) l.write(`data: ${b}\n\n`);
      r.end();
    });
  }
  r.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(q.url === "/touch" ? TOUCH : CHAT);
});
await new Promise((r) => web.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${web.address().port}`;

async function client(...args) {
  const child = spawn(process.execPath, [cli, "--headless", "--isolated", ...args], {
    cwd,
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
      wait.get(m.id)?.(m.result ?? m.error);
    }
  });
  const send = (o) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...o })}\n`);
  const req = (method, params) =>
    new Promise((done) => {
      wait.set(++id, done);
      send({ id, method, params });
      setTimeout(() => done({ content: [{ text: "時間切れ" }] }), 15_000);
    });
  await req("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "t21", version: "0" },
  });
  send({ method: "notifications/initialized" });
  const call = async (name, a = {}) => {
    const r = await req("tools/call", { name: `browser_${name}`, arguments: a });
    return (r.content ?? [{ text: JSON.stringify(r) }]).map((c) => c.text ?? `<${c.type}>`).join("\n");
  };
  const value = async (fn) =>
    /### Result\n([\s\S]*?)(\n###|$)/.exec(await call("evaluate", { function: fn }))?.[1]?.trim() ?? "（値なし）";
  return { call, value, stop: () => child.kill() };
}
const say = (k, v) => console.log(k, typeof v === "string" ? v.slice(0, 500) : JSON.stringify(v));

async function people() {
  const c = await client();
  await c.call("navigate", { url: `${url}/` });
  await c.call("tabs", { action: "new", url: `${url}/`, isolatedContext: "b" });
  const me = "() => localStorage.me";
  const list = "() => [...document.querySelectorAll('li')].map(x => x.textContent)";
  const at = (index) => c.call("tabs", { action: "select", index });
  const b = await c.value(me);
  const talk = async (text) => {
    await c.call("type", { target: "#t", text });
    await c.call("click", { target: "#s" });
  };
  await talk("Bから");
  await at(0);
  const a = await c.value(me);
  say("2人：別の人として開けたか", { a, b, 別: a !== b });
  say("2人：B から A に届いたか", await c.value(list));
  await talk("Aから");
  const behind = "() => new Promise(r => { const n = frames; setTimeout(() => r(frames - n), 1000) })";
  say("2人：手前の画面の1秒の描画", await c.value(behind));
  await c.value("() => { window.__n = frames; window.__t = Date.now(); }");
  await at(1);
  say("2人：A から B に届いたか", await c.value(list));
  await new Promise((r) => setTimeout(r, 1500));
  await at(0);
  say(
    "2人：裏に回した画面の描画（1秒あたり）",
    await c.value("() => Math.round((frames - __n) / (Date.now() - __t) * 1000)"),
  );
  await at(1);
  await c.call("navigate", { url: `${url}/` });
  say("2人：B を開き直しても同じ人か", String((await c.value(me)) === b));
  c.stop();
}
const SWIPE = `async () => { const wait = ms => new Promise(r => setTimeout(r, ms)); const el = document.getElementById("p");
  const fire = (k, x) => { const t = new Touch({ identifier: 1, target: el, clientX: x, clientY: 100 });
    el.dispatchEvent(new PointerEvent("pointer" + { start: "down", move: "move", end: "up" }[k], { pointerType: "touch", clientX: x, clientY: 100, bubbles: true }));
    el.dispatchEvent(new TouchEvent("touch" + k, { touches: k === "end" ? [] : [t], changedTouches: [t], bubbles: true, cancelable: true })); };
  fire("start", 50); for (const x of [100, 150, 200]) { await wait(50); fire("move", x); } fire("end", 200); return log; }`;
async function touch(label, ...args) {
  const c = await client(...args);
  await c.call("navigate", { url: `${url}/touch` });
  say(
    `${label}：画面の幅と触れる点の数`,
    await c.value("() => [innerWidth, navigator.maxTouchPoints, 'ontouchstart' in window]"),
  );
  await c.call("click", { target: "#p" });
  say(`${label}：browser_click で届いたもの`, await c.value("() => { const x = log; log = []; return x; }"));
  say(`${label}：作った指の操作で届いたもの`, await c.value(SWIPE));
  c.stop();
}
async function file() {
  const c = await client();
  const f = `file://${join(cwd, "file.html")}`;
  say("file：そのまま", (await c.call("navigate", { url: f })).split("\n").slice(0, 3).join(" "));
  c.stop();
}
await Promise.all([people(), touch("指（ふつう）"), touch("指（--mobile）", "--mobile"), file()]);
process.exit(0);

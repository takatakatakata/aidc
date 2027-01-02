// M27 段階E：「ブラウザでの確認」を外したあと、Godot の Web 版の操作を、公式のプラグインの道具だけで確かめられるか。AI は使わない。
// browser_evaluate で作ったマウスのドラッグと指のなぞりが、くらげのゲーム（床の上のくらげを動かす）に届くかを、画像で見る。
// 前もって、ゲームの Web 版の写し（試験の細工の1文を外したもの）を spikes/m27/out/t22/web に置く。約30秒。
//   node spikes/m27/t22-godot-input.mjs
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const out = join(import.meta.dirname, "out", "t22");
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
const web = spawn("python3", ["-m", "http.server", "4822", "--bind", "127.0.0.1", "-d", join(out, "web")], {
  stdio: "ignore",
});
const child = spawn(process.execPath, [cli, "--headless", "--isolated", "--output-dir", out], {
  cwd: out,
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
    setTimeout(() => done({ content: [{ text: "時間切れ" }] }), 20_000);
  });
const call = async (name, a = {}) =>
  ((await req("tools/call", { name: `browser_${name}`, arguments: a })).content ?? [])
    .map((c) => c.text ?? "")
    .join("\n");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = (name) => call("take_screenshot", { filename: `${name}.png` });

// 押したまま点をたどって離す。hold は、離す前に止めておく時間
const DRAG = (kind, from, to) => `async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms)); const c = document.querySelector("canvas");
  const [x0, y0] = ${JSON.stringify(from)}, [x1, y1] = ${JSON.stringify(to)}; let px = x0, py = y0;
  const mouse = (k, x, y) => (k === "pointermove" ? window : c).dispatchEvent(new (k === "pointermove" ? PointerEvent : MouseEvent)(k, { clientX: x, clientY: y, movementX: x - px, movementY: y - py, button: k === "pointermove" ? -1 : 0, buttons: k === "mouseup" ? 0 : 1, pointerType: "mouse", pressure: 0.5, isPrimary: true, bubbles: true, cancelable: true }));
  const finger = (k, x, y) => { const t = new Touch({ identifier: 1, target: c, clientX: x, clientY: y }); c.dispatchEvent(new TouchEvent(k, { touches: k === "touchend" ? [] : [t], targetTouches: k === "touchend" ? [] : [t], changedTouches: [t], bubbles: true, cancelable: true })); };
  const fire = ${kind === "mouse" ? "mouse" : "finger"}; const names = ${JSON.stringify(kind === "mouse" ? ["mousedown", "pointermove", "mouseup"] : ["touchstart", "touchmove", "touchend"])};
  fire(names[0], x0, y0);
  for (let i = 1; i <= 20; i++) { const x = x0 + (x1 - x0) * i / 20, y = y0 + (y1 - y0) * i / 20; await wait(16); fire(names[1], x, y); px = x; py = y; }
  await wait(600); fire(names[2], x1, y1); return "ok"; }`;

await req("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t22", version: "0" } });
send({ method: "notifications/initialized" });
await sleep(500);
await call("resize", { width: 800, height: 600 });
await call("navigate", { url: "http://127.0.0.1:4822/" });
await sleep(5000);
await shot("1-start");
// 画面の中の場所を押すのも、作った出来事で行う（browser_click は部品の真ん中しか押せない）
await call("evaluate", { function: DRAG("mouse", [620, 396], [620, 396]) });
await sleep(700);
await shot("2-after-press");
console.log("mouse", (await call("evaluate", { function: DRAG("mouse", [300, 400], [420, 400]) })).slice(0, 60));
await sleep(900);
await shot("3-mouse-right");
await sleep(600);
await shot("4-mouse-still");
console.log("touch", (await call("evaluate", { function: DRAG("touch", [500, 400], [380, 400]) })).slice(0, 60));
await sleep(900);
await shot("5-touch-left");
console.log((await call("console_messages", { level: "error" })).slice(0, 400));
child.kill();
web.kill();

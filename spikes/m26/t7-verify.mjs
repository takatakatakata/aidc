// M26：社員が直した○×ゲーム（out/t8/app）を、社員の試験とは別の方法で確かめる。Cloudflare にはつながない。AI は使わない。
// 相手の電波が切れた状態は、間に置いた中継で、接続を閉じずに両方向のデータだけを止めて作る。
//   node spikes/m26/t7-verify.mjs
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { connect, createServer } from "node:net";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const app = join(import.meta.dirname, "out", "t8", "app");
const out = join(import.meta.dirname, "out", "t7");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const { chromium } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const ok = (what, v) => {
  if (!v) failed++;
  console.log(v ? "できた：" : "できない：", what);
};
const until = async (what, f, ms = 10_000) => {
  const t = Date.now();
  while (Date.now() - t < ms) {
    if (await Promise.resolve(f()).catch(() => false))
      return ok(`${what}（${((Date.now() - t) / 1000).toFixed(1)}秒）`, true);
    await sleep(50);
  }
  ok(`${what}（${ms / 1000}秒待った）`, false);
};

const servers = [];
const start = async (cwd, port, env = {}) => {
  const s = spawn("npm", ["run", "dev"], {
    cwd,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, PORT: String(port), STATE_DIR: join(out, `state-${port}`), NO_COLOR: "1", ...env },
  });
  s.log = "";
  for (const o of [s.stdout, s.stderr]) o.on("data", (d) => (s.log += d));
  servers.push(s);
  for (let i = 0; i < 150; i++) {
    if (
      await fetch(`http://127.0.0.1:${port}/`).then(
        (r) => r.ok,
        () => false,
      )
    )
      return;
    await sleep(200);
  }
  throw new Error(`起動しない ${s.log.slice(-800)}`);
};
const P = 8811;
const BASE = `http://127.0.0.1:${P}`;

// 中継：止めると、つながったまま何も流さない。戻しても、止めた接続は止まったまま
let frozen = false;
const pipes = new Set();
const relay = createServer((c) => {
  const s = connect(P, "127.0.0.1");
  const p = { c, s, dead: frozen };
  pipes.add(p);
  c.on("data", (d) => p.dead || s.write(d));
  s.on("data", (d) => p.dead || c.write(d));
  for (const x of [c, s]) {
    x.on("error", () => {});
    x.on("close", () => {
      if (!p.dead) (x === c ? s : c).destroy();
    });
  }
});
await new Promise((r) => relay.listen(8812, "127.0.0.1", r));
const freeze = () => {
  frozen = true;
  for (const p of pipes) p.dead = true;
};

const keyOf = (code) => createHash("sha256").update(code.replaceAll("-", "")).digest("hex");
const create = (base, ip) =>
  fetch(`${base}/api/rooms`, { method: "POST", headers: { origin: base, "cf-connecting-ip": ip } });
/** 何が来ても返事をしない接続 */
const dial = (base, code, ip, token) =>
  new Promise((done) => {
    const ws = new WebSocket(`${base.replace("http", "ws")}/ws?r=${keyOf(code)}`, {
      headers: { origin: base, "cf-connecting-ip": ip },
    });
    ws.onopen = () => {
      if (token) ws.send(JSON.stringify({ type: "join", code, token }));
      setTimeout(() => done(ws), 150);
    };
    ws.onclose = (e) => (ws.why = e.code);
    ws.onerror = () => done(ws);
  });

const browser = await chromium.launch({ channel: "chrome" });
const open = async (ip, url) => {
  const c = await browser.newContext({
    viewport: { width: 390, height: 780 },
    extraHTTPHeaders: { "CF-Connecting-IP": ip },
  });
  const p = await c.newPage();
  await p.goto(url);
  return p;
};
const text = (p) => p.locator("main").innerText();
const cell = (p, i) => p.locator(".cell").nth(i);
const pair = async (base2, ip) => {
  const a = await open(ip, BASE);
  await a.getByRole("button", { name: "部屋を作る" }).click();
  await a.locator("#invite").waitFor();
  const code = await a.locator("#code").innerText();
  const b = await open(`${ip}9`, `${base2}/#room=${code}`);
  await until("2人がそろう", async () => (await text(a)).includes("の番です") && (await text(b)).includes("の番です"));
  return [a, b, code];
};

async function silent() {
  const [a, b] = await pair("http://127.0.0.1:8812", "10.0.0.1");
  await cell(a, 4).click();
  await until("中継ごしの相手に手が届く", async () => (await cell(b, 4).innerText()) === "○");
  freeze();
  await until(
    "電波が切れた相手に30秒以内に気づく",
    async () => (await text(a)).includes("相手の接続が切れています"),
    30_000,
  );
  await a.screenshot({ path: join(out, "silent.png") });
  await until("切れた側は「再接続中」と出る", async () => (await text(b)).includes("再接続中"));
  frozen = false;
  await until("電波が戻ると、切れた表示が消える", async () => !(await text(a)).includes("切れています"), 20_000);
  await cell(b, 0).click();
  await until("戻った人が続きを打てる", async () => (await cell(a, 0).innerText()) === "×");
}
async function quiet() {
  const [a, b] = await pair(BASE, "10.0.0.2");
  let wrong = 0;
  for (const t = Date.now(); Date.now() - t < 40_000; await sleep(200))
    if (/切れています|再接続中/.test(`${await text(a)}${await text(b)}`)) wrong++;
  ok("何もしないで40秒置いても、切れたと誤らない", wrong === 0);
}
async function limits() {
  // 作る回数
  const c = await open("10.0.0.3", BASE);
  for (let i = 0; i < 10; i++) await create(BASE, "10.0.0.3");
  await c.getByRole("button", { name: "部屋を作る" }).click();
  await until("11回目は、理由と待つ時間が出る", async () => /10分に10回まで.*10分ほど待って/.test(await text(c)));
  await c.screenshot({ path: join(out, "rate.png") });
  ok("別の接続元は作れる", (await create(BASE, "10.0.0.4")).ok);
  // 同時の接続
  const { code } = await (await create(BASE, "10.0.0.5")).json();
  const many = await Promise.all(Array.from({ length: 20 }, () => dial(BASE, code, "10.0.0.5")));
  ok(
    "20本つなげる",
    many.every((w) => w.readyState === 1 && !w.why),
  );
  const d = await open("10.0.0.5", `${BASE}/#room=${code}`);
  await until("21本目は、理由とすることが出る", async () => (await text(d)).includes("接続が多すぎます"));
  await d.screenshot({ path: join(out, "many.png") });
  for (const w of many) w.close();
  await sleep(500);
  await d.getByRole("button", { name: "もう一度つなぐ" }).click();
  await until("閉じたあとは入れる", async () => (await text(d)).includes("相手を待っています"));
}
/** 時間を縮めた写しで見る：2人とも黙って消えた部屋と、1か所だけで部屋を埋められるか */
async function short() {
  const copy = join(out, "copy");
  execFileSync("/bin/cp", ["-Rc", app, copy]);
  const base = "http://127.0.0.1:8813";
  await start(copy, 8813, { ROOM_IDLE_MS: "30000", CREATE_WINDOW_MS: "30000" });
  // 本来は部屋が残る時間も回数の幅も10分。ここでは両方を30秒にする（初めの「1分に10回」は幅を3秒にすると、100部屋まで埋まった）
  let made = 0;
  let full = false;
  for (const t = Date.now(); Date.now() - t < 29_000 && !full; ) {
    const r = await create(base, "10.0.0.6");
    if (r.ok) made++;
    full = r.status === 503;
    if (r.status === 429) await sleep(200);
    await r.text();
  }
  console.log(`わかったこと： 1か所だけで ${made}部屋を作り、全体の上限に${full ? "達した" : "達しなかった"}`);
  ok("1か所だけでは、全体の部屋を埋められない", !full && made < 60);
  ok("そのとき、ほかの人が部屋を作れる", (await create(base, "10.0.0.7")).ok);
}
async function vanish() {
  const copy = join(out, "copy2");
  execFileSync("/bin/cp", ["-Rc", app, copy]);
  const base = "http://127.0.0.1:8814";
  await start(copy, 8814, { ROOM_IDLE_MS: "5000" });
  const { code } = await (await create(base, "10.0.0.8")).json();
  const two = [];
  for (let i = 0; i < 2; i++) two.push(await dial(base, code, "10.0.0.8", randomBytes(16).toString("hex")));
  await until("2人とも黙って消えた接続を、サーバーが切る", () => two.every((w) => w.why), 40_000);
  await sleep(7000);
  const late = await dial(base, code, "10.0.0.8", randomBytes(16).toString("hex"));
  await sleep(300);
  ok("その部屋は消えている", late.why === 4004);
}
try {
  await start(app, P);
  await Promise.all([silent(), quiet(), limits(), short(), vanish()]);
} catch (e) {
  failed++;
  console.log(e);
} finally {
  await browser.close();
  for (const s of servers)
    for (const sig of ["SIGTERM", "SIGKILL"]) {
      try {
        process.kill(-s.pid, sig);
      } catch {}
      await sleep(700);
    }
  for (const d of ["copy", "copy2"]) rmSync(join(out, d), { recursive: true, force: true });
}
console.log(failed ? `できないものが${failed}件` : "すべてできた");
process.exit(failed ? 1 : 0);

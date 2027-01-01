// M26 段階B の1：Cloudflare 版の○×ゲームを、この Mac の中だけで動かして対戦する。登録・ログイン・AIは使わない。
//   node spikes/m26/t1-local.mjs     （先に spikes/m26/ox で npm ci）
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const app = join(import.meta.dirname, "ox");
const out = join(import.meta.dirname, "out", "t1");
mkdirSync(out, { recursive: true });
const { chromium } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const PORT = 8791;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const ok = (what, v) => {
  if (!v) failed++;
  console.log(v ? "できた：" : "できない：", what);
};
const until = async (what, f, ms = 15_000) => {
  const t = Date.now();
  while (Date.now() - t < ms) {
    if (await Promise.resolve(f()).catch(() => false)) return ok(`${what}（${Date.now() - t}ms）`, true);
    await sleep(25);
  }
  ok(what, false);
};

let server;
const start = async () => {
  server = spawn(join(app, "node_modules/.bin/cf"), ["dev", "--port", String(PORT), "--host", "127.0.0.1"], {
    cwd: app,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, CI: "1", NO_COLOR: "1", DO_NOT_TRACK: "1", CF_SEND_TELEMETRY: "false" },
  });
  server.log = "";
  for (const s of [server.stdout, server.stderr]) s.on("data", (d) => (server.log += d));
  await until("サーバーが起きる", async () => (await fetch(`${BASE}/version`)).ok, 30_000);
};
const stop = async () => {
  const over = new Promise((r) => server.once("exit", r));
  process.kill(-server.pid, "SIGTERM");
  await Promise.race([over, sleep(5000)]);
  try {
    process.kill(-server.pid, "SIGKILL");
  } catch {}
};
/** 画面を使わずにつなぐ。つながらなければ error */
const dial = (path, origin = BASE) =>
  new Promise((done) => {
    const got = [];
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}${path}`, { headers: origin ? { origin } : {} });
    ws.onopen = () => done({ ws, got });
    ws.onerror = () => done({ error: true });
    ws.onmessage = (e) => got.push(e.data);
    ws.onclose = (e) => got.push(`close ${e.code}`);
  });
const join2 = (w, id = randomBytes(16).toString("hex")) => w.ws.send(JSON.stringify({ type: "join", id }));

rmSync(join(app, ".cloudflare", "state"), { recursive: true, force: true });
const browser = await chromium.launch({ channel: "chrome" }).catch(() => chromium.launch());
try {
  await start();
  ok("版が分かる", (await (await fetch(`${BASE}/version`)).json()).version === "0.1.0");

  const a = await (await browser.newContext({ viewport: { width: 390, height: 760 } })).newPage();
  const b = await (await browser.newContext({ viewport: { width: 1000, height: 760 } })).newPage();
  await a.goto(BASE);
  await a.getByRole("button", { name: "部屋を作る" }).click();
  const says = (p, t) => async () => (await p.locator("#status").textContent({ timeout: 500 })) === t;
  await until("部屋を作ると、相手を待つ", says(a, "相手を待っています"));
  const code = new URL(a.url()).hash.slice(1);
  await b.goto(BASE);
  await b.getByLabel("部屋の番号").fill(code);
  await b.getByRole("button", { name: "入る" }).click();
  await until("番号を入れると、2人がそろう", says(a, "あなたの番"));
  const cell = (p, i) => p.locator(".cell").nth(i);
  const filled = (p, i) => async () => /filled/.test(await cell(p, i).getAttribute("class"));
  for (const [k, i] of [0, 3, 1].entries()) {
    await cell(k % 2 ? b : a, i).click();
    await until(`${i + 1}番に置くと、相手に出る`, filled(k % 2 ? a : b, i));
  }

  const third = await dial(`/ws/${code}`);
  join2(third);
  await until("3人目は満員になる", () => third.got.includes('{"type":"full"}') && third.got.includes("close 4002"));
  const other = await dial(`/ws/${"z".repeat(16)}`);
  join2(other);
  await until("別の部屋は、別の対戦になる", () => other.got.some((m) => m.includes('"opponent":"none"')));
  other.ws.send("x".repeat(2000));
  await until("大きすぎる文で切る", () => other.got.includes("close 1009"));
  const fast = await dial(`/ws/${"y".repeat(16)}`);
  for (let i = 0; i < 12; i++) fast.ws.send("{}");
  await until("送りすぎで切る", () => fast.got.includes("close 1008"));
  ok("ほかのサイトからはつながらない", (await dial(`/ws/${code}`, "https://example.com")).error);
  ok("送り元が分からなければつながらない", (await dial(`/ws/${code}`, null)).error);
  ok("番号の形が違えばつながらない", (await dial("/ws/abc")).error);

  await stop();
  await until(
    "止めると、つなぎ直しになる",
    async () => (await a.locator("#note").textContent()) === "つなぎ直しています",
  );
  await start();
  await until("起動し直すと、盤面が残っている", async () => (await filled(b, 1)()) && (await says(b, "あなたの番")()));
  await cell(b, 4).click();
  await until("続きを置ける", filled(a, 4));
  await cell(a, 2).click();
  await until("勝ちになる", says(a, "あなたの勝ち"));
  await until("相手は負けになる", says(b, "あなたの負け"));
  await a.screenshot({ path: join(out, "phone.png") });
  await b.screenshot({ path: join(out, "pc.png") });
  await b.close();
  await until(
    "相手が閉じると分かる",
    async () => (await a.locator("#note").textContent()) === "相手の接続を待っています",
  );
  // 網が切れたときなど、何も言わずにいなくなった相手（ping を送らない）
  const mute = await dial(`/ws/${"m".repeat(16)}`);
  join2(mute);
  await until("黙って切れた相手に気づく", () => mute.got.includes("close 1001"), 30_000);
  const lobby = await (await browser.newContext({ viewport: { width: 390, height: 760 } })).newPage();
  await lobby.goto(BASE);
  await lobby.screenshot({ path: join(out, "lobby.png") });
} finally {
  await browser.close();
  await stop().catch(() => {});
  if (failed) console.log(server.log.slice(-3000));
}
console.log(failed ? `${failed}件できなかった` : "すべてできた");
process.exit(failed ? 1 : 0);

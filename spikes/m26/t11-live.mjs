// M26 段階D：Cloudflare の試す場所に公開した○×ゲームを、2人分の画面で確かめる。AI は使わない。住所は記録に残さないよう、引数で渡す。
//   node spikes/m26/t11-live.mjs play  <https://…>   対戦・もう一度・3人目・よそのサイト・電波が切れた相手・40秒の無操作（約45秒）
//   node spikes/m26/t11-live.mjs limit <https://…>   接続元を偽れないこと・1か所の上限・回数が残ること（約4分。終わって10分たつまで、同じ場所から部屋を作れない）
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import { join } from "node:path";

//   node spikes/m26/t11-live.mjs switch <https://…> <第2版が出ているか yes|no>   対戦の途中で版が切り替わるのを待ち、続きを遊べるか
const [mode, url, want] = process.argv.slice(2);
const BASE = new URL(url).origin;
const root = join(import.meta.dirname, "..", "..");
const out = join(import.meta.dirname, "out", "t11");
mkdirSync(out, { recursive: true });
const { chromium } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const ok = (what, v) => {
  if (!v) failed++;
  console.log(v ? "できた：" : "できない：", what);
};
const until = async (what, f, ms = 15_000) => {
  const t = Date.now();
  while (Date.now() - t < ms) {
    if (await Promise.resolve(f()).catch(() => false))
      return ok(`${what}（${((Date.now() - t) / 1000).toFixed(2)}秒）`, true);
    await sleep(20);
  }
  ok(`${what}（${ms / 1000}秒待った）`, false);
};
const create = (headers = {}) => fetch(`${BASE}/api/rooms`, { method: "POST", headers: { origin: BASE, ...headers } });

// 中継：止めると、つながったまま何も流さない。戻しても、止めた接続は止まったまま
let frozen = false;
const pipes = new Set();
const relay = createServer();
relay.on("connect", (req, c) => {
  const [host, port] = req.url.split(":");
  const s = connect(Number(port), host, () => c.write("HTTP/1.1 200 OK\r\n\r\n"));
  const p = { dead: frozen };
  pipes.add(p);
  c.on("data", (d) => p.dead || s.write(d));
  s.on("data", (d) => p.dead || c.write(d));
  for (const [x, y] of [
    [c, s],
    [s, c],
  ]) {
    x.on("error", () => {});
    x.on("close", () => p.dead || y.destroy());
  }
});
await new Promise((r) => relay.listen(0, "127.0.0.1", r));

async function play(only) {
  const browser = await chromium.launch({ channel: "chrome" });
  const open = async (address, proxy) => {
    const c = await browser.newContext({
      viewport: { width: 390, height: 780 },
      ...(proxy && { proxy: { server: `http://127.0.0.1:${relay.address().port}` } }),
    });
    const p = await c.newPage();
    await p.goto(address);
    return p;
  };
  const text = (p) => p.locator("main").innerText();
  const cell = (p, i) => p.locator(".cell").nth(i);
  const put = async (who, other, i, mark, what) => {
    await cell(who, i).click();
    await until(what ?? `${i}に${mark}が届く`, async () => (await cell(other, i).innerText()) === mark);
  };
  const pair = async (proxy) => {
    const a = await open(BASE);
    await a.getByRole("button", { name: "部屋を作る" }).click();
    await a.locator("#invite").waitFor();
    const link = await a.locator("#invite-url").inputValue();
    const b = await open(link, proxy);
    await until(
      "2人がそろう",
      async () => (await text(a)).includes("の番です") && (await text(b)).includes("の番です"),
    );
    return [a, b, link];
  };
  const match = async () => {
    const [a, b, link] = await pair();
    const c = await open(link);
    await until("3人目は入れない", async () => (await text(c)).includes("満員"));
    for (const [n, i] of [0, 3, 1, 4, 2].entries()) await put(n % 2 ? b : a, n % 2 ? a : b, i, n % 2 ? "×" : "○");
    await until(
      "勝ち負けが出る",
      async () => (await text(a)).includes("あなたの勝ち") && (await text(b)).includes("あなたの負け"),
    );
    await a.screenshot({ path: join(out, "win.png") });
    for (const p of [a, b])
      await p
        .getByRole("button", { name: "もう一度" })
        .click()
        .catch(() => {});
    await until(
      "もう一度遊べる",
      async () => (await text(a)).includes("の番です") && (await cell(b, 0).innerText()) === "",
    );
  };
  const silent = async () => {
    const [a, b] = await pair(true);
    await put(a, b, 4, "○", "中継ごしの相手に手が届く");
    frozen = true;
    for (const p of pipes) p.dead = true;
    await until(
      "電波が切れた相手に30秒以内に気づく",
      async () => (await text(a)).includes("相手の接続が切れています"),
      30_000,
    );
    await until("切れた側は「再接続中」と出る", async () => (await text(b)).includes("再接続中"));
    frozen = false;
    await until("電波が戻ると、切れた表示が消える", async () => !(await text(a)).includes("切れています"), 25_000);
    await put(b, a, 0, "×", "戻った人が続きを打てる");
  };
  const quiet = async () => {
    const [a, b] = await pair();
    let wrong = 0;
    for (const t = Date.now(); Date.now() - t < 40_000; await sleep(200))
      if (/切れています|再接続中/.test(`${await text(a)}${await text(b)}`)) wrong++;
    ok("何もしないで40秒置いても、切れたと誤らない", wrong === 0);
  };
  const other = async () => {
    const top = await fetch(BASE);
    // 試す場所にだけ、Cloudflare が自動で付ける
    const noindex = (top.headers.get("x-robots-tag") ?? "").includes("noindex");
    console.log(`わかったこと： 検索に出さない設定は${noindex ? "付いている" : "付いていない"}`);
    const r = await create({ origin: "https://example.com" });
    ok(`よそのサイトのページからは部屋を作れない（${r.status}）`, r.status === 403);
  };
  /** 版が切り替わるまで対戦を続け、切れた時間と、盤面が残るかを見る */
  const change = async () => {
    const shown = async () =>
      (await (await fetch(`${BASE}/?t=${Date.now()}`)).text()).includes("第2版") === (want === "yes");
    ok("始めは、まだ切り替わっていない", !(await shown()));
    const [a, b] = await pair();
    await put(a, b, 4, "○");
    await put(b, a, 0, "×");
    console.log("対戦中で待つ");
    let down = 0;
    let t = 0;
    let flip = 0;
    const from = Date.now();
    while (Date.now() - from < 420_000 && !(flip && Date.now() - flip > 25_000)) {
      const cut = /再接続中|切れています/.test(`${await text(a)}${await text(b)}`);
      if (cut && !t) t = Date.now();
      if (!cut && t) {
        down = Math.max(down, Date.now() - t);
        t = 0;
      }
      if (!flip && (await shown().catch(() => false))) flip = Date.now();
      await sleep(flip ? 50 : 400);
    }
    ok("版が切り替わった", flip);
    console.log(`わかったこと： 対戦中の画面が切れていた時間は、長くて${(down / 1000).toFixed(1)}秒`);
    ok(
      "切り替わったあと、盤面が残っている",
      (await cell(a, 4).innerText()) === "○" && (await cell(b, 0).innerText()) === "×",
    );
    await put(a, b, 1, "○", "切り替わったあとも続きを打てる");
    const c = await open(BASE);
    ok(
      "最初の画面の「第2版」の表示が、切り替えたとおり",
      (await c.locator("body").innerText()).includes("第2版") === (want === "yes"),
    );
    await c.screenshot({ path: join(out, `first-${want}.png`) });
  };
  await (only ? change() : Promise.all([match(), silent(), quiet(), other()])).finally(() => browser.close());
}

async function limit() {
  // アプリが見る CF-Connecting-IP を付けた通信は、Cloudflare の入口が断り、アプリまで届かない
  const edge = await fetch(BASE, { headers: { "cf-connecting-ip": "203.0.113.1" } });
  ok(`CF-Connecting-IP を偽った通信は、Cloudflare が断る（${edge.status}）`, edge.status === 403);
  // ほかの、接続元を伝えるヘッダーを毎回変える
  const fake = (n) => {
    const ip = `203.0.113.${n}`;
    return { "x-forwarded-for": ip, "x-real-ip": ip, "true-client-ip": ip, forwarded: `for=${ip}` };
  };
  const codes = [];
  let last;
  for (let n = 1; n <= 12; n++) {
    last = await create(fake(n));
    if (!last.ok) break;
    codes.push((await last.json()).code);
  }
  ok(
    `接続元を毎回偽っても、10分に10回を超えて作れない（ここでは${codes.length}回で${last.status}）`,
    codes.length > 0 && codes.length <= 10 && last.status === 429,
  );
  if (!codes.length) return;
  const key = createHash("sha256").update(codes[0].replaceAll("-", "")).digest("hex");
  const dial = (n) =>
    new Promise((done) => {
      const ws = new WebSocket(`${BASE.replace("http", "ws")}/ws?r=${key}`, { headers: { origin: BASE, ...fake(n) } });
      ws.onopen = () => setTimeout(() => done(ws), 1500);
      ws.onclose = (e) => (ws.why = e.code);
      ws.onerror = () => done(ws);
    });
  const many = await Promise.all(Array.from({ length: 21 }, (_, n) => dial(n + 20)));
  const open = many.filter((w) => w.readyState === 1).length;
  ok(
    `接続元を偽っても、同時につなげるのは20本まで（開いた ${open}、断られた番号 ${many.filter((w) => w.why).map((w) => w.why)}）`,
    open === 20,
  );
  for (const w of many) w.close();
  await sleep(210_000);
  const again = await create();
  ok(`3分半なにもしなくても、作った回数が残る（${again.status}）`, again.status === 429);
}
await (mode === "limit" ? limit() : play(mode === "switch")).catch((e) => {
  failed++;
  console.log(String(e).replaceAll(BASE, "<住所>").slice(0, 600));
});
relay.closeAllConnections();
relay.close();
console.log(failed ? `できないものが${failed}件` : "すべてできた");
process.exit(failed ? 1 : 0);

// M27 段階D（スマホから開く）：Tailscale の serve だけで、手元のアプリをほかの端末に見せられるか。AI は使わない。
// AIDC と同じ名前の住所で開く形（https）と、番地で開く形（tcp）を比べ、AIDC のクッキーが社員のサーバーに届くかを見る。
// 中継は前で動かし、終わると消える。443 番（いま使っている AIDC）には触らない。クッキーは偽物を使う。
//   node spikes/m27/t13-phone.mjs
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { join } from "node:path";

const { chromium } = await import(join(import.meta.dirname, "../../node_modules/@playwright/test/index.mjs"));
const cli = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
const env = { ...process.env, TAILSCALE_BE_CLI: "1" };
const ts = (...a) => execFileSync(cli, a, { env, encoding: "utf8" });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const conf = () => JSON.stringify(JSON.parse(ts("serve", "status", "--json") || "{}"));
const host = JSON.parse(ts("status", "--json")).Self.DNSName.replace(/\.$/, "");
const ip = ts("ip", "-4").trim();
const hide = (s) => String(s).replaceAll(host, "<この Mac の名前>").replaceAll(ip, "<この Mac の番地>");
const before = conf();

const seen = [];
const app = createServer((req, res) => {
  if (req.url === "/" || req.url === "/say")
    seen.push({ url: req.url, host: req.headers.host, cookie: req.headers.cookie ?? null });
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.end(`<h1>見本</h1><p id="s">${globalThis.isSecureContext ?? ""}</p>`);
});
app.on("upgrade", (_q, s) =>
  s.end("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n"),
);
await new Promise((r) => app.listen(0, "127.0.0.1", r));
const port = app.address().port;

const ways = [
  { name: "名前で開く（https）", args: ["--https=8445", `http://127.0.0.1:${port}`], url: `https://${host}:8445/` },
  { name: "番地で開く（tcp）", args: ["--tcp=8446", `tcp://127.0.0.1:${port}`], url: `http://${ip}:8446/` },
];
const browser = await chromium.launch({ channel: "chrome" });
for (const w of ways) {
  const p = spawn(cli, ["serve", ...w.args], { env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  for (const s of [p.stdout, p.stderr]) s.on("data", (d) => (out += d));
  await wait(2500);
  const ctx = await browser.newContext();
  await ctx.addCookies([
    { name: "aidc_fake", value: "secret", domain: host, path: "/", secure: true, httpOnly: true, sameSite: "Strict" },
  ]);
  const page = await ctx.newPage();
  seen.length = 0;
  let result;
  try {
    await page.goto(w.url, { timeout: 12_000 });
    const info = await page.evaluate(async () => ({
      title: document.querySelector("h1").textContent,
      secure: isSecureContext,
      post: (await fetch("/say", { method: "POST", body: "a" })).status,
    }));
    result = { ...info, seen: [...seen] };
  } catch (e) {
    result = { error: e.message.split("\n")[0] };
  }
  console.log(hide(JSON.stringify({ way: w.name, result, serve: out.trim().slice(0, 500) }, null, 1)));
  await ctx.close();
  p.kill("SIGINT");
  await Promise.race([new Promise((r) => p.once("close", r)), wait(4000)]);
}
await browser.close();
app.close();
await wait(500);
console.log("中継の設定は元のまま：", conf() === before);

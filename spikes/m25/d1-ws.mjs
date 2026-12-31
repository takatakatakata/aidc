// M25 段階D の技術検証（D1）：スマホの枠（だれでもない接続元）と Tailscale の中継を通して、アプリ自身のサーバーへの WebSocket がつながるか。
// あわせて、送り元・クッキー・端末の番地がサーバーにどう見えるか、ほかの口へはつながらないか、枠の名前が読み直しで残るかを見る
//   node spikes/m25/d1-ws.mjs            … 住所を out/d1-url.txt に書いて待つ。iOS シミュレーターの Safari で開くと、結果を out/d1.json に書いて終わる
// 中継は前で動かし、終わると消える。空いている番号だけを使い、AIDC の中継（443）には触れない
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const { WebSocketServer } = createRequire(import.meta.url)(process.env.WS_DIR);
const TS = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
const env = { ...process.env, TAILSCALE_BE_CLI: "1" };
const ts = (...a) => JSON.parse(execFileSync(TS, a, { env, maxBuffer: 1e8 }).toString() || "{}");
const host = ts("status", "--json").Self.DNSName.replace(/\.$/, "");
const { usedPorts } = await import(join(root, "packages/service/src/tailscale.ts"));
const used = usedPorts(ts("serve", "status", "--json"));
const [aidc, app, other] = [8443, 8444, 8445, 8446].filter((p) => !used.has(p));
if (!other) throw new Error("空いている番号が足りません");
const at = (p) => `https://${host}:${p}`;
const out = join(import.meta.dirname, "out");
mkdirSync(out, { recursive: true });

const result = { ups: [], pages: {} };
const relays = [];
const listen = (name, port, fn) =>
  new Promise((ok, ng) => {
    const s = createServer(fn);
    const wss = new WebSocketServer({ server: s });
    wss.on("connection", (ws, q) => {
      const h = q.headers;
      result.ups.push({
        口: name,
        道: q.url,
        origin: String(h.origin).replaceAll(host, "<host>"),
        host: String(h.host).replaceAll(host, "<host>"),
        cookie: Boolean(h.cookie?.includes("d1_device")),
        番地: /^(100\.|fd7a:)/.test(h["x-forwarded-for"] ?? "") ? "Tailscale の番地" : (h["x-forwarded-for"] ?? "なし"),
        fetch: Object.keys(h).filter((k) => k.startsWith("sec-fetch")),
      });
      ws.on("message", (m) => ws.send(`返事:${m}`));
    });
    s.listen(0, "127.0.0.1", () => {
      // 同時に始めると設定がぶつかって失敗するので、始まったのを見てから次へ進む
      const r = spawn(TS, ["serve", `--https=${port}`, `http://127.0.0.1:${s.address().port}`], { env });
      relays.push(r);
      let text = "";
      const read = (d) => {
        text += d;
        if (text.includes(`:${port}`)) ok();
      };
      r.stdout.on("data", read);
      r.stderr.on("data", read);
      r.on("exit", (c) => c && ng(new Error(text)));
    });
  });
const csp = (ws) =>
  [
    "sandbox allow-scripts allow-forms",
    `default-src ${at(app)} data: blob: 'unsafe-inline' 'unsafe-eval'`,
    ...(ws ? [`connect-src ${at(app)} wss://${host}:${app} data: blob:`] : []),
    `frame-ancestors ${at(aidc)}`,
  ].join("; ");
const APP = `<!doctype html><meta charset=utf-8><body>枠の中<script>
const go = (url) => new Promise((ok) => {
  let w; try { w = new WebSocket(url); } catch (e) { return ok(e.name); }
  const t = setTimeout(() => ok("返事なし"), 5000);
  w.onopen = () => w.send("x"); w.onmessage = (e) => { clearTimeout(t); ok(e.data); w.close(); }; w.onerror = () => { clearTimeout(t); ok("止められた"); };
});
(async () => {
  const mode = location.pathname.slice(1), n = JSON.parse(window.name || "{}");
  if (!n.again) { n.again = 1; window.name = JSON.stringify(n); return location.reload(); }
  const R = { mode, 枠の名前が読み直しで残る: n.seed === "s", own: await go("wss://" + location.host + "/ws?" + mode),
    aidc: await go("${`wss://${host}:${aidc}`}/ws"), other: await go("${`wss://${host}:${other}`}/ws") };
  parent.postMessage(R, "*");
})();
</script>`;
let done;
const finished = new Promise((ok) => {
  done = ok;
});
await listen("AIDC", aidc, (q, r) => {
  if (q.method === "POST") {
    let b = "";
    q.on("data", (d) => {
      b += d;
    });
    q.on("end", () => {
      const v = JSON.parse(b);
      result.pages[v.mode] = v;
      r.end("ok");
      if (Object.keys(result.pages).length === 2) done();
    });
    return;
  }
  r.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "set-cookie": "d1_device=x; Path=/; HttpOnly; Secure; SameSite=Strict",
  });
  r.end(`<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width"><h1 id=t>確かめています</h1><script>
let n = 0; const next = () => { document.querySelector("iframe")?.remove(); const m = ["now", "wss"][n++]; if (!m) { t.textContent = "終わりました"; return; }
const f = document.createElement("iframe"); f.setAttribute("sandbox", "allow-scripts allow-forms"); f.name = '{"seed":"s"}'; f.src = "${at(app)}/" + m; document.body.append(f); };
onmessage = async (e) => { await fetch("/report", { method: "POST", body: JSON.stringify(e.data) }); next(); }; next();</script>`);
});
await listen("アプリ", app, (q, r) => {
  r.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": csp(q.url.startsWith("/wss")),
  });
  r.end(APP);
});
await listen("ほか", other, (_q, r) => r.end("x"));
writeFileSync(join(out, "d1-url.txt"), `${at(aidc)}/`);
const timer = setTimeout(done, 60_000);
await finished;
clearTimeout(timer);
for (const r of relays) r.kill();
writeFileSync(join(out, "d1.json"), JSON.stringify(result, null, 1));
console.log(JSON.stringify(result, null, 1));
process.exit(0);

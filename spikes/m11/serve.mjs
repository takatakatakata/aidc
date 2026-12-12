// M11①の技術検証の試作ページを配る。iPad から Tailscale の非公開のネットワーク経由で開く。
//   node spikes/m11/serve.mjs
//   → iPad の Safari で http://<PC名>:47911/ を開く（PC名は Tailscale の管理画面に出る名前。下に表示する）
// tailscale serve の設定は変えない（AIDC 本体の中継に触れない）。このMacの Tailscale の住所と 127.0.0.1 だけで待ち受け、
// 同じ Wi-Fi のほかの機器には開かない。止めるときは Ctrl + C。
// 出力：spikes/m11/out/（www/ に組み立てた画面、results.jsonl に iPad から届いた結果）
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";

const PORT = 47911;
const root = join(import.meta.dirname, "..", "..");
const out = join(import.meta.dirname, "out");
const www = join(out, "www");
mkdirSync(www, { recursive: true });

// 画面を組み立てる（本体のオフィスの描画と見た目をそのまま使う）
const esbuild = createRequire(import.meta.url)(join(root, "node_modules/esbuild"));
await esbuild.build({
  entryPoints: [join(import.meta.dirname, "bench.ts")],
  bundle: true,
  format: "esm",
  target: ["safari16"],
  outfile: join(www, "bench.js"),
  alias: { "@aidc/shared": join(root, "packages/shared/src/index.ts") },
  logLevel: "warning",
});
const html = `<!doctype html>
<html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>M11 オフィスの試験</title><link rel="stylesheet" href="bench.css"></head>
<body><script type="module" src="bench.js"></script></body></html>`;

// このMacの Tailscale の住所と名前
const cli = [
  "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
  "/opt/homebrew/bin/tailscale",
  "/usr/local/bin/tailscale",
].find((p) => existsSync(p));
let ip;
let name;
try {
  const env = { ...process.env, TAILSCALE_BE_CLI: "1" };
  ip = execFileSync(cli, ["ip", "-4"], { env }).toString().trim().split("\n")[0];
  const s = JSON.parse(execFileSync(cli, ["status", "--json"], { env }).toString());
  name = s.Self?.DNSName?.split(".")[0];
} catch {
  console.log("Tailscale の住所が分かりません。このMacだけで開けます（http://127.0.0.1:%d/）", PORT);
}

const TYPES = { ".js": "text/javascript", ".css": "text/css" };
const handler = (req, res) => {
  if (req.method === "POST" && req.url === "/result") {
    let body = "";
    req.on("data", (c) => {
      body += c;
      if (body.length > 64_000) req.destroy();
    });
    req.on("end", () => {
      try {
        const r = JSON.parse(body);
        appendFileSync(join(out, "results.jsonl"), `${JSON.stringify({ got: new Date().toISOString(), ...r })}\n`);
        console.log(JSON.stringify(r).slice(0, 400));
      } catch {
        // 壊れた結果は捨てる
      }
      res.writeHead(204).end();
    });
    return;
  }
  const path = (req.url ?? "/").split("?")[0];
  if (path === "/") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(html);
    return;
  }
  const ext = path.slice(path.lastIndexOf("."));
  const file = join(www, path.replace(/^\/+/, ""));
  if (!TYPES[ext] || !file.startsWith(www) || !existsSync(file)) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { "content-type": `${TYPES[ext]}; charset=utf-8`, "cache-control": "no-store" });
  res.end(readFileSync(file));
};
for (const host of ["127.0.0.1", ip].filter(Boolean)) createServer(handler).listen(PORT, host);
console.log(`このMac：http://127.0.0.1:${PORT}/`);
if (ip) console.log(`iPad：http://${name ?? ip}:${PORT}/ （開けないときは http://${ip}:${PORT}/）`);

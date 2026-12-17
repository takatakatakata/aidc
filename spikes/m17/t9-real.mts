// M17 段階Bの終わりの確認：本物の Tailscale の一時的な中継を通し、iOS シミュレーターの Safari で AIDC のスマホの画面を開き、
// 登録 → 動かしてみる → アプリを触る → 読み直す → 終える を行う。実際のAIと、利用者の AIDC（443）には触れない
//   node --experimental-transform-types spikes/m17/t9-real.mts <成果のフォルダ>…（写しを作って使う）
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { ReplayConnector } from "../../packages/agent/src/index.ts";
import { startService, type Tailscale, tailscale } from "../../packages/service/src/index.ts";

const here = import.meta.dirname;
const out = join(here, "out");
mkdirSync(out, { recursive: true });
const TS = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
const real = tailscale();
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
/** AIDC の画面は、443 ではなく一時的なポートに中継する */
const PORT = 8450;
let top: ReturnType<typeof spawn> | undefined;
// AXe からは Safari のページの中の要素が見えないため、AIDC の画面との間に中継を挟み、AIDC の画面だけを操作する役を差し込む。
// 社員の作ったアプリの枠には入らない（入れない）。アプリは座標で押し、写しで見る
type Cmd = { click?: string; text?: boolean };
let want: ((c: Cmd) => void) | undefined;
let got: ((v: string) => void) | undefined;
const DRIVE = `(async () => { for (;;) { try {
  const c = await (await fetch("/drive/next")).json();
  let v = "";
  if (c.click) { const re = new RegExp(c.click); const b = [...document.querySelectorAll("button,a,[role=button]")].filter((x) => x.getClientRects().length && (re.test(x.textContent.trim()) || re.test(x.getAttribute("aria-label") ?? ""))).at(-1); if (b && !b.disabled) { b.click(); v = "ok"; } }
  if (c.text) v = document.body.innerText;
  await fetch("/drive/done", { method: "POST", body: v });
} catch { await new Promise((ok) => setTimeout(ok, 500)); } } })();`;
let target = 0;
const proxy = createServer((q, r) => {
  if (q.url === "/drive.js") return void r.setHeader("content-type", "text/javascript").end(DRIVE);
  if (q.url === "/drive/next") {
    want = (c) => r.end(JSON.stringify(c));
    return;
  }
  if (q.url === "/drive/done") {
    let b = "";
    q.on("data", (d) => (b += d));
    q.on("end", () => {
      r.end();
      got?.(b);
    });
    return;
  }
  const up = request(
    {
      host: "127.0.0.1",
      port: target,
      path: q.url,
      method: q.method,
      headers: { ...q.headers, "accept-encoding": "identity" },
    },
    (x) => {
      const page = String(x.headers["content-type"]).startsWith("text/html");
      const { "content-length": _l, ...h } = x.headers;
      r.writeHead(x.statusCode ?? 500, page ? h : x.headers);
      if (!page) return void x.pipe(r);
      let b = "";
      x.setEncoding("utf8").on("data", (d) => (b += d));
      x.on("end", () => r.end(b.replace("</body>", '<script src="/drive.js"></script></body>')));
    },
  );
  up.on("error", () => r.destroy());
  r.on("close", () => up.destroy());
  q.pipe(up);
});
await new Promise<void>((ok) => proxy.listen(0, "127.0.0.1", ok));
const ask = async (c: Cmd) => {
  for (let i = 0; i < 100 && !want; i++) await sleep(200);
  const answer = new Promise<string>((ok) => (got = ok));
  want?.(c);
  want = undefined;
  return Promise.race([answer, sleep(8000).then(() => "")]);
};
const ts: Tailscale = {
  ...real,
  status: async (port) => {
    const s = await real.status(port);
    const host = `${s.host}:${PORT}`;
    return { ...s, host, url: `https://${host}/`, served: Boolean(top), otherProxy: undefined };
  },
  serve: async (port) => {
    target = port;
    top ??= spawn(TS, ["serve", `--https=${PORT}`, `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`], {
      env: { ...process.env, TAILSCALE_BE_CLI: "1" },
      stdio: "ignore",
    });
    return ts.status(port);
  },
  unserve: async (port) => ts.status(port),
  tryOrigins: (host) => real.tryOrigins(host.replace(/:\d+$/, "")),
};
const ports = () =>
  JSON.parse(
    execFileSync(TS, ["serve", "status", "--json"], {
      env: { ...process.env, TAILSCALE_BE_CLI: "1" },
      encoding: "utf8",
    }),
  ) as { Foreground?: Record<string, { TCP?: object }> };
const relays = () => Object.values(ports().Foreground ?? {}).flatMap((f) => Object.keys(f.TCP ?? {}));

const dataDir = mkdtempSync(join(tmpdir(), "aidc-t9-"));
const works = mkdtempSync(join(tmpdir(), "aidc-t9w-"));
const svc = await startService({
  dataDir,
  agent: new ReplayConnector(join(here, "../../packages/agent/fixtures")),
  appVersion: "t9",
  seed: "sample",
  webDir: join(here, "../../apps/web/dist"),
  tailscale: ts,
  mobileCheckMs: 0,
  backupCheckMs: 0,
});
const api = async <T,>(method: string, path: string, body?: unknown) => {
  const r = await fetch(svc.connection.baseUrl + path, {
    method,
    headers: { authorization: `Bearer ${svc.connection.token}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`${method} ${path} ${r.status} ${JSON.stringify(j)}`);
  return j as T;
};
// 端末は専用の置き場に作り、終わると置き場ごと消す
const set = mkdtempSync(join(tmpdir(), "aidc-t9s-"));
const sim = (...a: string[]) =>
  execFileSync("xcrun", ["simctl", "--set", set, ...a], {
    encoding: "utf8",
    maxBuffer: 1e8,
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
const axe = (...a: string[]) =>
  execFileSync("axe", [...a, "--device-set", set], {
    encoding: "utf8",
    maxBuffer: 1e8,
    stdio: ["ignore", "pipe", "pipe"],
  });
let id = "";
const at = (x: number, y: number) => axe("tap", "-x", String(Math.round(x)), "-y", String(Math.round(y)), "--udid", id);
const tap = async (re: RegExp, ms = 30_000) => {
  for (const until = Date.now() + ms; Date.now() < until; await sleep(500))
    if ((await ask({ click: re.source })) === "ok") return void (await sleep(1200));
  shot("missing");
  throw new Error(`押せません：${re}`);
};
const see = async (re: RegExp, ms = 30_000) => {
  for (const until = Date.now() + ms; Date.now() < until; await sleep(300))
    if (re.test(await ask({ text: true }))) return;
  shot("missing");
  throw new Error(`見えません：${re}`);
};
const shot = (name: string) => sim("io", id, "screenshot", join(out, `t9-${name}.png`));
try {
  const org = await api<{ departments: { id: string; name: string }[] }>("GET", "/api/org");
  const projects: { id: string; title: string }[] = [];
  for (const src of process.argv.slice(2)) {
    const folder = join(works, basename(src));
    execFileSync("/bin/cp", ["-cR", src, folder]);
    const title = `確認 ${basename(src)}`;
    const p = await api<{ id: string; version: number }>("POST", "/api/projects", {
      title,
      body: "x",
      goal: "x",
      folder,
    });
    await api("POST", `/api/projects/${p.id}/request`, {
      departmentId: org.departments.find((d) => d.name === "企画部")?.id,
      version: p.version,
    });
    svc.store.db.prepare("UPDATE project_runs SET phase = 'completed' WHERE project_id = ?").run(p.id);
    svc.store.db.prepare("UPDATE projects SET status = 'completed' WHERE id = ?").run(p.id);
    projects.push({ id: p.id, title });
  }
  const pairing = await api<{ url: string }>("POST", "/api/devices/pairings");
  const rt = JSON.parse(sim("list", "runtimes", "-j"))
    .runtimes.filter((x: { isAvailable: boolean; platform: string }) => x.isAvailable && x.platform === "iOS")
    .at(-1);
  const type =
    rt.supportedDeviceTypes.find((d: { name: string }) => /^iPhone \d\d$/.test(d.name)) ?? rt.supportedDeviceTypes[0];
  id = sim("create", "AIDC t9", type.identifier, rt.identifier);
  sim("boot", id);
  sim("bootstatus", id, "-b");
  sim("openurl", id, pairing.url);
  // Safari の初回の案内が重なっていると、ページの要素が見えない。閉じる
  await sleep(8000);
  at(365, 621);
  await tap(/登録を申し込む/, 60_000);
  const d = (await api<{ id: string; status: string; version: number }[]>("GET", "/api/devices")).find(
    (x) => x.status === "pending",
  );
  await api("POST", `/api/devices/${d?.id}/approve`, { version: d?.version });
  console.log("登録した");
  for (const [n, p] of projects.entries()) {
    await tap(/^プロジェクト$/);
    await tap(new RegExp(p.title));
    const t0 = Date.now();
    await tap(/^動かしてみる$/);
    await see(/部長に送る/, 120_000);
    console.log(p.title, "開くまで", ((Date.now() - t0) / 1000).toFixed(1), "秒。中継", relays().join());
    await sleep(4000);
    shot(`${basename(p.title)}-1`);
    const screen = { width: 402, height: 874 };
    // 例：T9_TAPS="0.5,0.6 0.5,0.6|0.47,0.8"（アプリごとに | で分ける。画面の割合）
    const taps = process.env.T9_TAPS?.split("|")[n];
    if (taps)
      for (const s of taps.split(" ")) {
        const [x = 0, y = 0] = s.split(",").map(Number);
        at(screen.width * x, screen.height * y);
        await sleep(500);
      }
    await sleep(taps ? 32_000 : 1500);
    shot(`${basename(p.title)}-2`);
    await tap(/^読み直す$/);
    await sleep(4000);
    shot(`${basename(p.title)}-3`);
    await tap(/^終える$/);
    await sleep(2500);
    console.log(
      "終えたあと 中継",
      relays().join(),
      "写し",
      readdirSync(tmpdir()).filter((f) => f.startsWith(`aidc-try-${process.pid}-`)).length,
    );
    await tap(/^戻る|^プロジェクト$/).catch(() => {});
  }
} catch (e) {
  console.error(e);
} finally {
  await svc.close();
  proxy.closeAllConnections();
  top?.kill();
  if (id) {
    sim("shutdown", id);
    sim("delete", id);
  }
  for (const d of [dataDir, works, set]) rmSync(d, { recursive: true, force: true });
  await sleep(500);
  console.log("残った中継", relays().length);
  process.exit(0);
}

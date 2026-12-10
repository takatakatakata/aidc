// インストール版の更新を通しで確かめる：node spikes/update/drive.mjs <版ごとの作り物の場所>
// <場所>/<版>/AIDC-mac-arm64.dmg（0.1.90：元の版、0.1.91：新しい版、0.1.92：起動しない版）を使い、
// /Applications/AIDC-update-test.app に入れて、起動しない版への更新（元に戻る）と新しい版への更新を行う。
// Electron の保存先を分けて起動するので、使っている AIDC には触れない。終わったら片付ける
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const pkg = process.argv[2];
const target = "/Applications/AIDC-update-test.app";
const exe = `${target}/Contents/MacOS/AIDC`;
if (existsSync(target)) throw new Error(`${target} がすでにあります`);
const dataDir = mkdtempSync(join(tmpdir(), "aidc-update-drive-"));
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const plist = () =>
  execFileSync("plutil", ["-extract", "CFBundleShortVersionString", "raw", join(target, "Contents/Info.plist")], {
    encoding: "utf8",
  }).trim();
const pids = () =>
  spawnSync("pgrep", ["-f", `^${exe}`], { encoding: "utf8" })
    .stdout.trim()
    .split("\n")
    .filter(Boolean);

let feedBody;
const server = createServer((q, r) => {
  if (q.url === "/latest.json") return r.end(JSON.stringify(feedBody));
  createReadStream(join(pkg, q.url)).pipe(r);
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const origin = `http://127.0.0.1:${server.address().port}`;
const publish = (v) => {
  const file = join(pkg, v, "AIDC-mac-arm64.dmg");
  feedBody = {
    tag_name: `v${v}`,
    html_url: `https://github.com/takatakatakata/aidc/releases/tag/v${v}`,
    body: "### 変更点\n\n- 更新の試験\n",
    assets: [
      {
        name: "AIDC-mac-arm64.dmg",
        browser_download_url: `${origin}/${v}/AIDC-mac-arm64.dmg`,
        size: statSync(file).size,
        digest: `sha256:${createHash("sha256").update(readFileSync(file)).digest("hex")}`,
      },
    ],
  };
};

async function update(v, shot) {
  publish(v);
  const app = await electron.launch({
    executablePath: exe,
    args: [`--user-data-dir=${dataDir}`],
    env: { ...process.env, AIDC_UPDATE_FEED: `${origin}/latest.json` },
  });
  const win = await app.firstWindow();
  await win.getByRole("navigation", { name: "ツールバー" }).waitFor();
  const req = (m, p, b) => win.evaluate(async ([m, p, b]) => (await window.aidc.request(m, p, b)).body, [m, p, b]);
  await req("POST", "/api/setup/done");
  await win.reload();
  await win.getByRole("navigation", { name: "ツールバー" }).waitFor();
  await app.evaluate(({ Menu }) =>
    Menu.getApplicationMenu()
      .items[0].submenu.items.find((i) => i.label === "アップデートを確認…")
      .click(),
  );
  const sheet = win.getByRole("dialog", { name: "アップデート" });
  await sheet.getByRole("button", { name: "ダウンロード", exact: true }).click();
  const t0 = Date.now();
  await sheet.getByRole("button", { name: "再起動して更新" }).waitFor({ timeout: 120_000 });
  console.log(`${v}：取り込みと確かめ ${Date.now() - t0}ms`);
  if (shot) await win.screenshot({ path: join(pkg, "ready.png") });
  const t1 = Date.now();
  const result = join(dataDir, "update/result.json");
  rmSync(result, { force: true });
  await sheet.getByRole("button", { name: "再起動して更新" }).click();
  for (let i = 0; i < 240 && !existsSync(result); i++) await sleep(500);
  console.log(`${v}：結果 ${existsSync(result) ? readFileSync(result, "utf8") : "なし"} ${Date.now() - t1}ms`);
  await sleep(3000);
  console.log(
    `${v}：アプリの版 ${plist()}、起動中 ${pids().length}、残り`,
    spawnSync("ls", [join(dataDir, "update")], { encoding: "utf8" })
      .stdout.trim()
      .split("\n")
      .join(" "),
  );
}
const stop = async () => {
  for (const p of pids()) process.kill(Number(p), "SIGTERM");
  for (let i = 0; i < 40 && pids().length; i++) await sleep(250);
};

try {
  execFileSync("ditto", [join(pkg, "0.1.90/mac-arm64/AIDC.app"), target]);
  await update("0.1.92");
  await stop();
  await update("0.1.91", true);
  const db = spawnSync(
    "sqlite3",
    ["-readonly", join(dataDir, "aidc.sqlite"), "select key,value from settings where key='app.setupDone'"],
    { encoding: "utf8" },
  );
  console.log("データ：", db.stdout.trim() || db.stderr.trim());
  spawnSync("codesign", ["--verify", "--deep", "--strict", target], { stdio: "inherit" });
} finally {
  await stop();
  server.close();
  console.log("残ったプロセス", pids().length);
  rmSync(target, { recursive: true, force: true });
  rmSync(dataDir, { recursive: true, force: true });
}
process.exit(0);

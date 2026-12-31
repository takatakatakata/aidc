// M25 F5：社員が作ったチャットのアプリを、CEO の操作と同じ道（プレビュー → スマホの画面の「アプリで開く」）のリンクで開き、
// PC のブラウザの画面と同時に使えるかを見る。AIは使わない。スマホの画面は Electron の窓、アプリはこの Mac のシミュレーターの Expo Go。
//   pnpm build && UDID=<起動してあり Expo Go を入れたシミュレーター> node spikes/m25/f5-try.mjs spikes/m25/out/f5-<時刻>
// 元のデータは変えない（写しを使う）。本物の Expo には公開せず、公開済みの記録だけを写しに書き、開く先は手元の Metro に替える。
// シミュレーターの操作は 127.0.0.1:18767 で合図しながら外から行う（/js?<式> PC の画面で動かす、/state、/revoke 登録を解く、/quit）
import { execFileSync, spawn } from "node:child_process";
import { constants, cpSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { connect, createServer as listen } from "node:net";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const from = resolve(process.argv[2]);
const data = join(from, "try-data");
rmSync(data, { recursive: true, force: true });
cpSync(join(from, "data"), data, { recursive: true, mode: constants.COPYFILE_FICLONE, verbatimSymlinks: true });
const db = new DatabaseSync(join(data, "aidc.sqlite"));
const id = db.prepare("SELECT id FROM projects").get().id;
db.prepare("UPDATE projects SET expo_published = ? WHERE id = ?").run(
  JSON.stringify({ title: "x", link: "exp://u.expo.dev/update/0000", publishedAt: new Date().toISOString() }),
  id,
);
db.close();

const metro = 20000 + (process.pid % 20000);
const expo = spawn("npx", ["expo", "start", "--localhost", "--port", String(metro)], {
  cwd: join(from, "work", "app"),
  env: { ...process.env, CI: "1", EXPO_NO_TELEMETRY: "1", EXPO_OFFLINE: "1" },
  stdio: "ignore",
  detached: true,
});
const app = await electron.launch({
  args: [join(root, "apps", "desktop")],
  env: { ...process.env, AIDC_DATA_DIR: data, AIDC_AGENT: "replay", AIDC_VAULT: "memory", AIDC_TAILSCALE: "fake" },
});
const quit = async () => {
  await app.close().catch(() => {});
  try {
    process.kill(-expo.pid, "SIGTERM");
  } catch {}
  rmSync(data, { recursive: true, force: true });
  process.exit();
};
setTimeout(quit, 15 * 60_000);
try {
  const win = await app.firstWindow();
  const api = async (m, p, b) => (await win.evaluate(([x, y, z]) => window.aidc.request(x, y, z), [m, p, b])).body;
  await win.getByRole("heading", { name: "AIDC", exact: true }).first().waitFor();
  const pairing = await api("POST", "/api/devices/pairings");
  const opened = app.waitForEvent("window");
  await app.evaluate(({ BrowserWindow }, url) => {
    const w = new BrowserWindow({ width: 393, height: 852, webPreferences: { partition: "phone" } });
    w.webContents.setUserAgent(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1",
    );
    void w.loadURL(url);
  }, pairing.url);
  const phone = await opened;
  await phone.getByRole("button", { name: "登録を申し込む" }).click();
  await phone.getByText("PCの許可を待っています").waitFor();
  const asked = (await api("GET", "/api/devices")).find((x) => x.status === "pending");
  await api("POST", `/api/devices/${asked.id}/approve`, { version: asked.version });
  await phone.getByRole("navigation", { name: "画面の切り替え" }).getByRole("button", { name: "プロジェクト" }).click();
  await phone.getByRole("button", { name: /完了/ }).first().click();
  await phone.getByText("ひとことチャットのアプリ").first().click();
  const sec = phone.getByRole("region", { name: "プレビュー" });
  await sec.scrollIntoViewIfNeeded();
  await phone.screenshot({ path: join(from, "phone-1.png") });
  await sec.getByRole("button", { name: "プレビュー", exact: true }).first().click();
  await phone.getByRole("dialog", { name: /プレビュー：/ }).waitFor({ timeout: 60_000 });
  await phone
    .getByRole("dialog", { name: /プレビュー：/ })
    .getByRole("button", { name: /閉じる|戻る/ })
    .first()
    .click();
  await sec.getByRole("button", { name: "アプリで開く" }).click();
  const href = await sec.getByRole("link", { name: "Expo Go で開く" }).getAttribute("href");
  await phone.screenshot({ path: join(from, "phone-2.png") });
  await app.evaluate(({ BrowserWindow }, p) => {
    const main = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("file:"));
    void main?.webContents.executeJavaScript(
      `window.aidc.tryWindow({ action: "open", projectId: ${JSON.stringify(p)} })`,
    );
  }, id);
  const pc = (js) =>
    app.evaluate(
      ({ webContents }, code) =>
        webContents
          .getAllWebContents()
          .find((w) => w.getURL().startsWith("http://127.0.0.1:"))
          ?.executeJavaScript(code, true),
      js,
    );
  // 試験用の住所（aidc-phone.localhost）は Chromium しか引けないため、127.0.0.1 で受けて名前だけを直す（本番は Tailscale の名前）
  const address = new URL(decodeURIComponent(href.split("#aidc=")[1]));
  const front = listen((s) => {
    const to = connect(Number(address.port), "127.0.0.1");
    const mine = `127.0.0.1:${front.address().port}`;
    s.once("data", (d) => {
      to.write(Buffer.from(d.toString("latin1").replaceAll(mine, address.host), "latin1"));
      s.pipe(to).pipe(s);
    });
    for (const x of [s, to]) x.on("error", () => {}).on("close", () => (x === s ? to : s).destroy());
  });
  await new Promise((ok) => front.listen(0, "127.0.0.1", ok));
  const link = `exp://127.0.0.1:${metro}#aidc=${encodeURIComponent(`http://127.0.0.1:${front.address().port}${address.pathname}`)}`;
  createServer(async (q, r) => {
    try {
      const u = new URL(q.url, "http://x");
      if (u.pathname === "/js") r.end(JSON.stringify(await pc(decodeURIComponent(u.search.slice(1)))));
      else if (u.pathname === "/open") {
        execFileSync("xcrun", ["simctl", "openurl", process.env.UDID, link]);
        r.end("ok");
      } else if (u.pathname === "/revoke") {
        const d = (await api("GET", "/api/devices")).find((x) => x.status === "active") ?? asked;
        r.end(JSON.stringify(await api("POST", `/api/devices/${d.id}/revoke`, { version: d.version })));
      } else if (u.pathname === "/quit") {
        r.end("bye");
        await quit();
      } else r.end(JSON.stringify(await api("GET", `/api/projects/${id}/try`)));
    } catch (e) {
      r.end(String(e));
    }
  }).listen(18767, "127.0.0.1");
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(`http://127.0.0.1:${metro}/status`).then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    await new Promise((r) => setTimeout(r, 300));
  }
  console.log("用意できた", href.replace(/aidc-app%2F[\w-]+/, "aidc-app%2F<鍵>"));
} catch (e) {
  console.log("失敗", e);
  await quit();
}

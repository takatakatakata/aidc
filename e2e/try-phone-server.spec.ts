import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron as electron, expect, type Page, test } from "@playwright/test";

// サーバーが要るアプリを、スマホの画面と PC の窓で同時に開く（Q122 (13) の (f)）：互いの発言が届き、読み直しても同じ人として戻り、
// 登録を解くとその場で切れる。Tailscale の代わりに aidc-phone.localhost を使う。iPhone と同じ WebKit での確認は spikes/m25/d1 と d2

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

type Bridge = { aidc: { request(m: string, p: string, b?: unknown): Promise<{ status: number; body: never }> } };
const api = <T>(win: Page, method: string, path: string, body?: unknown) =>
  win.evaluate(
    async ([m, p, b]) => (await (window as unknown as Bridge).aidc.request(m as string, p as string, b)).body,
    [method, path, body] as const,
  ) as Promise<T>;

/** 送り元を確かめ、守りの指定とクッキーを自分で付ける小さなチャット。/save は書き込み */
const SERVER = `
const http = require("node:http"), crypto = require("node:crypto");
const all = new Set();
http.createServer((q, r) => {
  if (q.url.startsWith("/save")) { r.setHeader("content-type", "application/json"); return r.end(JSON.stringify({ method: q.method, url: q.url, cookie: q.headers.cookie ?? null })); }
  r.setHeader("content-type", "text/html; charset=utf-8");
  r.setHeader("set-cookie", "aidc_device=nise; Path=/");
  r.setHeader("content-security-policy", "script-src 'unsafe-inline'");
  r.end(\`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>ひろば</title>
<body style="font:16px sans-serif;padding:16px"><h1>ひろば</h1><p id="me"></p><p id="log"></p><button id="hi">あいさつ</button>
<script>
me.textContent = sessionStorage.getItem("me") ?? "新しい人";
sessionStorage.setItem("me", "前にいた人");
const ws = new WebSocket("ws://" + location.host + "/ws");
ws.onmessage = (e) => { log.textContent += e.data + "/"; };
ws.onclose = () => { log.textContent += "切れました/"; };
hi.onclick = () => ws.send("hello");
window.say = (t) => ws.send(t);
const read = (x) => x.json();
const xhr = new Promise((ok) => { const x = new XMLHttpRequest(); x.open("DELETE", "/save?a=1"); x.onload = () => ok(JSON.parse(x.responseText)); x.send(); });
Promise.all([
  fetch("/save", { method: "PUT", headers: { "content-type": "application/json" }, body: "{}" }).then(read),
  fetch(new Request("/save", { method: "POST", body: "x" })).then(read),
  xhr,
]).then((all) => { window.saved = all.map((x) => x.method + " " + x.url + " " + x.cookie); });
let other; try { other = new WebSocket("ws://aidc-phone.localhost:1/ws"); other.onerror = () => { window.other = "止められた"; }; } catch { window.other = "止められた"; }
</script>\`);
}).on("upgrade", (q, s) => {
  if (new URL(q.headers.origin).host !== q.headers.host) return s.destroy();
  s.write("HTTP/1.1 101 Switching Protocols\\r\\nupgrade: websocket\\r\\nconnection: Upgrade\\r\\nsec-websocket-accept: " +
    crypto.createHash("sha1").update(q.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64") + "\\r\\n\\r\\n");
  all.add(s); s.on("close", () => all.delete(s)); s.on("error", () => {});
  s.on("data", (d) => {
    if ((d[0] & 15) !== 1) return;
    const n = d[1] & 127, m = d.subarray(2, 6), t = Buffer.from(d.subarray(6, 6 + n).map((b, i) => b ^ m[i % 4]));
    for (const x of all) x.write(Buffer.concat([Buffer.from([0x81, n]), t]));
  });
}).listen(process.env.PORT, "127.0.0.1");
`;

test("サーバー付きプレビュー：スマホと PC の画面で互いの発言が届き、読み直しても戻れ、登録を解くと切れる", async () => {
  test.setTimeout(120_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-srvp-"));
  const folder = mkdtempSync(join(tmpdir(), "aidc-e2e-srvp-app-"));
  mkdirSync(join(folder, "chat", "node_modules"), { recursive: true });
  writeFileSync(join(folder, "chat", "server.js"), SERVER);
  writeFileSync(
    join(folder, "chat", "package.json"),
    JSON.stringify({ name: "ひろば", scripts: { start: "node server.js" }, dependencies: { ws: "8" } }),
  );
  const app = await electron.launch({
    args: [appDir],
    env: {
      ...process.env,
      AIDC_DATA_DIR: dataDir,
      AIDC_AGENT: "replay",
      AIDC_SEED: "sample",
      AIDC_TAILSCALE: "fake",
    },
  });
  const shot = async (page: Page, name: string) => {
    if (process.env.AIDC_SHOTS) await page.screenshot({ path: join(process.env.AIDC_SHOTS, name) });
  };
  const pid = app.process().pid;
  const left = () => readdirSync(tmpdir()).filter((f) => f.startsWith(`aidc-try-${pid}-`));
  /** PC の窓に重ねたアプリの中で式を動かす */
  const onPc = <T>(js: string) =>
    app.evaluate(
      ({ webContents }, code) =>
        webContents
          .getAllWebContents()
          .find((w) => w.getURL().startsWith("http://127.0.0.1:"))
          ?.executeJavaScript(code),
      js,
    ) as Promise<T>;
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("heading", { name: "AIDC" })).toBeVisible();
    const org = await api<{ departments: { id: string; name: string }[] }>(win, "GET", "/api/org");
    const p = await api<{ id: string; version: number }>(win, "POST", "/api/projects", {
      title: "みんなのチャット",
      body: "チャットを作る",
      goal: "話せる",
      folder,
    });
    await api(win, "POST", `/api/projects/${p.id}/request`, {
      departmentId: org.departments.find((d) => d.name === "企画部")?.id,
      version: p.version,
    });
    const db = new DatabaseSync(join(dataDir, "aidc.sqlite"));
    db.prepare("UPDATE project_runs SET phase = 'completion_review' WHERE project_id = ?").run(p.id);
    // 部長が iPhone のアプリも添えている（インストールの流れは iphone.spec.ts で確かめている）
    db.prepare("UPDATE project_runs SET launches = ? WHERE project_id = ?").run(
      JSON.stringify([
        {
          title: "ひろば",
          folder: "chat",
          server: "npm start",
          output: "",
          command: null,
          device: "pc",
          from: "manager",
        },
        {
          title: "ひろば",
          folder: "ios/Hiroba.xcodeproj",
          output: "",
          command: "",
          device: "iphone",
          kind: "ios",
          from: "manager",
        },
      ]),
      p.id,
    );
    db.close();

    // 端末を登録する（流れそのものは phone.spec.ts で確かめている）
    const pairing = await api<{ url: string }>(win, "POST", "/api/devices/pairings");
    const opened = app.waitForEvent("window");
    await app.evaluate(({ BrowserWindow }, url) => {
      const w = new BrowserWindow({ width: 393, height: 852, webPreferences: { partition: "phone" } });
      w.webContents.setUserAgent(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1",
      );
      void w.loadURL(url);
    }, pairing.url);
    const phone = await opened;
    await phone.waitForLoadState();
    await phone.getByRole("button", { name: "登録を申し込む" }).click();
    await expect(phone.getByText("PCの許可を待っています")).toBeVisible();
    type Device = { id: string; status: string; version: number };
    const asked = (await api<Device[]>(win, "GET", "/api/devices")).find((x) => x.status === "pending");
    await api(win, "POST", `/api/devices/${asked?.id}/approve`, { version: asked?.version });

    const tabs = phone.getByRole("navigation", { name: "画面の切り替え" });
    await expect(tabs).toBeVisible({ timeout: 30_000 });

    // PCの AIDC が新しくなると、開いたままの画面に知らせ、押すと読み込み直す（同じ版の間は出さない）
    const show = () => phone.evaluate(() => void document.dispatchEvent(new Event("visibilitychange")));
    const news = phone.getByText("AIDC が新しくなりました");
    await phone.route("**/index.html", (r) =>
      r.fulfill({ contentType: "text/html", body: '<script type="module" src="./assets/index-new.js"></script>' }),
    );
    await show();
    await expect(news).toBeVisible();
    await shot(phone, "srvp-0-new.png");
    await phone.unroute("**/index.html");
    await phone.getByRole("button", { name: "再読み込み" }).click();
    await expect(news).toHaveCount(0);
    await expect(tabs).toBeVisible({ timeout: 30_000 });
    const same = phone.waitForResponse("**/index.html");
    await show();
    await same;
    await expect(news).toHaveCount(0);
    await tabs.getByRole("button", { name: "プロジェクト" }).click();
    await phone.getByText("みんなのチャット").first().click();
    const sec = phone.getByRole("region", { name: "プレビュー" });
    await expect(sec).toContainText("PCでサーバーを動かして、この画面で開きます");
    await sec.scrollIntoViewIfNeeded();
    await shot(phone, "srvp-1-detail.png");
    let touches = 0;
    phone.on("request", (q) => {
      if (q.method() === "POST" && q.url().endsWith("/try/touch")) touches++;
    });
    await sec.getByRole("button", { name: "プレビュー", exact: true }).click();
    const view = phone.getByRole("dialog", { name: "プレビュー：ひろば" });
    await expect(view).toBeVisible({ timeout: 30_000 });
    const inApp = phone.frameLocator("iframe.tryr-app");
    const log = inApp.locator("#log");
    await expect(inApp.locator("#me")).toHaveText("新しい人", { timeout: 20_000 });

    // PC の窓でも同じサーバーを開くと、互いの発言が届く
    await app.evaluate(({ BrowserWindow }, id) => {
      const main = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("file:"));
      void main?.webContents.executeJavaScript(
        `window.aidc.tryWindow({ action: "open", projectId: ${JSON.stringify(id)} })`,
      );
    }, p.id);
    await expect.poll(() => onPc<number>("ws.readyState").catch(() => 0), { timeout: 15_000 }).toBe(1);
    // アプリの通信だけでは触ったことに数えず、人が触ると数える（30分触らなければ止める）
    expect(touches).toBe(0);
    await inApp.getByRole("button", { name: "あいさつ" }).click();
    await expect.poll(() => onPc<string>("log.textContent")).toBe("hello/");
    await expect.poll(() => touches).toBe(1);
    await onPc("say('hey'); 1");
    await expect(log).toHaveText("hello/hey/");
    await shot(phone, "srvp-2-app.png");

    // 書き込みは通り、AIDC の合言葉はアプリのサーバーに届かず、ほかの口にはつながらない
    const seen = () =>
      inApp.locator("body").evaluate(() => {
        const w = window as unknown as { saved?: unknown; other?: string };
        return { saved: w.saved, other: w.other };
      });
    await expect
      .poll(seen)
      .toEqual({ saved: ["PUT /save null", "POST /save null", "DELETE /save?a=1 null"], other: "止められた" });

    // 読み直しても、画面を戻って開き直しても、同じ人として戻る
    await view.getByRole("button", { name: "再読み込み", exact: true }).click();
    await expect(inApp.locator("#me")).toHaveText("前にいた人", { timeout: 20_000 });
    await view.getByRole("button", { name: "戻る（動かしたまま）" }).click();
    await expect(sec).toContainText("もう1人として入れます");
    await sec.scrollIntoViewIfNeeded();
    await shot(phone, "srvp-3-live.png");

    // アプリを開くリンクで、サーバーの住所と鍵が渡る。その住所だけで、クッキーなしで同じサーバーにつながる
    await expect(sec.getByRole("link", { name: "インストールしたアプリで開く" })).toHaveCount(0);
    await sec.getByRole("button", { name: "アプリで開く" }).click();
    const link = sec.getByRole("link", { name: "インストールしたアプリで開く" });
    await expect(link).toBeVisible();
    await shot(phone, "srvp-4-links.png");
    const [to, address] = String(await link.getAttribute("href")).split("#aidc=");
    expect(to).toMatch(/^aidc\.app\.\w+:\/\/open$/);
    const at = new URL(decodeURIComponent(String(address)));
    expect(at.pathname).toMatch(/^\/aidc-app\/[\w-]{32}$/);
    const native = { heard: "", closed: false };
    await new Promise<void>((ok, ng) => {
      const q = request({
        host: "127.0.0.1",
        port: at.port,
        path: `${at.pathname}/ws`,
        headers: {
          host: at.host,
          connection: "Upgrade",
          upgrade: "websocket",
          "sec-websocket-version": "13",
          "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
        },
      });
      q.on("upgrade", (_r, s) => {
        s.on("data", (d) => {
          native.heard += d.subarray(2).toString();
        });
        s.on("close", () => {
          native.closed = true;
        });
        s.on("error", () => {});
        ok();
      });
      q.on("response", (r) => ng(new Error(`断られました ${r.statusCode}`)));
      q.on("error", ng);
      q.end();
    });
    await onPc("say('to-app'); 1");
    await expect.poll(() => native.heard).toBe("to-app");

    await sec.getByRole("button", { name: "この画面で開く" }).click();
    await expect(inApp.locator("#me")).toHaveText("前にいた人", { timeout: 20_000 });
    await onPc("say('again'); 1");
    await expect(log).toHaveText("again/");

    // 登録を解くと、スマホはその場で切れ、PC は続く
    const d = (await api<Device[]>(win, "GET", "/api/devices")).find((x) => x.id === asked?.id);
    await api(win, "POST", `/api/devices/${d?.id}/revoke`, { version: d?.version });
    await expect.poll(() => native.closed).toBe(true);
    await onPc("say('gone?'); 1");
    await expect.poll(() => onPc<string>("log.textContent")).toContain("gone?/");
    expect(await onPc<number>("ws.readyState")).toBe(1);
    const inside = phone.frames().find((f) => f.name() !== "" && f !== phone.mainFrame());
    const after = await inside?.evaluate(() => document.getElementById("log")?.textContent).catch(() => "閉じた");
    expect(after ?? "閉じた").not.toContain("gone?");

    await api(win, "DELETE", `/api/projects/${p.id}/try`);
    await expect.poll(() => left()).toEqual([]);
  } finally {
    await app.close();
  }
});

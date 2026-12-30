import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron as electron, expect, type Page, test } from "@playwright/test";

// プレビューをスマホから開く（Q122 の (7)）：画面の枠の中で動き、AIDC にも外にも触れず、記録が次も残り、終えると残さない。
// Tailscale の代わりに aidc-phone.localhost を使う。iPhone と同じ WebKit での確認は spikes/m17/t8 と t9

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

type Bridge = { aidc: { request(m: string, p: string, b?: unknown): Promise<{ status: number; body: never }> } };
const api = <T>(win: Page, method: string, path: string, body?: unknown) =>
  win.evaluate(
    async ([m, p, b]) => (await (window as unknown as Bridge).aidc.request(m as string, p as string, b)).body,
    [method, path, body] as const,
  ) as Promise<T>;

test("プレビュー：スマホの画面の中で動き、AIDC にも外にも触れず、終えると残さない", async () => {
  test.setTimeout(120_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-tryp-"));
  const folder = mkdtempSync(join(tmpdir(), "aidc-e2e-tryp-game-"));
  const hits: string[] = [];
  const outside = createServer((q, r) => {
    hits.push(String(q.url));
    r.setHeader("access-control-allow-origin", "*");
    r.end("x");
  });
  await new Promise<void>((ok) => outside.listen(0, "127.0.0.1", ok));
  const out = `http://127.0.0.1:${(outside.address() as AddressInfo).port}`;
  mkdirSync(join(folder, "game", "assets"), { recursive: true });
  writeFileSync(join(folder, "game", "assets", "m.js"), `document.querySelector("#m").textContent = "動いています";`);
  writeFileSync(
    join(folder, "game", "index.html"),
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>くらげの冒険</title>
<body style="margin:0;background:#dfe9f5"><h1>くらげの冒険</h1><p id="m"></p><img src="${out}/img" alt="">
<script type="module" src="/assets/m.js"></script>
<script>
const R = { before: localStorage.getItem("best"), rtc: typeof RTCPeerConnection, mode: document.compatMode };
localStorage.setItem("best", "42");
const no = (f) => { try { return String(f()); } catch (e) { return e.name; } };
document.cookie = "aidc_device=nise; path=/";
const real = Object.getOwnPropertyDescriptor(Document.prototype, "cookie");
R.cookie = no(() => { real.set.call(document, "aidc_device=nise; path=/"); return "書けた"; });
R.parent = no(() => parent.document.title);
R.path = no(() => { history.pushState({}, "", "/detail"); return "止まらない"; });
const f = document.createElement("iframe");
f.srcdoc = "<script>parent.postMessage('入れ子が動いた','*')</" + "script>";
addEventListener("message", (e) => { if (e.data === "入れ子が動いた") R.nested = true; });
document.body.append(f);
(async () => {
  R.fetch = await fetch("${out}/fetch").then(() => "ok", () => "止められた");
  R.api = await fetch("AIDC_ORIGIN/api/settings", { credentials: "include" }).then((r) => r.status, () => "止められた");
  R.popup = window.open("${out}/popup") ? "開いた" : "止められた";
  await new Promise((ok) => setTimeout(ok, 500));
  R.done = true;
  const go = document.createElement("a"); go.textContent = "外へ"; go.href = "${out}/nav"; go.id = "go"; document.body.append(go);
})();
window.R = R;
</script>`,
  );
  const app = await electron.launch({
    args: [appDir],
    env: {
      ...process.env,
      AIDC_DATA_DIR: dataDir,
      AIDC_AGENT: "replay",
      AIDC_SEED: "sample",
      AIDC_VAULT: "memory",
      AIDC_TAILSCALE: "fake",
    },
  });
  const shot = async (page: Page, name: string) => {
    if (process.env.AIDC_SHOTS) await page.screenshot({ path: join(process.env.AIDC_SHOTS, name) });
  };
  const pid = app.process().pid;
  const left = () => readdirSync(tmpdir()).filter((f) => f.startsWith(`aidc-try-${pid}-`));
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("heading", { name: "AIDC" })).toBeVisible();
    const org = await api<{ departments: { id: string; name: string }[] }>(win, "GET", "/api/org");
    const p = await api<{ id: string; version: number }>(win, "POST", "/api/projects", {
      title: "くらげのゲーム",
      body: "ゲームを作る",
      goal: "遊べる",
      folder,
    });
    await api(win, "POST", `/api/projects/${p.id}/request`, {
      departmentId: org.departments.find((d) => d.name === "企画部")?.id,
      version: p.version,
    });
    const db = new DatabaseSync(join(dataDir, "aidc.sqlite"));
    db.prepare("UPDATE project_runs SET phase = 'completion_review' WHERE project_id = ?").run(p.id);

    // 端末を登録する（流れそのものは phone.spec.ts で確かめている）
    const pairing = await api<{ url: string }>(win, "POST", "/api/devices/pairings");
    const page = join(folder, "game", "index.html");
    writeFileSync(page, readFileSync(page, "utf8").replace("AIDC_ORIGIN", new URL(pairing.url).origin));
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
    const devices = await api<{ id: string; status: string; version: number }[]>(win, "GET", "/api/devices");
    const d = devices.find((x) => x.status === "pending");
    await api(win, "POST", `/api/devices/${d?.id}/approve`, { version: d?.version });

    const tabs = phone.getByRole("navigation", { name: "画面の切り替え" });
    await expect(tabs).toBeVisible({ timeout: 30_000 });
    await tabs.getByRole("button", { name: "プロジェクト" }).click();
    await phone.getByText("くらげのゲーム").first().click();
    const sec = phone.getByRole("region", { name: "プレビュー" });
    await expect(sec).toContainText("個人情報やパスワードを入力しないでください");
    await sec.scrollIntoViewIfNeeded();
    await shot(phone, "tryp-1-detail.png");

    // 押すと、できしだい画面いっぱいに開く。PC には窓を出さない
    const before = app.windows().length;
    await sec.getByRole("button", { name: "プレビュー", exact: true }).click();
    const view = phone.getByRole("dialog", { name: "プレビュー：くらげの冒険" });
    await expect(view).toBeVisible({ timeout: 20_000 });
    const inApp = phone.frameLocator("iframe.tryr-app");
    await expect(inApp.locator("#go")).toBeVisible({ timeout: 20_000 });
    await expect(inApp.locator("#m")).toHaveText("動いています");
    expect(app.windows().length).toBe(before);
    const R = () => inApp.locator("body").evaluate(() => (window as unknown as { R: Record<string, unknown> }).R);
    const r = await R();
    expect(r).toMatchObject({
      before: null,
      rtc: "undefined",
      mode: "CSS1Compat",
      cookie: "SecurityError",
      parent: "SecurityError",
      path: "止まらない",
      fetch: "止められた",
      popup: "止められた",
      done: true,
    });
    expect(r.nested).toBeUndefined();
    expect(r.api).toBe("止められた");
    await shot(phone, "tryp-2-app.png");
    for (const name of ["戻る（動かしたまま）", "再読み込み", "部長に送信", "終了"]) {
      const box = await view.getByRole("button", { name, exact: true }).boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }

    // アプリが保存したものを、読み直しても渡す
    await view.getByRole("button", { name: "再読み込み", exact: true }).click();
    await expect.poll(async () => (await R().catch(() => undefined))?.before, { timeout: 20_000 }).toBe("42");

    // 差し戻して送るときは本人確認を求める。やめると送らない
    await view.getByRole("button", { name: "部長に送信", exact: true }).click();
    const panel = phone.getByRole("complementary", { name: "気づいたことを部長に送信" });
    await panel.getByLabel("どこが、どうなっていてほしいか").fill("題を大きくしてほしい");
    await phone.getByLabel("添えるスクリーンショット").setInputFiles({
      name: "shot.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "base64",
      ),
    });
    await expect(panel.getByRole("img", { name: "添えるスクリーンショット" })).toBeVisible();
    await panel.scrollIntoViewIfNeeded();
    await shot(phone, "tryp-3-panel.png");
    // 承認の依頼は作っていないので、部屋への投稿として届く
    await panel.getByRole("button", { name: "部長に送信", exact: true }).click();
    await expect(panel).toContainText("部長に送信しました");
    expect(readdirSync(join(folder, ".aidc", "CEOの写し"))).toHaveLength(1);
    await panel.getByRole("button", { name: "アプリに戻る" }).click();

    // 戻っても動かしたままにし、PC からも見える。外へのリンクを押しても外へ移らない
    await inApp.locator("#go").click();
    await phone.waitForTimeout(1000);
    await view.getByRole("button", { name: "戻る（動かしたまま）" }).click();
    await expect(sec.getByRole("button", { name: "この画面で開く" })).toBeVisible();
    const info = await api<{ session: { by: string; state: string } }>(win, "GET", `/api/projects/${p.id}/try`);
    expect(info.session).toMatchObject({ state: "ready", by: expect.stringContaining("iPhone") });
    expect(hits).toEqual([]);

    await sec.getByRole("button", { name: "終了", exact: true }).click();
    await expect(sec.getByRole("button", { name: "プレビュー", exact: true })).toBeEnabled();
    await expect.poll(() => left()).toEqual([]);
    expect(existsSync(join(folder, "game", "index.html"))).toBe(true);
    db.close();
  } finally {
    outside.close();
    await app.close();
  }
});

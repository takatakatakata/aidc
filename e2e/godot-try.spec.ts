import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron as electron, expect, type Page, test } from "@playwright/test";

// Godot の Web 版（wasm 約31MB）を「プレビュー」で開く（M19 段階A）。PC の別の窓と、スマホの画面の枠の中の両方。
// Godot の書き出しは大きく Godot の本体も要るため、試験には含めない。spikes/m19/t6-device.mjs と
// Web への書き出し（godot --export-release Web build/web/index.html）を済ませた Mac でだけ動く

const appDir = join(import.meta.dirname, "..", "apps", "desktop");
const folder = join(import.meta.dirname, "..", "spikes", "m19", "out", "t6-project");
const ready = existsSync(join(folder, "build", "web", "index.wasm"));

type Bridge = { aidc: { request(m: string, p: string, b?: unknown): Promise<{ status: number; body: never }> } };
const api = <T>(win: Page, method: string, path: string, body?: unknown) =>
  win.evaluate(
    async ([m, p, b]) => (await (window as unknown as Bridge).aidc.request(m as string, p as string, b)).body,
    [method, path, body] as const,
  ) as Promise<T>;

test("Godot の Web 版を、PC の窓とスマホの画面で動かせる", async () => {
  test.skip(!ready, "Godot の Web 版の書き出しがありません（spikes/m19）");
  test.setTimeout(180_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-godot-"));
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
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("heading", { name: "AIDC" })).toBeVisible();
    const org = await api<{ departments: { id: string; name: string }[] }>(win, "GET", "/api/org");
    const p = await api<{ id: string; version: number }>(win, "POST", "/api/projects", {
      title: "3D の見本",
      body: "ゲームを作る",
      goal: "遊べる",
      folder,
    });
    await api(win, "POST", `/api/projects/${p.id}/request`, {
      departmentId: org.departments.find((d) => d.name === "企画部")?.id,
      version: p.version,
    });
    const db = new DatabaseSync(join(dataDir, "aidc.sqlite"));
    db.prepare("UPDATE project_runs SET phase = 'completion_review', launches = ? WHERE project_id = ?").run(
      JSON.stringify([
        { title: "3D の見本", folder: "build/web", command: "", output: ".", device: "iphone", from: "manager" },
      ]),
      p.id,
    );
    db.close();

    // PC：別の窓で開き、Godot が読み込みを終える（読み込み中の表示が消える）
    const inApp = <T>(js: string) =>
      app.evaluate(
        ({ webContents }, code) =>
          webContents
            .getAllWebContents()
            .find((w) => w.getURL().startsWith("http://127.0.0.1:"))
            ?.executeJavaScript(code),
        js,
      ) as Promise<T>;
    await win.getByRole("button", { name: "プロジェクト一覧", exact: true }).click();
    await win.getByRole("dialog", { name: "プロジェクト" }).getByRole("button", { name: "3D の見本" }).click();
    const sec = win.getByRole("region", { name: "プレビュー" });
    const opened = app.waitForEvent("window", { predicate: (w) => w.url().includes("try=") });
    await sec.getByRole("button", { name: "プレビュー", exact: true }).click();
    const tw = await opened;
    await expect
      .poll(() => inApp<string>("document.getElementById('status') ? 'loading' : 'ok'").catch(() => "none"), {
        timeout: 60_000,
      })
      .toBe("ok");
    await tw.waitForTimeout(1500);
    // アプリは窓の中の別の画面に描くため、その画面を写す
    const png = await app.evaluate(async ({ webContents }) => {
      const w = webContents.getAllWebContents().find((x) => x.getURL().startsWith("http://127.0.0.1:"));
      return (await w?.capturePage())?.toPNG().toString("base64") ?? "";
    });
    expect(png.length).toBeGreaterThan(1000);
    if (process.env.AIDC_SHOTS)
      writeFileSync(join(process.env.AIDC_SHOTS, "godot-1-pc.png"), Buffer.from(png, "base64"));
    await sec.getByRole("button", { name: "終了", exact: true }).click();
    await expect(sec.getByRole("button", { name: "プレビュー", exact: true })).toBeEnabled();

    // スマホ：端末を登録して、画面の枠の中で開く
    const pairing = await api<{ url: string }>(win, "POST", "/api/devices/pairings");
    const phoneOpened = app.waitForEvent("window");
    await app.evaluate(({ BrowserWindow }, url) => {
      const w = new BrowserWindow({ width: 393, height: 852, webPreferences: { partition: "phone" } });
      w.webContents.setUserAgent(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1",
      );
      void w.loadURL(url);
    }, pairing.url);
    const phone = await phoneOpened;
    await phone.waitForLoadState();
    await phone.getByRole("button", { name: "登録を申し込む" }).click();
    await expect(phone.getByText("PCの許可を待っています")).toBeVisible();
    const devices = await api<{ id: string; status: string; version: number }[]>(win, "GET", "/api/devices");
    const d = devices.find((x) => x.status === "pending");
    await api(win, "POST", `/api/devices/${d?.id}/approve`, { version: d?.version });
    const tabs = phone.getByRole("navigation", { name: "画面の切り替え" });
    await expect(tabs).toBeVisible({ timeout: 30_000 });
    await tabs.getByRole("button", { name: "プロジェクト" }).click();
    await phone.getByText("3D の見本").first().click();
    const psec = phone.getByRole("region", { name: "プレビュー" });
    await psec.getByRole("button", { name: "プレビュー", exact: true }).click();
    await expect(phone.getByRole("dialog", { name: /プレビュー/ })).toBeVisible({ timeout: 30_000 });
    const frame = phone.frameLocator("iframe.tryr-app");
    await expect(frame.locator("canvas")).toBeVisible({ timeout: 30_000 });
    await expect(frame.locator("#status")).toHaveCount(0, { timeout: 60_000 });
    await phone.waitForTimeout(1500);
    await shot(phone, "godot-2-phone.png");
  } finally {
    await app.close();
  }
});

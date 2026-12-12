import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ElectronApplication, _electron as electron, expect, type Page, test } from "@playwright/test";

// タブレット（M11②）：iPad の大きさで、iPad の Safari と同じく Mac と名乗り、タッチできる点を5つにしたブラウザーで
// PCに出したQRコードの URL を開き、登録するとPCと同じ構成（オフィス・ツールバー）が出ることを確かめる。
// 本人確認の求め方、PCでだけ行う操作が出ず実行サービスでも断られること、業務履歴の「タブレット（iPad）」も確かめる。
// Tailscale の代わりに aidc-phone.localhost を使う（AIDC_TAILSCALE=fake）。http のためパスキーでの確認そのものは通らない

const appDir = join(import.meta.dirname, "..", "apps", "desktop");
const IPAD_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Safari/605.1.15";

type Bridge = { aidc: { request(m: string, p: string, b?: unknown): Promise<{ status: number; body: never }> } };
const api = <T>(win: Page, method: string, path: string, body?: unknown) =>
  win.evaluate(
    async ([m, p, b]) => (await (window as unknown as Bridge).aidc.request(m as string, p as string, b)).body,
    [method, path, body] as const,
  ) as Promise<T>;

/** iPad に見立てたウィンドウで url を開く（画面の大きさ・名乗り・タッチできる点の数） */
async function openIPad(app: ElectronApplication, url: string, width: number, height: number) {
  const opened = app.waitForEvent("window");
  await app.evaluate(
    ({ BrowserWindow }, [url, width, height, ua]) => {
      const w = new BrowserWindow({ width, height, useContentSize: true, webPreferences: { partition: "tablet" } });
      w.webContents.setUserAgent(ua);
      void w.loadURL(url);
    },
    [url, width, height, IPAD_UA] as const,
  );
  const page = await opened;
  await page.waitForLoadState();
  // 画面の大きさをiPadにし、タッチできる点を5つにして開き直す（iPad の Safari と同じく、Mac と名乗るがタッチできる）
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 0,
    height: 0,
    deviceScaleFactor: 0,
    mobile: false,
    screenWidth: width,
    screenHeight: height,
  });
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await page.reload();
  await page.waitForLoadState();
  return page;
}

test("タブレット：登録するとPCと同じ構成で開き、影響の大きい操作の前に本人確認を求め、PCでだけ行う操作は出さない", async () => {
  test.setTimeout(150_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-tablet-"));
  const app = await electron.launch({
    args: [appDir],
    env: {
      ...process.env,
      AIDC_DATA_DIR: dataDir,
      AIDC_AGENT: "replay",
      AIDC_SEED: "sample",
      AIDC_REPLAY_SCENARIO: "m2-flow",
      AIDC_TAILSCALE: "fake",
    },
  });
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible();

    // PCで依頼し、部長の計画書の確認を受信箱に届かせる
    const org = await api<{ departments: { id: string; name: string }[] }>(win, "GET", "/api/org");
    const dept = org.departments.find((d) => d.name === "企画部");
    const p = await api<{ id: string; version: number }>(win, "POST", "/api/projects", {
      title: "新人向けに『良い議事録の書き方』を1ページにまとめる",
      body: "要点・決定事項・宿題の書き分けが分かる手引きを作る",
      goal: "A4で1ページ",
    });
    await api(win, "POST", `/api/projects/${p.id}/request`, { departmentId: dept?.id, version: p.version });

    // PCで登録用のQRコードを出す
    await win.getByRole("navigation", { name: "ツールバー" }).getByRole("button", { name: "設定" }).click();
    await win.getByRole("button", { name: "スマホ・タブレットからの操作" }).click();
    await win.getByRole("button", { name: "端末を追加" }).click();
    await expect(win.locator(".pair-qr")).toBeVisible();
    const pairing = await api<{ url: string }>(win, "POST", "/api/devices/pairings");

    // iPad（横向き 1133×744）で開く。Mac と名乗っても、タッチできる点の数で iPad と見分けて端末名の初期値にする
    const tablet = await openIPad(app, pairing.url, 1133, 744);
    await expect(tablet.getByLabel("端末名")).toHaveValue("iPad");
    await tablet.getByRole("button", { name: "登録を申し込む" }).click();
    await expect(tablet.getByText("PCの許可を待っています")).toBeVisible();
    await expect(win.getByText("「iPad」（タブレット）が登録を申し込んでいます")).toBeVisible();
    await win.getByRole("button", { name: "許可する" }).click();
    await expect(win.getByRole("cell", { name: "タブレット" })).toBeVisible();

    // PCと同じ構成：オフィスの社員とツールバー。スマホの下のタブ・初回の案内・アップデートは出さない
    await expect(tablet.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible({ timeout: 30_000 });
    const dock = tablet.getByRole("navigation", { name: "ツールバー" });
    await expect(dock).toBeVisible();
    await expect(tablet.getByRole("navigation", { name: "画面の切り替え" })).toHaveCount(0);
    await expect(tablet.getByRole("dialog")).toHaveCount(0);
    expect(await tablet.evaluate(() => document.documentElement.className)).toContain("tablet");

    // 設定：この端末とオフィス表示は出し、PCでだけ変更する項目は出さない
    await dock.getByRole("button", { name: "設定" }).click();
    await expect(tablet.getByRole("heading", { name: "この端末" })).toBeVisible();
    await expect(tablet.getByText("iPad", { exact: true })).toBeVisible();
    await expect(tablet.getByRole("button", { name: "パスキーを登録する" })).toBeVisible();
    await expect(tablet.getByRole("button", { name: "オフィス表示" })).toBeVisible();
    for (const name of ["AI接続", "アクセス権限", "スマホ・タブレットからの操作", "データ管理", "初回設定手順"])
      await expect(tablet.getByRole("button", { name, exact: true })).toHaveCount(0);
    await tablet.getByRole("button", { name: "閉じる", exact: true }).click();

    // PCでだけ行う操作は、実行サービスでも断られる
    const refused = await tablet.evaluate(async () => {
      const res = await fetch("/api/devices/pairings", { method: "POST", credentials: "same-origin" });
      return { status: res.status, body: (await res.json()) as { error: string } };
    });
    expect(refused).toEqual({ status: 403, body: { error: "端末の登録はPCで行います" } });

    // 計画書の確認が届いたら、Message で承認しようとすると本人確認を求める。やめると操作は行わない
    await dock.getByRole("button", { name: /^Message/ }).click();
    await expect(tablet.getByRole("article", { name: /^計画書の確認/ })).toBeVisible({ timeout: 60_000 });
    await tablet.getByRole("button", { name: "計画書を確認する" }).click();
    await tablet.getByRole("button", { name: /^承認する/ }).click();
    const dialog = tablet.getByRole("dialog", { name: "本人確認" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "パスキーを登録する" })).toBeVisible();
    await dialog.getByRole("button", { name: "やめる" }).click();
    await expect(tablet.getByText("本人確認をやめました。操作は行っていません")).toBeVisible();

    // タブレットからの操作は、業務履歴に「タブレット（iPad）」と残る
    const made = await tablet.evaluate(async () => {
      const res = await fetch("/api/projects", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "iPadから作ったプロジェクト", body: "書く", goal: "1ページ" }),
      });
      return res.status;
    });
    expect(made).toBe(201);
    const history = await api<{ items: { summary: string; device: string | null }[] }>(
      win,
      "GET",
      `/api/history?q=${encodeURIComponent("iPadから作ったプロジェクト")}`,
    );
    expect(history.items.map((e) => e.device)).toContain("タブレット（iPad）");
    await tablet.close();

    // 縦向き（744×1133）で開き直しても、PCと同じ構成で出る
    const portrait = await openIPad(app, pairing.url.replace(/#.*$/, ""), 744, 1133);
    await expect(portrait.getByRole("navigation", { name: "ツールバー" })).toBeVisible({ timeout: 30_000 });
    await expect(portrait.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible();
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

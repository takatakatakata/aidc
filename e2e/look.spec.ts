import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ElectronApplication, _electron as electron, expect, type Page, test } from "@playwright/test";

// 見た目を選ぶ（要件 Q107）：パーツの絵と色を選び、固定したところを変えずにおまかせで作り直し、社員に使う（PC・スマホ）。
// AIDC_SHOTS に置き場を指定すると、途中の画面を画像で残す

const appDir = join(import.meta.dirname, "..", "apps", "desktop");
type Look = { parts: Record<string, string>; fixed: string[] };
type Org = { employees: { id: string; handle: string; appearance: Look }[] };
type Bridge = { aidc: { request(m: string, p: string, b?: unknown): Promise<{ status: number; body: never }> } };
const api = <T>(win: Page, method: string, path: string, body?: unknown) =>
  win.evaluate(
    async ([m, p, b]) => (await (window as unknown as Bridge).aidc.request(m as string, p as string, b)).body,
    [method, path, body] as const,
  ) as Promise<T>;
const lookOf = async (win: Page, handle: string) =>
  (await api<Org>(win, "GET", "/api/org")).employees.find((e) => e.handle === handle)?.appearance as Look;
const shot = async (page: Page, name: string) => {
  if (process.env.AIDC_SHOTS) await page.screenshot({ path: join(process.env.AIDC_SHOTS, `${name}.png`) });
};

async function launch(): Promise<{ app: ElectronApplication; win: Page; done(): Promise<void> }> {
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-look-"));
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
  const win = await app.firstWindow();
  await expect(win.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible();
  return {
    app,
    win,
    done: async () => {
      await app.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
const dock = (win: Page) => win.getByRole("navigation", { name: "ツールバー" });

test("パーツの絵と色を選んで見た目を作り、固定したところはおまかせで変わらず、1つ戻せる", async () => {
  const { win, done } = await launch();
  try {
    await dock(win).getByRole("button", { name: "人事", exact: true }).click();
    await win.getByRole("button", { name: "新規雇用" }).click();
    await win.locator("#h-name").fill("北村 セナ");
    await win.getByRole("button", { name: "見た目を選ぶ" }).click();
    const pick = win.getByRole("dialog", { name: "見た目を選ぶ" });
    const part = (name: string, group: string) =>
      pick.getByRole("group", { name: group, exact: true }).getByRole("button", { name, exact: true });

    await part("三つ編み", "髪型").click();
    await expect(part("三つ編み", "髪型")).toHaveAttribute("aria-pressed", "true");
    await pick.getByRole("button", { name: "髪の色 栗色" }).click();
    await shot(win, "pc-hair");
    await pick.getByRole("tab", { name: "服", exact: true }).click();
    await part("和服", "服").click();
    await expect(pick.getByText("「和服」は足元まであるため選べません")).toBeVisible();
    await shot(win, "pc-outfit");
    await part("エプロン", "服").click();
    await pick.getByRole("button", { name: "1つ戻す" }).click();
    await expect(part("和服", "服")).toHaveAttribute("aria-pressed", "true");
    await pick.getByRole("tab", { name: "顔", exact: true }).click();
    await part("たれ目", "目").click();
    await shot(win, "pc-face");
    await pick.getByRole("tab", { name: "小物", exact: true }).click();
    // 動物の耳は髪の色にそろい、色を選ぶと変わる
    await part("うさ耳", "頭").click();
    await shot(win, "pc-ears");
    await pick.getByRole("button", { name: "頭の小物の色 白" }).click();
    await expect(pick.getByRole("button", { name: "頭の小物の色 白" })).toHaveAttribute("aria-pressed", "true");
    await shot(win, "pc-ears-white");
    await pick.getByRole("button", { name: "頭の小物の色を固定中" }).click();
    await part("ベレー帽", "頭").click();
    await pick.getByRole("button", { name: "頭を固定中" }).click();
    await expect(pick.getByRole("button", { name: "頭を固定" })).toBeVisible();
    await shot(win, "pc-items");

    // 固定した髪型・髪の色・服・目は、何度作り直しても変わらない
    for (let i = 0; i < 8; i++) await pick.getByRole("button", { name: "おまかせで作る" }).click();
    await expect(pick.getByRole("button", { name: "メガネを固定" })).toBeVisible();
    await pick.getByRole("button", { name: "この見た目にする" }).click();

    // 選ぶ前に書いた名前は残っている
    await expect(win.locator("#h-name")).toHaveValue("北村 セナ");
    await expect(win.getByRole("img", { name: /^見た目：/ })).toBeVisible();
    await shot(win, "pc-form");
    await win.locator("#h-id").fill("sena");
    await win.getByRole("dialog", { name: "新規雇用" }).getByRole("button", { name: "雇用", exact: true }).click();
    await expect(win.getByRole("dialog").getByText("@sena").first()).toBeVisible();
    const look = await lookOf(win, "sena");
    expect(look.parts).toMatchObject({ style: "三つ編み", hair: "#8f4a36", outfit: "和服", eyes: "たれ目" });
    expect([...look.fixed].sort()).toEqual(["eyes", "hair", "outfit", "style"]);

    // 編集で開き、キャンセルすると変わらない
    await win.getByRole("button", { name: "編集", exact: true }).click();
    await win.getByRole("button", { name: "見た目を選ぶ" }).click();
    await part("アフロ", "髪型").click();
    await win.keyboard.press("Escape");
    await win.getByRole("button", { name: "保存", exact: true }).click();
    await expect(win.getByRole("dialog").getByText("@sena").first()).toBeVisible();
    expect(await lookOf(win, "sena")).toEqual(look);
    await shot(win, "pc-detail");
  } finally {
    await done();
  }
});

test("編集では「この見た目にする」で社員に保存され、ほかの入力は残る", async () => {
  const { win, done } = await launch();
  try {
    const org = () =>
      api<{ employees: { id: string; handle: string; name: string; version: number }[] }>(win, "GET", "/api/org");
    const ceo = (await org()).employees.find((e) => e.handle === "ceo");
    const detail = () => api<{ name: string; version: number }>(win, "GET", `/api/employees/${ceo?.id}`);
    const name = (await detail()).name;
    const pick = win.getByRole("dialog", { name: "見た目を選ぶ" });
    const style = (v: string) =>
      pick.getByRole("group", { name: "髪型", exact: true }).getByRole("button", { name: v, exact: true });

    await dock(win).getByRole("button", { name: "人事", exact: true }).click();
    await win.getByRole("dialog").getByText("@ceo").first().click();
    await win.getByRole("button", { name: "編集", exact: true }).click();
    await win.locator("#h-name").fill("書きかけの名前");
    await win.getByRole("button", { name: "見た目を選ぶ" }).click();
    await style("ミディアム").click();
    await shot(win, "pc-medium");
    await pick.getByRole("button", { name: "この見た目にする" }).click();
    await expect(win.getByText("見た目を保存しました")).toBeVisible();
    expect((await lookOf(win, "ceo")).parts.style).toBe("ミディアム");
    // 名前はまだ保存されていないが、入力欄には残っている
    expect((await detail()).name).toBe(name);
    await expect(win.locator("#h-name")).toHaveValue("書きかけの名前");
    await shot(win, "pc-saved");

    // 選んでいる間にほかの端末で変わったら保存せず、読み直すと保存できる（選んだ見た目は残る）
    await win.getByRole("button", { name: "見た目を選ぶ" }).click();
    await style("ウルフ").click();
    await api(win, "PATCH", `/api/employees/${ceo?.id}`, { name: "別の端末", version: (await detail()).version });
    await pick.getByRole("button", { name: "この見た目にする" }).click();
    await expect(pick.getByRole("alert")).toBeVisible();
    await shot(win, "pc-stale");
    expect((await lookOf(win, "ceo")).parts.style).toBe("ミディアム");
    await pick.getByRole("button", { name: "最新の状態に更新" }).click();
    await expect(pick.getByRole("alert")).toBeHidden();
    await expect(style("ウルフ")).toHaveAttribute("aria-pressed", "true");
    await pick.getByRole("button", { name: "この見た目にする" }).click();
    await expect(win.locator("#h-name")).toHaveValue("別の端末");
    expect((await lookOf(win, "ceo")).parts.style).toBe("ウルフ");

    // 見た目を保存した後も、続けて「保存する」で残りを保存できる
    await win.locator("#h-name").fill("新しい名前");
    await win.getByRole("button", { name: "保存", exact: true }).click();
    await expect.poll(async () => (await detail()).name).toBe("新しい名前");
  } finally {
    await done();
  }
});

test("スマホでも見た目を選べる（横にはみ出さず、押せる場所は44px以上）", async () => {
  test.setTimeout(120_000);
  const { app, win, done } = await launch();
  try {
    await dock(win).getByRole("button", { name: "設定" }).click();
    await win.getByRole("tab", { name: "モバイル" }).click();
    await win.getByRole("button", { name: "端末を追加" }).click();
    await expect(win.locator(".pair-qr")).toBeVisible();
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
    // 画面の大きさもiPhoneにして開き直す（端末の種類は、登録するときの画面の短い辺で決まる）
    const cdp = await phone.context().newCDPSession(phone);
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 0,
      height: 0,
      deviceScaleFactor: 0,
      mobile: false,
      screenWidth: 393,
      screenHeight: 852,
    });
    await phone.reload();
    await phone.waitForLoadState();
    await phone.getByRole("button", { name: "登録を申し込む" }).click();
    await win.getByRole("button", { name: "許可", exact: true }).click();
    const tabs = phone.getByRole("navigation", { name: "画面の切り替え" });
    await tabs.getByRole("button", { name: "人事" }).click({ timeout: 30_000 });
    await phone.getByRole("button", { name: "新規雇用" }).first().click();
    await shot(phone, "phone-form");
    await phone.getByRole("button", { name: "見た目を選ぶ" }).click();
    const pick = phone.getByRole("dialog", { name: "見た目を選ぶ" });
    await expect(pick.getByRole("img", { name: "できあがりの見た目" })).toBeVisible();
    await shot(phone, "phone-hair");
    for (const name of ["髪", "顔", "服", "小物"]) {
      await pick.getByRole("tab", { name, exact: true }).click();
      expect(await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
      const small = await pick.getByRole("button").evaluateAll((list) =>
        list
          .filter((b) => !b.classList.contains("sw-c") && b.getClientRects().length > 0)
          .map((b) => ({
            name: b.textContent,
            // 「?」は、押せる範囲を ::after で広げている
            h: Math.max(
              b.getBoundingClientRect().height,
              Number.parseFloat(getComputedStyle(b, "::after").height) || 0,
            ),
          }))
          .filter((b) => b.h < 44),
      );
      expect(small).toEqual([]);
    }
    await pick.getByRole("button", { name: "ベレー帽" }).scrollIntoViewIfNeeded();
    await pick.getByRole("button", { name: "ベレー帽" }).click();
    // パーツを下まで流しても、できあがりが見えている
    await expect(pick.getByRole("img", { name: "できあがりの見た目" })).toBeInViewport();
    await shot(phone, "phone-items");
    await pick.getByRole("button", { name: "うさ耳" }).click();
    await shot(phone, "phone-ears");
    await pick.getByRole("button", { name: "この見た目にする" }).click();
    await expect(phone.getByRole("img", { name: /^見た目：/ })).toBeVisible();
    await shot(phone, "phone-done");
    // 部署の権限の一覧は、社員ごとに権限を縦に並べる（Q121）。横にはみ出さず、押せる場所は44px以上
    await phone.reload();
    await phone.waitForLoadState();
    await tabs.getByRole("button", { name: "人事" }).click({ timeout: 30_000 });
    await phone.getByRole("tab", { name: "部署", exact: true }).click();
    await phone
      .getByRole("navigation", { name: "部署" })
      .getByRole("button", { name: /企画部/ })
      .click();
    await phone.getByRole("button", { name: "権限を変更", exact: true }).click();
    const caps = phone.getByRole("region", { name: "企画部の権限" });
    await caps.scrollIntoViewIfNeeded();
    await expect(caps.getByRole("checkbox", { name: "高橋 美咲：Bash" })).toBeChecked();
    expect(await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    const cells = await caps.locator("label").evaluateAll((list) => list.map((l) => l.getBoundingClientRect().height));
    expect(Math.min(...cells)).toBeGreaterThanOrEqual(44);
    await caps.evaluate((el) => el.scrollIntoView({ block: "start" }));
    await shot(phone, "phone-caps");
  } finally {
    await done();
  }
});

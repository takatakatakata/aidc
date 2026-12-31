import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Locator,
  type Page,
  test,
} from "@playwright/test";
import { officeRoom, officeSeat, officeState } from "./ui.ts";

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
    await win.getByRole("tab", { name: "モバイル" }).click();
    await win.getByRole("button", { name: "端末を追加" }).click();
    await expect(win.locator(".pair-qr")).toBeVisible();
    const pairing = await api<{ url: string }>(win, "POST", "/api/devices/pairings");

    // iPad（横向き 1133×744）で開く。Mac と名乗っても、タッチできる点の数で iPad と見分けて端末名の初期値にする
    const tablet = await openIPad(app, pairing.url, 1133, 744);
    await expect(tablet.getByLabel("端末名")).toHaveValue("iPad");
    await tablet.getByRole("button", { name: "登録を申し込む" }).click();
    await expect(tablet.getByText("PCの許可を待っています")).toBeVisible();
    await expect(win.getByText("「iPad」（タブレット）が登録を申し込んでいます")).toBeVisible();
    await win.getByRole("button", { name: "許可", exact: true }).click();
    await expect(win.getByRole("cell", { name: "タブレット" })).toBeVisible();

    // PCと同じ構成：オフィスの社員とツールバー。スマホの下のタブ・初回の案内・アップデートは出さない
    await expect(tablet.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible({ timeout: 30_000 });
    const dock = tablet.getByRole("navigation", { name: "ツールバー" });
    await expect(dock).toBeVisible();
    await expect(tablet.getByRole("navigation", { name: "画面の切り替え" })).toHaveCount(0);
    await expect(tablet.getByRole("dialog")).toHaveCount(0);
    expect(await tablet.evaluate(() => document.documentElement.className)).toContain("tablet");

    // 設定：この端末と表示は出し、PCでだけ変更する項目は出さない
    await dock.getByRole("button", { name: "設定" }).click();
    await expect(tablet.getByRole("heading", { name: "この端末" })).toBeVisible();
    await expect(tablet.getByText("iPad", { exact: true })).toBeVisible();
    await expect(tablet.getByRole("button", { name: "パスキーを登録" })).toBeVisible();
    await expect(tablet.getByRole("tab")).toHaveText([
      "緊急時の制限",
      "実行",
      "この端末",
      "会社",
      "表示",
      "通知",
      "アプリ",
    ]);
    // 緊急時の制限では、強める変更だけができる
    await tablet.getByRole("tab", { name: "緊急時の制限" }).click();
    await expect(tablet.getByRole("radio", { name: /^強化/ })).toBeEnabled();
    await expect(tablet.getByRole("radio", { name: /^すべて禁止/ })).toBeEnabled();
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
    await tablet.getByRole("button", { name: "計画書を確認" }).click();
    await tablet.getByRole("button", { name: /^承認/ }).click();
    const dialog = tablet.getByRole("dialog", { name: "本人確認" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "パスキーを登録" })).toBeVisible();
    await dialog.getByRole("button", { name: "キャンセル", exact: true }).click();
    await expect(tablet.getByText("本人確認をキャンセルしました。操作は行っていません")).toBeVisible();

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

/** 指の操作を CDP で送る（タッチを有効にしたウィンドウで、指のポインターイベントになる） */
async function fingers(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type: "touchStart" | "touchMove" | "touchEnd", pts: [number, number][]) =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: pts.map(([x, y], id) => ({ x, y, id, radiusX: 4, radiusY: 4 })),
    });
  return {
    async tap(x: number, y: number) {
      await send("touchStart", [[x, y]]);
      await send("touchEnd", []);
    },
    /** 1本指で from から to へ動かす */
    async drag(from: [number, number], to: [number, number]) {
      await send("touchStart", [from]);
      for (let i = 1; i <= 8; i++)
        await send("touchMove", [[from[0] + ((to[0] - from[0]) * i) / 8, from[1] + ((to[1] - from[1]) * i) / 8]]);
      await send("touchEnd", []);
    },
    /** 2本指で、中心 c から指の間を d0 から d1 に変える */
    async pinch(c: [number, number], d0: number, d1: number) {
      const at = (d: number): [number, number][] => [
        [c[0] - d / 2, c[1]],
        [c[0] + d / 2, c[1]],
      ];
      await send("touchStart", at(d0));
      for (let i = 1; i <= 8; i++) await send("touchMove", at(d0 + ((d1 - d0) * i) / 8));
      await send("touchEnd", []);
    },
  };
}

type View = { scale: number; panX: number; panY: number };
const viewOf = (page: Page) =>
  page.evaluate(() => {
    const e = (window as unknown as { __aidcOffice: View }).__aidcOffice;
    return { scale: e.scale, panX: e.panX, panY: e.panY };
  });

const center = async (scope: Page | Locator, name: string | RegExp) => {
  const b = await scope.getByRole("button", { name }).first().boundingBox();
  if (!b) throw new Error(`見つかりません：${name}`);
  return [b.x + b.width / 2, b.y + b.height / 2] as [number, number];
};

test("タブレット：指で社員を選び、2本指で拡大・縮小し、Message を動かして返信できる。押せる場所は44pt以上", async () => {
  test.setTimeout(150_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-tablet-touch-"));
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
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible();
    const pairing = await api<{ url: string; device: { id: string } }>(win, "POST", "/api/devices/pairings");
    const tablet = await openIPad(app, pairing.url, 1133, 744);
    await tablet.getByRole("button", { name: "登録を申し込む" }).click();
    const list = await api<{ id: string; version: number; status: string }[]>(win, "GET", "/api/devices");
    const d = list.find((x) => x.status === "pending");
    await api(win, "POST", `/api/devices/${d?.id}/approve`, { version: d?.version });
    await expect(tablet.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible({ timeout: 30_000 });
    const touch = await fingers(tablet);

    // 押せる場所は44pt以上（ツールバー、オフィスの拡大・縮小）
    const sizes = await tablet.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>(".dock button, .of-zoom button")].map((el) => {
        const r = el.getBoundingClientRect();
        return { name: el.textContent || el.getAttribute("aria-label"), w: r.width, h: r.height };
      }),
    );
    for (const s of sizes) expect(s.h, `${s.name} の高さ`).toBeGreaterThanOrEqual(44);
    for (const s of sizes) expect(s.w, `${s.name} の幅`).toBeGreaterThanOrEqual(44);

    // 1回のタップで社員を選ぶ（全体の表示では絵が小さいので、押した位置に最も近い社員を選ぶ）
    await tablet.waitForTimeout(500);
    const [px, py] = await center(tablet, "高橋 美咲（部長）");
    await touch.tap(px, py);
    await expect(tablet.getByRole("button", { name: "全体に戻る" })).toBeVisible();
    await touch.tap(...(await center(tablet, "全体を表示")));
    await expect(tablet.getByRole("button", { name: "全体に戻る" })).toHaveCount(0);

    // 2本指で拡大・縮小する（ページ全体は拡大しない）
    await tablet.waitForTimeout(800);
    const before = await viewOf(tablet);
    await touch.pinch([560, 330], 100, 200);
    const zoomed = await viewOf(tablet);
    expect(zoomed.scale / before.scale).toBeGreaterThan(1.8);
    expect(await tablet.evaluate(() => window.visualViewport?.scale ?? 1)).toBe(1);
    // 拡大した後に、指を離した場所で社員が選ばれていない
    await expect(tablet.getByRole("button", { name: "全体に戻る" })).toHaveCount(0);
    // 1本指のドラッグで動かす
    await touch.drag([500, 300], [400, 250]);
    const panned = await viewOf(tablet);
    expect(Math.round(panned.panX - zoomed.panX)).toBe(-100);
    expect(Math.round(panned.panY - zoomed.panY)).toBe(-50);
    await expect(tablet.getByRole("button", { name: "全体に戻る" })).toHaveCount(0);
    // ボタンでも拡大・縮小できる
    await touch.tap(...(await center(tablet, "縮小")));
    expect((await viewOf(tablet)).scale).toBeLessThan(panned.scale);

    // レイアウトの変更：社員は指でつかんで席を入れ替え、部署は札を押して行き先を押す。変更中も2本指で拡大できる
    await touch.tap(...(await center(tablet, "全体を表示")));
    await tablet.waitForTimeout(800);
    await touch.tap(...(await center(tablet, "レイアウトを変更")));
    const bar = tablet.getByRole("region", { name: "レイアウトの変更" });
    await expect(bar).toBeVisible();
    for (const b of await bar.getByRole("button").all())
      expect((await b.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    const seats0 = (await officeState(tablet)).seats;
    const [ax, ay] = await officeSeat(tablet, "小林 蓮");
    const [bx, by, scale] = await officeSeat(tablet, "山本 大和");
    const k = Math.max(1.8, scale * 1.25);
    await touch.drag([ax, ay], [bx + 6 * k, by - 10 * k]);
    await expect(bar.getByText("小林 蓮と山本 大和を入れ替えました")).toBeVisible();
    const still = await viewOf(tablet);
    await touch.pinch([ax, ay], 80, 120);
    expect((await viewOf(tablet)).scale).toBeGreaterThan(still.scale * 1.2);
    await touch.tap(...(await center(tablet, "全体を表示")));
    await tablet.waitForTimeout(800);
    await touch.tap(...(await center(tablet, "企画部の部屋")));
    await expect(bar.getByText("企画部の移動先を選びます")).toBeVisible();
    await touch.tap(...(await officeRoom(tablet, 1)));
    await touch.tap(...(await center(bar, "保存")));
    await expect(tablet.getByText("レイアウトを保存しました")).toBeVisible();
    // PC でも同じ配置になる
    await expect.poll(async () => (await officeState(win)).rooms).toEqual({ 企画部: 1 });
    const seats1 = (await officeState(win)).seats;
    expect(seats1["小林 蓮"]).toBe(seats0["山本 大和"]);
    expect(seats1["山本 大和"]).toBe(seats0["小林 蓮"]);

    // Message：見出しで動かし、左の端をつかんで広げ、部署の部屋で返信する
    await touch.tap(...(await center(tablet, /^Message/)));
    const panel = tablet.getByRole("region", { name: "Message" });
    await expect(panel).toBeVisible();
    const box0 = await panel.boundingBox();
    if (!box0) throw new Error("Message がありません");
    await touch.drag([box0.x + 120, box0.y + 22], [box0.x + 20, box0.y + 72]);
    const box1 = await panel.boundingBox();
    expect(Math.round((box1?.x ?? 0) - box0.x)).toBe(-100);
    expect(Math.round((box1?.y ?? 0) - box0.y)).toBe(50);
    // 端は外側に30pt・内側に14pt、つかめる（パネルの外を押してもつかめる）
    if (!box1) throw new Error("Message がありません");
    await touch.drag([box1.x - 20, box1.y + box1.height / 2], [box1.x - 120, box1.y + box1.height / 2]);
    const box2 = await panel.boundingBox();
    expect(Math.round((box2?.width ?? 0) - box1.width)).toBe(100);
    const grips = await tablet.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>(".msg .rz, .msg-top .tool")].map((el) => {
        const r = el.getBoundingClientRect();
        return Math.min(r.width, r.height);
      }),
    );
    for (const g of grips) expect(g).toBeGreaterThanOrEqual(44);
    // 下に動かした分を戻す（下端はツールバーに重なるため）
    if (!box2) throw new Error("Message がありません");
    await touch.drag([box2.x + 120, box2.y + 22], [box2.x + 120, box2.y - 28]);
    await touch.tap(...(await center(panel.getByRole("navigation", { name: "部屋" }), /^企画部/)));
    const text = "iPadからの確認です";
    await panel.getByLabel("メッセージ").fill(text);
    await touch.tap(...(await center(panel, "送信")));
    await expect(panel.getByLabel("メッセージ")).toHaveValue("");
    await expect(panel.locator(".timeline").getByText(text)).toBeVisible();
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("タブレット：縦向きと狭い幅。幅が744ptより狭くなるとスマホの構成に切り替え、作成の途中の入力は守る。縦向きではツールバーを折り返す", async () => {
  test.setTimeout(150_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-tablet-width-"));
  const app = await electron.launch({
    args: [appDir],
    env: { ...process.env, AIDC_DATA_DIR: dataDir, AIDC_AGENT: "replay", AIDC_SEED: "sample", AIDC_TAILSCALE: "fake" },
  });
  /** タブレットのウィンドウの幅を変える（iPad で画面を分けたときに見立てる） */
  const resize = (w: number, h: number) =>
    app.evaluate(
      ({ BrowserWindow }, [w, h]) => {
        BrowserWindow.getAllWindows()
          .find((x) => x.webContents.getURL().includes("aidc-phone"))
          ?.setContentSize(w, h);
      },
      [w, h] as const,
    );
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible();
    const pairing = await api<{ url: string }>(win, "POST", "/api/devices/pairings");
    const tablet = await openIPad(app, pairing.url, 1133, 744);
    await tablet.getByRole("button", { name: "登録を申し込む" }).click();
    const list = await api<{ id: string; version: number; status: string }[]>(win, "GET", "/api/devices");
    const d = list.find((x) => x.status === "pending");
    await api(win, "POST", `/api/devices/${d?.id}/approve`, { version: d?.version });
    const dock = tablet.getByRole("navigation", { name: "ツールバー" });
    await expect(dock).toBeVisible({ timeout: 30_000 });

    // 作成の途中で幅を狭めると、下書きに保存するかを尋ねる。「入力に戻る」ではPCと同じ構成のまま
    await dock.getByRole("button", { name: "プロジェクトを作成" }).click();
    const form = tablet.getByRole("dialog", { name: "プロジェクトを作成" });
    await form.getByLabel("プロジェクト名").fill("iPadで書きかけのプロジェクト");
    await resize(500, 744);
    const ask = tablet.getByRole("alertdialog", { name: "入力した内容を下書きに保存しますか？" });
    await expect(ask).toBeVisible();
    await ask.getByRole("button", { name: "入力に戻る" }).click();
    await expect(form.getByLabel("プロジェクト名")).toHaveValue("iPadで書きかけのプロジェクト");
    await expect(dock).toBeVisible();

    // もう一度幅が変わったときに保存すると、スマホの構成に切り替わり、下書きが残っている
    await resize(510, 744);
    await ask.getByRole("button", { name: "下書きに保存して閉じる" }).click();
    const tabs = tablet.getByRole("navigation", { name: "画面の切り替え" });
    await expect(tabs).toBeVisible();
    await expect(dock).toHaveCount(0);
    expect(await tablet.evaluate(() => document.documentElement.className)).toContain("phone");
    await tabs.getByRole("button", { name: "プロジェクト" }).click();
    await tablet.getByRole("button", { name: "プロジェクトを作成" }).first().click();
    await expect(tablet.getByRole("button", { name: "iPadで書きかけのプロジェクト", exact: true })).toBeVisible();

    // 入力を変えていなければ、尋ねずに切り替える。幅を戻すとPCと同じ構成に戻る
    await tabs.getByRole("button", { name: "受信箱" }).click();
    await resize(1133, 744);
    await expect(dock).toBeVisible();
    expect(await tablet.evaluate(() => document.documentElement.className)).toContain("tablet");

    // 縦向き：ツールバーは2段に折り返し、拡大・縮小のボタンと Message はツールバーに重ならない。
    // 横向きに戻しても、Message の入力欄はツールバーに隠れない
    const rects = () =>
      tablet.evaluate(() => {
        const r = (q: string) => document.querySelector(q)?.getBoundingClientRect();
        const d = r(".dock");
        return {
          dockTop: d?.top ?? 0,
          dockH: d?.height ?? 0,
          dockW: d?.width ?? 0,
          zoomBottom: r(".of-zoom")?.bottom ?? 0,
          msgBottom: r(".msg")?.bottom ?? 0,
          w: innerWidth,
        };
      });
    await resize(744, 1133);
    await expect(dock.getByRole("button", { name: "Message" })).toBeVisible();
    await tablet.waitForTimeout(300);
    await dock.getByRole("button", { name: "Message" }).click();
    await expect(tablet.getByRole("region", { name: "Message" })).toBeVisible();
    const portrait = await rects();
    expect(portrait.dockH).toBeGreaterThan(88);
    expect(portrait.dockW).toBeLessThanOrEqual(portrait.w);
    expect(portrait.zoomBottom).toBeLessThanOrEqual(portrait.dockTop);
    expect(portrait.msgBottom).toBeLessThanOrEqual(portrait.dockTop);
    await resize(1133, 744);
    await tablet.waitForTimeout(500);
    const landscape = await rects();
    expect(landscape.dockH).toBeLessThan(88);
    expect(landscape.msgBottom).toBeLessThanOrEqual(landscape.dockTop);
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

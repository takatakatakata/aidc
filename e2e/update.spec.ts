import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";
import { toolbar } from "./ui.ts";

// 新しい版のお知らせ（M10⑥・要件定義書 Q011）：最新リリースの版番号が新しければ左上に示し、設定で止められる。
// 試験では GitHub に問い合わせず、AIDC_UPDATE_LATEST の版を最新に見立てる

const appDir = join(import.meta.dirname, "..", "apps", "desktop");
const version = (JSON.parse(readFileSync(join(appDir, "package.json"), "utf8")) as { version: string }).version;

test("新しい版があれば左上に示し、閉じられる。設定で確認するのを止めると示さない", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-update-"));
  const app = await electron.launch({
    args: [appDir],
    env: {
      ...process.env,
      AIDC_DATA_DIR: dataDir,
      AIDC_AGENT: "replay",
      AIDC_SEED: "sample",
      AIDC_UPDATE_LATEST: "9.9.9",
    },
  });
  try {
    const win = await app.firstWindow();
    const notice = win.getByRole("status").filter({ hasText: `新しい版 9.9.9 があります（現在は ${version}）` });
    await expect(notice).toBeVisible();
    await expect(notice.getByRole("button", { name: "アップデートを開く" })).toBeVisible();

    // 設定 › 初回設定手順にも示す
    await toolbar(win).getByRole("button", { name: "設定" }).click();
    await win.getByRole("button", { name: "初回設定手順", exact: true }).click();
    await expect(win.getByText(`現在の版は ${version} です。新しい版 9.9.9 があります。`)).toBeVisible();

    // 設定 › 実行管理で止めると示さない
    await win.getByRole("button", { name: "実行管理", exact: true }).click();
    await win.getByLabel("新しい版の確認").uncheck();
    await win.getByRole("button", { name: "保存", exact: true }).click();
    await expect(notice).toBeHidden();
    await win.getByLabel("新しい版の確認").check();
    await win.getByRole("button", { name: "保存", exact: true }).click();
    await expect(notice).toBeVisible();
    await win.getByRole("button", { name: "閉じる", exact: true }).click();

    // 閉じた版は、起動し直しても出さない
    await notice.getByRole("button", { name: "お知らせを閉じる" }).click();
    await expect(notice).toBeHidden();
    await win.reload();
    await expect(toolbar(win).getByRole("button", { name: "設定" })).toBeVisible();
    await win.waitForTimeout(500);
    await expect(notice).toBeHidden();
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("メニューの「アップデートを確認…」から、ダウンロードして再起動できる。作業は押すまで進まない", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-updater-"));
  const app = await electron.launch({
    args: [appDir],
    env: {
      ...process.env,
      AIDC_DATA_DIR: dataDir,
      AIDC_AGENT: "replay",
      AIDC_SEED: "sample",
      AIDC_UPDATE_LATEST: "9.9.9",
    },
  });
  try {
    const win = await app.firstWindow();
    await expect(toolbar(win)).toBeVisible();
    const choose = () =>
      app.evaluate(({ Menu }) => {
        const sub = Menu.getApplicationMenu()?.items[0]?.submenu;
        sub?.items.find((i) => i.label === "アップデートを確認…")?.click();
      });
    await choose();
    const sheet = win.getByRole("dialog", { name: "アップデート" });
    await expect(sheet.getByText(`現在の版は ${version} です`)).toBeVisible();
    await expect(sheet.getByRole("heading", { name: "新しい版 9.9.9 があります" })).toBeVisible();
    await expect(sheet.getByText("試験用の変更点")).toBeVisible();
    // もう一度選んでも重ねて開かない
    await choose();
    await expect(sheet).toHaveCount(1);

    await sheet.getByRole("button", { name: "ダウンロード", exact: true }).click();
    await expect(sheet.getByRole("progressbar", { name: "ダウンロードの進み" })).toBeVisible();
    await expect(sheet.getByText("ダウンロードできました。")).toBeVisible();
    expect(existsSync(join(dataDir, "update-restart.json"))).toBe(false);
    // 閉じて開き直しても、取り込んだまま
    await sheet.getByRole("button", { name: "閉じる" }).click();
    await win.getByRole("button", { name: "アップデートを開く" }).click();
    await sheet.getByRole("button", { name: "再起動して更新" }).click();
    // 試験では入れ替えず、更新できなかった結果を示す
    await expect(sheet.getByRole("alert")).toContainText("試験のため入れ替えていません");
    expect(JSON.parse(readFileSync(join(dataDir, "update-restart.json"), "utf8"))).toEqual({
      from: version,
      to: "9.9.9",
    });
    await sheet.getByRole("button", { name: "閉じる" }).click();
    const result = win.getByRole("status").filter({ hasText: "9.9.9 に更新できませんでした" });
    await result.getByRole("button", { name: "お知らせを閉じる" }).click();
    await expect(result).toBeHidden();
    await expect(win.getByRole("status").filter({ hasText: "新しい版 9.9.9 があります" })).toBeVisible();

    // ウィンドウを閉じていても、メニューから開ける
    await win.close();
    const opened = app.waitForEvent("window");
    await choose();
    const again = await opened;
    await expect(again.getByRole("dialog", { name: "アップデート" })).toBeVisible();
    writeFileSync(join(dataDir, "update-blocked"), "");
    await again.getByRole("dialog").getByRole("button", { name: "閉じる" }).click();
    await choose();
    await expect(again.getByText("試験のため入れ替えられません。", { exact: false })).toBeVisible();
    await expect(again.getByRole("button", { name: "ダウンロード", exact: true })).toBeHidden();
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

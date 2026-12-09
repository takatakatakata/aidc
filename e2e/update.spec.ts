import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";
import { toolbar } from "./ui.ts";

// 新しい版のお知らせ（M10⑥・要件定義書 Q011）：最新リリースの版番号が新しければ左上に示し、設定で止められる。
// 試験では GitHub に問い合わせず、AIDC_UPDATE_LATEST の版を最新に見立てる

const appDir = join(import.meta.dirname, "..", "apps", "desktop");
const version = (JSON.parse(readFileSync(join(appDir, "package.json"), "utf8")) as { version: string }).version;

test("新しい版があれば左上に示し、閉じられる。設定で確かめるのを止めると示さない", async () => {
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
    const notice = win.getByRole("status").filter({ hasText: `新しい版 9.9.9 があります（いまは ${version}）` });
    await expect(notice).toBeVisible();
    await expect(notice.getByRole("link", { name: "リリースページを開く" })).toHaveAttribute(
      "href",
      "https://github.com/takatakatakata/aidc/releases/latest",
    );

    // 設定 › 初回設定手順にも示す
    await toolbar(win).getByRole("button", { name: "設定" }).click();
    await win.getByRole("button", { name: "初回設定手順", exact: true }).click();
    await expect(win.getByText(`いまの版は ${version} です。新しい版 9.9.9 があります。`)).toBeVisible();

    // 設定 › 実行管理で止めると示さない
    await win.getByRole("button", { name: "実行管理", exact: true }).click();
    await win.getByLabel("新しい版を確かめる").uncheck();
    await win.getByRole("button", { name: "保存する" }).click();
    await expect(notice).toBeHidden();
    await win.getByLabel("新しい版を確かめる").check();
    await win.getByRole("button", { name: "保存する" }).click();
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

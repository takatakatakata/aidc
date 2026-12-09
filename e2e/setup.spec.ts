import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";
import { toolbar } from "./ui.ts";

// 初回の案内（M10⑤・要件定義書 Q011）：新しい会社で起動すると開き、閉じたら次からは開かない。設定 › 初回設定手順から開き直せる

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

test("新しい会社で起動すると初回の案内が開き、Claude Code・作業フォルダ・使い始め方を順に示す", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-setup-"));
  const launch = () =>
    electron.launch({ args: [appDir], env: { ...process.env, AIDC_DATA_DIR: dataDir, AIDC_AGENT: "replay" } });
  let app = await launch();
  try {
    const win = await app.firstWindow();
    const guide = win.getByRole("dialog", { name: "AIDC を使い始める" });
    await expect(guide).toBeVisible();

    // 手順1：Claude Code の状態（試験では試験用の応答）と、確かめ直すボタン
    await expect(guide.getByText("手順 1 / 3：Claude Code")).toBeVisible();
    await expect(guide.getByText("試験用の応答で動いています（開発用）")).toBeVisible();
    await guide.getByRole("button", { name: "もう一度確かめる" }).click();
    await expect(guide.getByRole("button", { name: "もう一度確かめる" })).toBeEnabled();

    // 手順2：作業フォルダ。選ばなければデータ領域の中で作業する
    await guide.getByRole("button", { name: "次へ" }).click();
    await expect(guide.getByText("手順 2 / 3：作業フォルダ")).toBeVisible();
    await expect(guide.getByText("まだ選んでいません。")).toBeVisible();
    await expect(guide.getByText(dataDir)).toBeVisible();
    await expect(guide.getByRole("button", { name: "場所を選ぶ" })).toBeEnabled();

    // 手順3：使い始め方。閉じたら案内を終える
    await guide.getByRole("button", { name: "次へ" }).click();
    await expect(guide.getByText("手順 3 / 3：使い始める")).toBeVisible();
    await expect(guide.getByRole("button", { name: "部署を開く" })).toBeVisible();
    await guide.getByRole("button", { name: "閉じて始める" }).click();
    await expect(guide).toBeHidden();

    // 設定 › 初回設定手順から開き直せる
    await toolbar(win).getByRole("button", { name: "設定" }).click();
    await win.getByRole("button", { name: "初回設定手順", exact: true }).click();
    await expect(win.getByText("ダウンロードとインストール")).toBeVisible();
    await expect(win.getByText(/いまの状態：試験用の応答で動いています/)).toBeVisible();
    await win.getByRole("button", { name: "初回の案内を開く" }).click();
    await expect(guide).toBeVisible();
    await guide.getByRole("button", { name: "閉じる" }).click();
    await expect(guide).toBeHidden();

    // 起動し直しても、終えた案内は開かない
    await app.close();
    app = await launch();
    const again = await app.firstWindow();
    await expect(toolbar(again).getByRole("button", { name: "設定" })).toBeVisible();
    await again.waitForTimeout(1000);
    await expect(again.getByRole("dialog", { name: "AIDC を使い始める" })).toBeHidden();
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

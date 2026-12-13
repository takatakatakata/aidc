import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";
import { toolbar } from "./ui.ts";

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

// 設定の残りの項目（M7⑥）：実行管理の上限と中断・起動、オフィス表示、アクセス権限
test("実行管理・オフィス表示・アクセス権限を変えると、版に残り、画面と実行に反映する", async () => {
  test.setTimeout(60_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-settings-"));
  const pickDir = realpathSync(mkdtempSync(join(tmpdir(), "aidc-e2e-pick-")));
  const app = await electron.launch({
    args: [appDir],
    env: {
      ...process.env,
      AIDC_DATA_DIR: dataDir,
      AIDC_PICK_DIR: pickDir,
      AIDC_AGENT: "replay",
      AIDC_SEED: "sample",
    },
  });
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("heading", { name: "AIDC" })).toBeVisible();
    await expect(win.locator(".of-plaque", { hasText: "企画部" })).toContainText("待機中");

    // 実行管理
    await win.getByRole("button", { name: "設定", exact: true }).click();
    await win.getByRole("button", { name: "実行管理" }).click();
    await win.getByLabel("1回の作業の時間の上限").fill("45");
    await win.getByRole("button", { name: "すぐに止める" }).click();
    await win.getByRole("button", { name: "中断して待つ" }).click();
    await win.getByLabel("参考の料金の表示").uncheck();
    await win.getByRole("button", { name: "保存する" }).click();
    await expect(win.getByText(/保存しました（設定の版 1）/)).toBeVisible();
    await expect(win.getByRole("cell", { name: "30分 → 45分" })).toBeVisible();
    await expect(win.getByRole("cell", { name: "自動で続ける → 中断して待つ" })).toBeVisible();

    // オフィス表示
    await win.getByRole("button", { name: "オフィス表示" }).click();
    await win.getByLabel("社員の動き").uncheck();
    await win.getByRole("button", { name: "部署名だけ" }).click();
    await win.getByLabel("最初に開くエリア").selectOption({ label: "企画部の部屋" });
    await win.getByRole("button", { name: "依頼済み", exact: true }).click();
    await win.getByRole("button", { name: "保存する" }).click();
    await expect(win.getByText(/オフィスの表示に反映しました/)).toBeVisible();
    await expect(win.getByRole("cell", { name: "オフィス全体 → 企画部" })).toBeVisible();

    // アクセス権限
    await win.getByRole("button", { name: "アクセス権限" }).click();
    await expect(win.getByText("登録していません（制限しない）")).toBeVisible();
    await win.getByRole("button", { name: "場所を加える" }).click();
    await expect(win.getByText(pickDir, { exact: true })).toBeVisible();
    await win.getByLabel("コマンド実行（sandbox の中）").uncheck();
    await win.getByRole("button", { name: "すべて止める" }).click();
    await expect(win.getByRole("cell", { name: "Anthropic（Claude Code の推論）" })).toBeVisible();
    // 安全装置の欄に、内容といまの状態を常に示す（Q113）
    const safety = win.getByRole("region", { name: "安全装置" });
    await expect(safety.getByText("取り返しのつかない操作は断る")).toBeVisible();
    await expect(safety.getByText(/登録した機密値 0 件と、決まった形の値 \d+ 種類を調べます/)).toBeVisible();
    await expect(safety.getByText(/版の印 1日3回まで、書き込み 1時間に30件まで/)).toBeVisible();
    await win.getByRole("button", { name: "保存する" }).click();
    await expect(win.getByText(/次の実行から、この範囲で動かします/)).toBeVisible();
    await expect(
      win.getByRole("cell", {
        name: "Web検索・閲覧、コマンド実行（sandbox の中）、ブラウザでの確認 → Web検索・閲覧、ブラウザでの確認",
      }),
    ).toBeVisible();
    await expect(win.getByRole("cell", { name: `制限しない → ${pickDir}` })).toBeVisible();
    await expect(win.getByRole("cell", { name: "権限のとおり → すべて止める" })).toBeVisible();
    await win.getByRole("button", { name: "閉じる" }).click();

    // 画面への反映：部署の札は部署名だけ、利用枠に料金を出さない、プロジェクト一覧は依頼済みで開く
    await expect(win.locator(".of-plaque", { hasText: "企画部" })).not.toContainText("待機中");
    await win.getByRole("button", { name: /^利用枠/ }).click();
    await expect(win.getByRole("dialog", { name: "利用枠" })).toBeVisible();
    await expect(win.getByRole("columnheader", { name: "参考の料金" })).toHaveCount(0);
    await win.getByRole("button", { name: "閉じる" }).click();
    await toolbar(win).getByRole("button", { name: "プロジェクト一覧" }).click();
    await expect(win.getByRole("button", { name: "依頼済み", exact: true })).toHaveAttribute("aria-pressed", "true");
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(pickDir, { recursive: true, force: true });
  }
});

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

// 使い方 › AIDC が動ける範囲（Q116）：図と、操作ごとのいまの状態が設定 › アクセス権限に合う
test("使い方を開くと、AIDC が動ける範囲といまの状態が設定に合わせて示される", async () => {
  test.setTimeout(60_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-guide-"));
  const app = await electron.launch({
    args: [appDir],
    env: { ...process.env, AIDC_DATA_DIR: dataDir, AIDC_AGENT: "replay", AIDC_SEED: "sample", AIDC_VAULT: "memory" },
  });
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("heading", { name: "AIDC" })).toBeVisible();

    await win.getByRole("button", { name: "使い方", exact: true }).click();
    const sheet = win.getByRole("dialog", { name: "使い方" });
    await expect(sheet.getByRole("heading", { name: "AIDC が動ける範囲" })).toBeVisible();
    await expect(sheet.getByRole("img", { name: "AIDC が動ける範囲の図" })).toBeVisible();
    const row = (name: string) => sheet.getByRole("row").filter({ has: win.getByRole("cell", { name, exact: true }) });
    await expect(row("コマンド実行")).toContainText("使えます（権限を持つ社員）");
    await expect(row("GitHub")).toContainText("登録していません");
    await expect(row("AIへの送信")).toContainText("常に");
    await expect(sheet.locator(".sd-node.off", { hasText: "コマンド" })).toHaveCount(0);

    // ライブラリの取得は初めは選んでいない。選ぶと通す言語が開き、表に言語が出る（Q117）
    await expect(row("ライブラリの取得と手元のサーバー")).toContainText("止めています");
    await sheet.getByRole("button", { name: "設定 › アクセス権限を開く" }).click();
    await win.getByLabel("ライブラリの取得").check();
    const langs = win.getByRole("group", { name: "通す言語" });
    await expect(langs.getByLabel("JavaScript")).toBeChecked();
    await expect(langs.getByLabel("Python")).toBeChecked();
    await expect(langs.getByLabel("Rust")).not.toBeChecked();
    await expect(langs).toContainText("registry.npmjs.org");
    await win.getByRole("button", { name: "保存する" }).click();
    await expect(win.getByText(/保存しました/)).toBeVisible();
    await win.getByRole("button", { name: "戻る" }).click();
    await expect(row("ライブラリの取得と手元のサーバー")).toContainText(
      "使えます（JavaScript、Python。権限を持つ社員）",
    );
    await expect(sheet.locator(".sd-node.off", { hasText: "ライブラリの置き場" })).toHaveCount(0);

    // アクセス権限でコマンド実行を外すと、表と図が止めている表示になる
    await sheet.getByRole("button", { name: "設定 › アクセス権限を開く" }).click();
    await win.getByLabel("コマンド実行（sandbox の中）").uncheck();
    await win.getByRole("button", { name: "保存する" }).click();
    await expect(win.getByText(/保存しました/)).toBeVisible();
    await win.getByRole("button", { name: "戻る" }).click();
    await expect(row("コマンド実行")).toContainText("止めています");
    await expect(sheet.locator(".sd-node.off", { hasText: "コマンド" })).toHaveCount(1);
    await expect(row("ライブラリの取得と手元のサーバー")).toContainText("止めています");
    await sheet.getByRole("button", { name: "閉じる" }).click();
    await expect(sheet).toHaveCount(0);

    // メニューの「ヘルプ › AIDC の使い方」からも開ける
    await app.evaluate(({ Menu }) => {
      const help = Menu.getApplicationMenu()?.items.find((i) => i.label === "ヘルプ");
      help?.submenu?.items.find((i) => i.label === "AIDC の使い方")?.click();
    });
    await expect(sheet.getByRole("heading", { name: "AIDC が動ける範囲" })).toBeVisible();
  } finally {
    await app.close();
  }
});

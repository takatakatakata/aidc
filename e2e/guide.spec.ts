import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

// 使い方 › AIDC が動ける範囲（Q116）：図と、操作ごとのいまの状態が設定 › Claude Code と設定 › アクセス権限に合う
test("使い方を開くと、AIDC が動ける範囲と現在の状態が設定に合わせて示される", async () => {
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
    const row = (name: string) => sheet.getByRole("row").filter({ has: win.getByRole("cell", { name, exact: true }) });
    // 初めに AIDC の考え方：方針と、Claude Code に任せることと AIDC が行うことの分け方
    await expect(sheet.getByRole("heading", { name: "AIDC の考え方" })).toBeVisible();
    await expect(sheet).toContainText("Claude Code でできることは Claude Code に任せ、AIDC は組織の管理に集中する");
    await expect(row("Claude Code に任せること")).toContainText("設定 › Claude Code");
    await expect(row("AIDC が行うこと")).toContainText("組織（部署・役割・社員）");
    await expect(sheet.getByRole("heading", { name: "AIDC が動ける範囲" })).toBeVisible();
    await expect(sheet.getByRole("img", { name: "AIDC が動ける範囲の図" })).toBeVisible();
    // 範囲の表は、Claude Code・AIDC・あなたの行うことに分ける
    for (const g of ["Claude Code が行うこと", "AIDC が行うこと（設定", "あなたが行うこと"]) {
      await expect(sheet.getByRole("columnheader", { name: g })).toBeVisible();
    }
    // サンドボックスの既定は「広い」（Q124）。コマンドからどこへでも通信できることを図にも示す
    await expect(row("Bash")).toContainText("使えます（権限を持つ社員。既定のサンドボックス：広い）");
    await expect(sheet.locator(".sd-node", { hasText: "インターネット" })).toContainText("「広い」ではどこへでも");
    await expect(row("GitHub")).toContainText("登録していません");
    await expect(row("AIへの送信")).toContainText("常に");
    await expect(sheet.locator(".sd-node.off", { hasText: "コマンド" })).toHaveCount(0);

    // 手元のサーバーは、サンドボックス「広い」の既定なら Bash を持つ社員が使える（v0.108）
    await expect(row("手元のサーバー")).toContainText("使えます（Bash を持つ社員）");
    // 設定 › Claude Code で既定のサンドボックスを「作業フォルダだけ」にすると、サーバーは使えず、通信は確認で許したものだけになる
    await sheet.getByRole("button", { name: "設定 › Claude Code を開く" }).click();
    await win.getByRole("button", { name: "作業フォルダだけ", exact: true }).click();
    await win.getByRole("button", { name: "保存", exact: true }).click();
    await expect(win.getByText(/保存しました/)).toBeVisible();
    await win.getByRole("button", { name: "戻る" }).click();
    await expect(row("Bash")).toContainText("既定のサンドボックス：作業フォルダだけ");
    await expect(row("手元のサーバー")).toContainText("既定のサンドボックス（「作業フォルダだけ」）では使えません");
    await expect(sheet.locator(".sd-node", { hasText: "許した通信先" })).toContainText("CEOが確認で許したもの");

    // 設定 › Claude Code で Bash を外すと、表と図が止めている表示になる
    await sheet.getByRole("button", { name: "設定 › Claude Code を開く" }).click();
    await win.getByLabel("Bash").uncheck();
    await win.getByRole("button", { name: "保存", exact: true }).click();
    await expect(win.getByText(/保存しました/)).toBeVisible();
    await win.getByRole("button", { name: "戻る" }).click();
    await expect(row("Bash")).toContainText("止めています");
    await expect(sheet.locator(".sd-node.off", { hasText: "コマンド" })).toHaveCount(1);
    await expect(row("手元のサーバー")).toContainText("止めています");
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

// iOS での確認（Q119）：設定で選ぶと要るものの状態が開き、Expo Go を取るとそろう。使い方の表と図、部署の権限にも出る
test("iOS での確認を選び、Expo Go を取り、使い方に状態が出る", async () => {
  test.setTimeout(60_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-ios-"));
  const app = await electron.launch({
    args: [appDir],
    env: {
      ...process.env,
      AIDC_DATA_DIR: dataDir,
      AIDC_AGENT: "replay",
      AIDC_SEED: "sample",
      AIDC_VAULT: "memory",
      AIDC_IOS: "fake",
    },
  });
  try {
    const win = await app.firstWindow();
    await win.getByRole("button", { name: "使い方", exact: true }).click();
    const sheet = win.getByRole("dialog", { name: "使い方" });
    const row = sheet.getByRole("row").filter({ has: win.getByRole("cell", { name: "iOS での確認", exact: true }) });
    const off = sheet.locator(".sd-node.off", { hasText: "iOS シミュレーター" });
    await expect(row).toContainText("止めています");
    await expect(off).toHaveCount(1);

    await sheet.getByRole("button", { name: "設定 › アクセス権限を開く" }).click();
    await win.getByLabel("iOS での確認", { exact: true }).check();
    // Bash は初めから選んでいるため、足りない操作は示さない。準備が足りないことを1行で示し、外部ツールへ案内する
    const caps = win.locator(".cap-list");
    await expect(caps).not.toContainText("も選ぶと使えます");
    await expect(caps).toContainText("Xcode・iOS のシミュレーター・操作の道具・Expo Go のどれかが足りません。");
    await win.getByRole("button", { name: "保存", exact: true }).click();
    await expect(win.getByText(/保存しました/)).toBeVisible();
    await caps.getByRole("button", { name: "外部ツールで準備" }).click();
    const parts = win.getByRole("region", { name: "iOS シミュレーター" });
    await expect(parts).toContainText("準備が要ります");
    await expect(parts).toContainText("あります（26.3）");
    await expect(parts).toContainText("足りないものがあります");
    // 準備ができていないときは、接続の手順を開いて示す
    await expect(parts.getByText("Xcode の「設定」（Settings）の「Components」")).toBeVisible();
    await win.getByRole("button", { name: "戻る" }).click();
    await expect(row).toContainText("準備が足りません");
    await expect(off).toHaveCount(0);

    await sheet.getByRole("button", { name: "設定 › 外部ツールを開く" }).click();
    await parts.getByRole("button", { name: "Expo Go を取る" }).click();
    await expect(parts).toContainText("必要なものはすべてそろっています");
    await expect(parts).toContainText("使えます");
    await expect(parts.getByRole("button", { name: /Expo Go を取る|再確認/ })).toHaveCount(0);
    // 準備ができたら、接続の手順はたたむ
    await expect(parts.getByText("Xcode の「設定」（Settings）の「Components」")).toBeHidden();
    await win.getByRole("button", { name: "戻る" }).click();
    await expect(row).toContainText("使えます（権限を持つ社員）");
  } finally {
    await app.close();
  }
});

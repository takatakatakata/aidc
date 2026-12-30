import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

// 使い方（Q116）：左の目次から開く。動作範囲の図と、操作ごとのいまの状態が、設定 › 権限と設定 › ツールに合う
test("使い方の目次から、考え方・動作範囲・操作を開くと、現在の状態が設定に合わせて示される", async () => {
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
    const page = (name: string) => sheet.getByRole("tab", { name, exact: true }).click();
    const row = (name: string) => sheet.getByRole("button", { name: new RegExp(`^${name}`), expanded: false });
    const node = (name: string) => sheet.locator(".sd-node", { hasText: name });
    await expect(sheet.getByRole("tab")).toHaveText(["初回設定", "考え方", "動作範囲", "操作", "安全対策"]);
    // 初めに考え方：方針と、Claude Code に任せることと AIDC が行うことの分け方
    await expect(sheet.getByRole("heading", { name: "AIDC の考え方" })).toBeVisible();
    await expect(sheet).toContainText("Claude Code でできることは Claude Code に任せ、AIDC は組織の管理に集中する");
    await expect(sheet.getByRole("definition").first()).toContainText("設定場所：設定 › 権限、設定 › ツール");
    await expect(sheet).toContainText("組織（部署・役割・社員）");
    // サンドボックスの既定は「標準」（Q124）。コマンドからどこへでも通信できることを図に示す
    await page("動作範囲");
    await expect(sheet.getByRole("img", { name: /^AIDC の動作範囲の図/ })).toBeVisible();
    await expect(node("インターネット")).toBeVisible();
    await expect(node("コマンド")).not.toHaveClass(/off/);
    // 操作は、Claude Code・AIDC・あなたの行うことに分け、行を押すと説明が開く
    await page("操作");
    for (const g of ["Claude Code が行うこと", "AIDC が行うこと", "あなたが行うこと"])
      await expect(sheet.getByRole("heading", { name: g })).toBeVisible();
    await expect(row("Bash")).toContainText("利用可能");
    await expect(row("ローカルサーバー")).toContainText("利用可能");
    await expect(row("GitHub")).toContainText("未登録");
    await row("Bash").click();
    await expect(sheet.getByText(/^「標準」：/)).toBeVisible();

    // 設定 › 権限で既定のサンドボックスを「強化」にすると、サーバーは使えず、通信は許可したものだけになる
    await sheet.getByRole("button", { name: "設定 › 権限を開く" }).click();
    await win.getByRole("radio", { name: /^強化/ }).check();
    await win.getByRole("button", { name: "保存", exact: true }).click();
    await expect(win.getByText(/^保存しました/)).toBeVisible();
    // 戻ると、開いていた項目に戻る
    await win.getByRole("button", { name: "戻る", exact: true }).click();
    await expect(row("ローカルサーバー")).toContainText("既定では利用不可");
    await page("動作範囲");
    await expect(node("許可した通信先")).toBeVisible();

    // 設定 › ツールで Bash を外すと、一覧と図がオフの表示になる
    await page("操作");
    await sheet.getByRole("button", { name: "設定 › ツールを開く" }).first().click();
    await win.getByRole("checkbox", { name: "Bash" }).uncheck();
    await win.getByRole("button", { name: "保存", exact: true }).click();
    await expect(win.getByText(/^保存しました/)).toBeVisible();
    await win.getByRole("button", { name: "戻る", exact: true }).click();
    await expect(row("Bash")).toContainText("オフ");
    await expect(row("ローカルサーバー")).toContainText("オフ");
    await page("動作範囲");
    await expect(sheet.locator(".sd-node.off", { hasText: "コマンド" })).toHaveCount(1);
    await sheet.getByRole("button", { name: "閉じる" }).click();
    await expect(sheet).toHaveCount(0);

    // メニューの「ヘルプ › AIDC の使い方」からも開ける
    await app.evaluate(({ Menu }) => {
      const help = Menu.getApplicationMenu()?.items.find((i) => i.label === "ヘルプ");
      help?.submenu?.items.find((i) => i.label === "AIDC の使い方")?.click();
    });
    await expect(sheet.getByRole("heading", { name: "AIDC の考え方" })).toBeVisible();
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
    const page = (name: string) => sheet.getByRole("tab", { name, exact: true }).click();
    const row = sheet.getByRole("button", { name: /^iOS での確認/ });
    const off = sheet.locator(".sd-node.off", { hasText: "iOS シミュレーター" });
    await page("動作範囲");
    await expect(off).toHaveCount(1);
    await page("操作");
    await expect(row).toContainText("オフ");

    // 許可と準備は1つの行に並ぶ。許可しても準備が足りないことが分かり、「開く」で準備を進める
    await sheet.getByRole("button", { name: "設定 › ツールを開く" }).first().click();
    const box = win.getByRole("checkbox", { name: "iOS での確認" });
    const line = win.getByRole("listitem").filter({ has: box });
    await box.check();
    await expect(line).toContainText("準備が必要");
    await win.getByRole("button", { name: "保存", exact: true }).click();
    await expect(win.getByText(/^保存しました/)).toBeVisible();
    await win.getByRole("button", { name: "iOS での確認を開く" }).click();
    const parts = win.getByRole("region", { name: "iOS での確認" });
    await expect(parts).toContainText("準備が必要");
    await expect(parts).toContainText("26.3");
    await expect(parts).toContainText("不足しているものがあります");
    // 準備ができていないときは、接続の手順を開いて示す
    const steps = parts.getByText(/「Components」/).first();
    await expect(steps).toBeVisible();
    await win.getByRole("button", { name: "戻る", exact: true }).click();
    await expect(row).toContainText("準備が必要");
    await page("動作範囲");
    await expect(off).toHaveCount(0);

    await page("操作");
    await sheet.getByRole("button", { name: "設定 › ツールを開く" }).first().click();
    await win.getByRole("button", { name: "iOS での確認を開く" }).click();
    await parts.getByRole("button", { name: "Expo Go をダウンロード" }).click();
    await expect(parts).toContainText("必要なものはすべてそろっています");
    await expect(parts).toContainText("準備完了");
    await expect(parts.getByRole("button", { name: /Expo Go をダウンロード|再確認/ })).toHaveCount(0);
    // 準備ができたら、接続の手順はたたむ
    await expect(steps).toBeHidden();
    await win.getByRole("button", { name: "ツールに戻る" }).click();
    await expect(line).toContainText("準備完了");
    await win.getByRole("button", { name: "戻る", exact: true }).click();
    await expect(row).toContainText("利用可能");
  } finally {
    await app.close();
  }
});

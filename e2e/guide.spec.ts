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
    const node = (name: string | RegExp) => sheet.locator(".sd-node", { hasText: name });
    await expect(sheet.getByRole("tab")).toHaveText(["初回設定", "考え方", "動作範囲", "操作", "安全対策"]);
    // 初めに考え方：方針と、Claude Code に任せることと AIDC が行うことの分け方
    await expect(sheet.getByRole("heading", { name: "AIDC の考え方" })).toBeVisible();
    await expect(sheet).toContainText("Claude Code でできることは Claude Code に任せ、AIDC は組織の管理に集中する");
    await expect(sheet.getByRole("definition").first()).toContainText("設定：設定 › 権限、設定 › ツール");
    await expect(sheet).toContainText("組織（部署・役割・社員）");
    // サンドボックスの既定は「標準」（Q124）。コマンドからどこへでも通信できることを図に示す
    await page("動作範囲");
    await expect(sheet.getByRole("img", { name: /^AIDC の動作範囲の図/ })).toBeVisible();
    await expect(node("インターネット")).toBeVisible();
    if (process.env.AIDC_SHOTS) await win.screenshot({ path: join(process.env.AIDC_SHOTS, "guide-map.png") });
    await expect(node(/^コマンド/)).not.toHaveClass(/off/);
    // 操作は、Claude Code・AIDC・あなたの行うことに分け、行を押すと説明が開く
    await page("操作");
    for (const g of ["Claude Code が行うこと", "AIDC が行うこと", "あなたが行うこと"])
      await expect(sheet.getByRole("heading", { name: g })).toBeVisible();
    await expect(row("Bash")).toContainText("利用可能");
    await expect(row("ローカルサーバー")).toContainText("利用可能");
    await expect(row("サンドボックスの外で動かすコマンド")).toContainText("会社全体はなし");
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
    // サンドボックスの中のコマンドも、外で動かすコマンドも使えない
    await expect(sheet.locator(".sd-node.off", { hasText: "コマンド" })).toHaveCount(2);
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

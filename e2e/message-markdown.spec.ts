import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";
import { toolbar } from "./ui.ts";

// 部署の部屋のメッセージ（要件 Q130）：Markdown で書いた文は整形し、ひと言の連絡は文字のまま表示する

const appDir = join(import.meta.dirname, "..", "apps", "desktop");
const PLAIN = "@misaki すべてのステップが終わりました。完了の承認をお願いします。";
const RICH = `@misaki すべてのステップが終わりました。完了の承認をお願いします。

## 遊び方
1. **「はじめから」**を選びます。
 - iPhone：「iPhone に入れる」
 - Mac：\`Build/mac/Game.app\` を開く
2. 町まで進みます。

## 目標・合格条件の達成状況
| 目標・合格条件 | 判定 | 根拠と、確かめていない所 |
|---|---|---|
| タイトルからクリアまで止まらず遊べる | **見込み** | 自動の操作で2回クリア。人の手では確かめていない |
| 最低 46fps | 合格 | 実機の最低は 50.4fps |
残りは次の回で確かめます。`;

test("部屋のメッセージは、Markdown なら整形し、ひと言の連絡は文字のまま表示する", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-md-"));
  const app = await electron.launch({
    args: [appDir],
    env: { ...process.env, AIDC_DATA_DIR: dataDir, AIDC_AGENT: "replay", AIDC_SEED: "sample" },
  });
  try {
    const win = await app.firstWindow();
    await toolbar(win)
      .getByRole("button", { name: /^Message/ })
      .click();
    const panel = win.getByRole("region", { name: "Message" });
    await panel
      .getByRole("navigation", { name: "部屋" })
      .getByRole("button", { name: /企画部/ })
      .click();
    for (const text of [PLAIN, RICH]) {
      await panel.getByLabel("メッセージ").fill(text);
      await panel.getByRole("button", { name: "送信" }).click();
      await expect(panel.getByLabel("メッセージ")).toHaveValue("");
    }
    const plain = panel.locator(".m-text.pre", { hasText: "すべてのステップが終わりました" });
    await expect(plain).toHaveText(PLAIN);
    await expect(plain.locator(".mention")).toHaveText("@misaki");

    const rich = panel.locator(".m-text.md");
    await expect(rich.getByRole("heading", { name: "遊び方" })).toBeVisible();
    await expect(rich.locator("strong", { hasText: "「はじめから」" })).toBeVisible();
    await expect(rich.locator("ol > li").first().locator("ul > li")).toHaveCount(2);
    await expect(rich.getByRole("row")).toHaveCount(3);
    await expect(rich.locator(".mention")).toHaveText("@misaki");
    await expect(rich.locator("p", { hasText: "残りは次の回で確かめます。" })).toBeVisible();
    await expect(rich).not.toContainText("**");
    // 幅の広い表は、部屋からはみ出さずに表だけが横にスクロールする
    const body = panel.locator(".timeline");
    expect(await body.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    if (process.env.AIDC_SHOTS) {
      await rich.evaluate((el) => el.scrollIntoView({ block: "end" }));
      await panel.screenshot({ path: join(process.env.AIDC_SHOTS, "message-md.png") });
    }
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

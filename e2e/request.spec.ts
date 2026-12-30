import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";
import { toolbar } from "./ui.ts";

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

// 受入条件の点検で見つけた不足（M7⑧）：人事 › 部署・部屋の見出しからの依頼、一覧の絞り込みの名前、
// 業務履歴の要約から詳細（全文と、実行の接続先・モデル・設定の版）を開く、配属中の社員を同じ設定で雇用する
test("部署の側から未依頼のプロジェクトを依頼でき、業務履歴の要約から詳細を開ける", async () => {
  test.setTimeout(90_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-request-"));
  const app = await electron.launch({
    args: [appDir],
    env: {
      ...process.env,
      AIDC_DATA_DIR: dataDir,
      AIDC_AGENT: "replay",
      AIDC_SEED: "sample",
      AIDC_REPLAY_SCENARIO: "m2-flow",
    },
  });
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible();

    // 未依頼のプロジェクトを作る（一覧では「未依頼」に入る）
    await win.getByRole("button", { name: "プロジェクトを作成" }).first().click();
    await win.getByLabel("プロジェクト名").fill("議事録の手引き");
    await win.getByRole("textbox", { name: "内容" }).fill("新人向けに議事録の書き方を1ページにまとめる。");
    await win.getByLabel("目標・合格条件").fill("A4で1ページに収まる。");
    await win.getByRole("button", { name: "作成", exact: true }).click();
    await expect(win.getByRole("button", { name: "部署に依頼" })).toBeVisible();
    await win.getByRole("button", { name: "閉じる" }).click();
    await toolbar(win).getByRole("button", { name: "プロジェクト一覧" }).click();
    await win.getByRole("button", { name: /^未依頼/ }).click();
    await expect(win.getByText("議事録の手引き")).toBeVisible();
    await win.getByRole("button", { name: "閉じる" }).click();

    // 部屋の見出しにも依頼の入口がある
    const panel = win.getByRole("region", { name: "Message" });
    if (!(await panel.isVisible()))
      await toolbar(win)
        .getByRole("button", { name: /^Message/ })
        .click();
    await panel
      .getByRole("navigation", { name: "部屋" })
      .getByRole("button", { name: /企画部/ })
      .click();
    await expect(panel.getByRole("button", { name: "プロジェクトを依頼" })).toBeVisible();

    // 人事 › 部署から依頼する
    await toolbar(win).getByRole("button", { name: "部署", exact: true }).click();
    await win
      .getByRole("navigation", { name: "部署" })
      .getByRole("button", { name: /企画部/ })
      .click();
    await win.getByRole("dialog", { name: "人事" }).getByRole("button", { name: "プロジェクトを依頼" }).click();
    const sheet = win.getByRole("dialog", { name: "プロジェクトを依頼" });
    await sheet.getByRole("radio", { name: /議事録の手引き/ }).check();
    // 依頼したあとは変えられないため、成果物の置き場所を先に示す
    const place = sheet.getByRole("region", { name: "成果物の置き場所" });
    await expect(place).toContainText("AIDC の作業フォルダ");
    await expect(place.getByRole("button", { name: "編集で専用フォルダを選ぶ" })).toBeVisible();
    if (process.env.AIDC_SHOTS) await win.screenshot({ path: join(process.env.AIDC_SHOTS, "request-place.png") });
    await sheet.getByRole("button", { name: "依頼", exact: true }).click();
    await expect(win.getByRole("dialog", { name: "議事録の手引き" })).toBeVisible();
    await expect(win.getByRole("button", { name: "部署に依頼" })).toHaveCount(0);
    await win.getByRole("button", { name: "閉じる" }).click();

    // 進行中の部署の部屋には、依頼の入口も中断・中止も出さない（要件 Q079・Q080、v0.128）
    await expect(panel.getByRole("button", { name: "議事録の手引き" }).first()).toBeVisible();
    await expect(panel.getByRole("button", { name: "プロジェクトを依頼" })).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "中断", exact: true })).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "中止", exact: true })).toHaveCount(0);

    // 業務履歴：要約を押すと詳細が開く。部長の実行には接続先・モデル・設定の版が出る
    await toolbar(win).getByRole("button", { name: "全体進捗" }).click();
    await win.getByRole("button", { name: "業務履歴を見る" }).click();
    const history = win.getByRole("dialog", { name: "業務履歴" });
    await history.getByRole("button", { name: "プロジェクト「議事録の手引き」を企画部に依頼" }).click();
    await expect(history.getByText("この記録には、要約のほかに詳しい内容はありません。")).toBeVisible();
    await expect(history.getByRole("button", { name: "プロジェクトを開く" })).toBeVisible();
    await history.getByLabel("種類").selectOption({ label: "実行" });
    await expect
      .poll(async () => history.getByRole("button", { name: /高橋 美咲（@misaki）の実行/ }).count(), {
        timeout: 30_000,
      })
      .toBeGreaterThan(0);
    await history
      .getByRole("button", { name: /高橋 美咲（@misaki）の実行/ })
      .last()
      .click();
    await expect(history.getByText("接続先")).toBeVisible();
    await expect(history.getByText("試験用の応答")).toBeVisible();
    await expect(history.getByText("設定の版")).toBeVisible();
    await win.getByRole("button", { name: "閉じる" }).click();

    // 配属中の社員も、同じ設定で別の社員として雇用できる
    await win.getByRole("button", { name: /^中村 葵（/ }).click();
    await win
      .getByRole("region", { name: "中村 葵の様子" })
      .getByRole("button", { name: /中村 葵/ })
      .click();
    await win.getByRole("button", { name: "その他の操作" }).click();
    await expect(win.getByRole("menuitem", { name: "同じ設定で雇用" })).toBeVisible();
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

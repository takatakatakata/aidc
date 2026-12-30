import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";
import { toolbar } from "./ui.ts";

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

// 受入条件の点検で見つけた不足（M7⑧）：人事 › 部署・部屋の見出しからの依頼、一覧の絞り込みの名前、
// 業務履歴の内容から詳細（全文と、実行のモデル・権限）を開く、配属中の社員を同じ設定で雇用する
test("部署の側から未依頼のプロジェクトを依頼でき、業務履歴の内容から詳細を開ける", async () => {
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
    // 依頼したあとは変えられないため、成果物の保存先を先に示す
    const place = sheet.locator(".out-place");
    await expect(place).toContainText("AIDC の作業フォルダ");
    await expect(place.getByRole("button", { name: "変更" })).toBeVisible();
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

    // 業務履歴：行を押すと、詳細が横に開く。AIの実行とコマンドは、選んだときだけ出す（要件 Q019、v0.136）
    await toolbar(win).getByRole("button", { name: "全体進捗" }).click();
    await win.getByRole("button", { name: "業務履歴を見る" }).click();
    const history = win.getByRole("dialog", { name: "業務履歴", exact: true });
    const asked = "プロジェクト「議事録の手引き」を企画部に依頼";
    await expect(
      history
        .getByRole("rowheader")
        .or(history.getByRole("columnheader", { name: /^今日 / }))
        .first(),
    ).toBeVisible();
    await history.getByRole("row", { name: asked }).click();
    const detail = win.getByRole("dialog", { name: asked });
    await expect(detail.getByRole("button", { name: "議事録の手引き" })).toBeVisible();
    await expect(detail.getByText("PC", { exact: true })).toBeVisible();
    await detail.getByRole("button", { name: "閉じる" }).click();
    await expect(detail).toBeHidden();
    const runs = history.getByRole("row", { name: /AIの実行が完了/ });
    const all = history.getByRole("checkbox", { name: "AIの実行とコマンドも表示" });
    await expect(all).not.toBeChecked();
    await expect(history.getByRole("row", { name: "計画書（第1版）をCEOに提出" })).toBeVisible({ timeout: 30_000 });
    await expect(runs).toHaveCount(0);
    await all.check();
    await expect(runs.first()).toBeVisible({ timeout: 30_000 });
    await history.getByLabel("種類").selectOption({ label: "AIの実行" });
    await expect(all).toHaveCount(0);
    await runs.last().click();
    const ran = win.getByRole("dialog", { name: "AIの実行が完了" });
    await expect(ran.getByText("モデル")).toBeVisible();
    // 接続先と設定の版は、記録に残すが画面には出さない
    await expect(ran.getByText("接続先")).toHaveCount(0);
    await expect(ran.getByText("設定の版")).toHaveCount(0);
    await ran.getByRole("button", { name: "閉じる" }).click();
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

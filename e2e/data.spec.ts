import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

// 設定 › データ管理（M7⑤）：今すぐバックアップ、機密値の登録、業務履歴の出力、診断ログ
test("データ管理で、今すぐバックアップし、機密値を登録して伏せ、業務履歴と診断ログを保存できる", async () => {
  test.setTimeout(60_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-data-"));
  const saveDir = mkdtempSync(join(tmpdir(), "aidc-e2e-save-"));
  const app = await electron.launch({
    args: [appDir],
    env: {
      ...process.env,
      AIDC_DATA_DIR: dataDir,
      AIDC_SAVE_DIR: saveDir,
      AIDC_AGENT: "replay",
      AIDC_SEED: "sample",
    },
  });
  const SECRET = "corp-e2e-7f6e5d4c3b2a";
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("heading", { name: "AIDC" })).toBeVisible();
    await win.getByRole("button", { name: "設定", exact: true }).click();
    await win.getByRole("button", { name: "データ管理" }).click();

    // 保存場所とバックアップ
    await expect(win.getByText(dataDir, { exact: true })).toBeVisible();
    await expect(win.getByText("まだバックアップはありません。")).toBeVisible();
    await win.getByRole("button", { name: "今すぐバックアップ" }).click();
    await expect(win.getByRole("cell", { name: "手動" })).toBeVisible();
    expect(readdirSync(join(dataDir, "backups")).some((d) => d.endsWith("-manual"))).toBe(true);

    // 機密値：確かめてから登録し、値そのものは画面に出さない
    await win.getByLabel("登録名").fill("社内の合言葉");
    await win.getByLabel("機密値", { exact: true }).fill(SECRET);
    await win.getByRole("button", { name: "機密値を登録" }).click();
    await expect(win.getByText(/からも「［機密：社内の合言葉］」に置き換えます。元に戻せません/)).toBeVisible();
    await win.getByRole("button", { name: "登録", exact: true }).click();
    await expect(win.getByText(/「社内の合言葉」を登録し、保存済みの記録\d+件/)).toBeVisible();
    await expect(win.getByRole("cell", { name: "co…2a（21文字）" })).toBeVisible();
    // これから保存する記録は伏せる
    const body = await win.evaluate(async (secret) => {
      type Res = { status: number; body: unknown };
      const w = window as unknown as { aidc: { request(m: string, p: string, b?: unknown): Promise<Res> } };
      const r = await w.aidc.request("POST", "/api/projects", {
        title: "接続の確認",
        body: `合言葉は ${secret} です`,
        goal: "つながることを確認する",
      });
      return JSON.stringify(r.body);
    }, SECRET);
    expect(body).toContain("［機密：社内の合言葉］");
    expect(body).not.toContain(SECRET);

    // 業務履歴の出力（CSV）と診断ログ
    await win.getByLabel("種類").selectOption("data");
    await win.getByRole("button", { name: "業務履歴を出力" }).click();
    await expect(win.getByText(/件を「.*AIDC業務履歴_最初_今日\.csv」に保存しました/)).toBeVisible();
    const csv = readFileSync(join(saveDir, "AIDC業務履歴_最初_今日.csv"), "utf8");
    expect(csv).toContain("日時,種類,部署,プロジェクト,担当,端末,内容");
    expect(csv).toContain("機密値「社内の合言葉」を登録し");
    expect(csv).not.toContain(SECRET);
    await win.getByRole("button", { name: "診断ログを出力" }).click();
    await expect(win.getByText(/「.*AIDC診断ログ_.*\.json」に保存しました/)).toBeVisible();
    const diag = readdirSync(saveDir).find((f) => f.startsWith("AIDC診断ログ_"));
    expect(diag && readFileSync(join(saveDir, diag), "utf8")).not.toContain(SECRET);

    // 保存期間：設定として保存し、版に残る
    await win.getByLabel("保存期間").selectOption("90");
    await win.getByRole("button", { name: "保存", exact: true }).click();
    await expect(win.getByText(/保存期間と伏せ方に反映しました/)).toBeVisible();
    await expect(win.getByRole("cell", { name: "無期限（削除しない） → 90日" })).toBeVisible();
    expect(existsSync(join(dataDir, "aidc.sqlite"))).toBe(true);
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(saveDir, { recursive: true, force: true });
  }
});

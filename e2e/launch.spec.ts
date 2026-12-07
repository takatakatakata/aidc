import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

test("起動すると、設定のAI接続で接続先と保存を確かめ、実行管理を変えると版と業務履歴に残る", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-"));
  const app = await electron.launch({
    args: [appDir],
    env: { ...process.env, AIDC_DATA_DIR: dataDir, AIDC_AGENT: "replay" },
  });
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("heading", { name: "AIDC" })).toBeVisible();

    // 利用枠：まだAIを動かしていないので取得不可
    await win.getByRole("button", { name: /^利用枠 取得不可/ }).click();
    await expect(win.getByRole("dialog", { name: "利用枠" })).toBeVisible();
    await expect(win.getByText(/^取得不可（AIが一度動くと/)).toBeVisible();
    await win.getByRole("button", { name: "閉じる" }).click();

    // 設定 › AI接続
    await win.getByRole("button", { name: "設定", exact: true }).click();
    await expect(win.getByText("試験用の応答", { exact: true })).toBeVisible();
    await expect(win.getByText(/保存データの版 \d+/)).toBeVisible();
    await win.getByRole("button", { name: "接続テスト" }).click();
    await expect(win.getByText(/に確かめました：使えます/)).toBeVisible();

    // 設定 › 実行管理：変更は版を上げて記録する
    await win.getByRole("button", { name: "実行管理" }).click();
    await win.getByLabel("同時に動かす作業の数").fill("2");
    await win.getByRole("button", { name: "保存する" }).click();
    await expect(win.getByText("保存しました（設定の版 1）。次の実行から使います")).toBeVisible();
    await expect(win.getByRole("cell", { name: "1 → 2" })).toBeVisible();
    await win.getByRole("button", { name: "閉じる" }).click();

    // 記録 › 業務履歴：種類で絞り込める
    await win.getByRole("button", { name: "業務履歴" }).click();
    await win.getByLabel("種類").selectOption("settings");
    await expect(win.getByText("設定を変更（版1）：同時に動かす作業の数 1 → 2")).toBeVisible();
    await expect(win.getByRole("cell", { name: "CEO（PC）" })).toBeVisible();
    await win.getByRole("button", { name: "閉じる" }).click();
    expect(existsSync(join(dataDir, "aidc.sqlite"))).toBe(true);

    // 画面からは /api/ 以外へ中継できない
    const res = await win.evaluate(() => {
      const w = window as unknown as { aidc?: { request(m: string, p: string): Promise<{ status: number }> } };
      return w.aidc?.request("GET", "/other");
    });
    expect(res?.status).toBe(400);
    // 画面に Node.js の機能は渡っていない
    expect(await win.evaluate(() => typeof (globalThis as { require?: unknown }).require)).toBe("undefined");
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

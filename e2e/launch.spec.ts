import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

test("起動すると実行サービス・保存・AI接続の状態が表示される", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-"));
  const app = await electron.launch({
    args: [appDir],
    env: { ...process.env, AIDC_DATA_DIR: dataDir, AIDC_AGENT: "replay" },
  });
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("heading", { name: "AIDC" })).toBeVisible();
    await expect(win.getByText("接続しています")).toBeVisible();
    await expect(win.getByText("保存データの版 1")).toBeVisible();
    await expect(win.getByText("試験用の応答", { exact: true })).toBeVisible();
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

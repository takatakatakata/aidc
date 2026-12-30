import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

test("起動すると、設定の Claude Code で接続先と保存を確認し、実行管理を変えると版と業務履歴に残る", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-"));
  const app = await electron.launch({
    args: [appDir],
    env: { ...process.env, AIDC_DATA_DIR: dataDir, AIDC_AGENT: "replay", AIDC_SEED: "sample" },
  });
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("heading", { name: "AIDC" })).toBeVisible();

    // 利用枠：まだAIを動かしていないので取得不可
    await win.getByRole("button", { name: /^使用量 取得不可/ }).click();
    await expect(win.getByRole("dialog", { name: "使用量" })).toBeVisible();
    await expect(win.getByText(/^取得不可（AIが一度動くと/)).toBeVisible();
    await win.getByRole("button", { name: "閉じる" }).click();

    // 設定 › Claude Code
    await win.getByRole("button", { name: "設定", exact: true }).click();
    await expect(win.getByText("試験用の応答", { exact: true })).toBeVisible();
    await expect(win.getByText(/保存データの版 \d+/)).toBeVisible();
    await win.getByRole("button", { name: "接続テスト" }).click();
    await expect(win.getByText(/に確認しました：使えます/)).toBeVisible();

    // 設定 › 実行管理：変更は版を上げて記録する
    await win.getByRole("button", { name: "実行管理" }).click();
    await win.getByLabel("同時に動かす作業の数", { exact: true }).fill("2");
    await win.getByRole("button", { name: "保存", exact: true }).click();
    await expect(win.getByText("保存しました（設定の版 1）。次の実行から使います")).toBeVisible();
    await expect(win.getByRole("cell", { name: "1 → 2" })).toBeVisible();
    await win.getByRole("button", { name: "閉じる" }).click();

    // 記録 › 業務履歴（全体進捗から開く）：種類で絞り込める
    await win.getByRole("button", { name: "全体進捗" }).click();
    await win.getByRole("button", { name: "業務履歴を見る" }).click();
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

test("ウィンドウを閉じても実行サービスが作業を続け、メニューバーから開き直せる", async () => {
  test.setTimeout(60_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-resident-"));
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
    // 画面からAPIでプロジェクトを作って依頼し、すぐにウィンドウを閉じる
    await win.evaluate(async () => {
      type Res = { status: number; body: { id: string; version: number; departments: { id: string }[] } };
      const w = window as unknown as { aidc: { request(m: string, p: string, b?: unknown): Promise<Res> } };
      const org = await w.aidc.request("GET", "/api/org");
      const p = await w.aidc.request("POST", "/api/projects", {
        title: "新人向けに『良い議事録の書き方』を1ページにまとめる",
        body: "要点・決定事項・宿題の書き分けが分かる手引きを作る",
        goal: "A4で1ページ",
        completionApproval: true,
      });
      await w.aidc.request("POST", `/api/projects/${p.body.id}/request`, {
        departmentId: org.body.departments[0]?.id,
        version: p.body.version,
      });
    });
    await win.close();
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(0);

    // 閉じている間に部長が計画書を出す。メニューバーから開き直すと受信箱に届いている
    await new Promise((r) => setTimeout(r, 3000));
    const reopened = app.waitForEvent("window");
    await app.evaluate(({ app: a }) => a.emit("activate"));
    const win2 = await reopened;
    const dock = win2.getByRole("navigation", { name: "ツールバー" });
    await expect(dock.getByRole("button", { name: /Message\s*1/ })).toBeVisible({ timeout: 20_000 });

    // 業務履歴には、CEOの操作と端末（PC）が残る
    await dock.getByRole("button", { name: "全体進捗" }).click();
    await win2.getByRole("button", { name: "業務履歴を見る" }).click();
    await win2.getByLabel("種類").selectOption("project");
    await expect(win2.getByRole("cell", { name: "CEO（PC）" }).first()).toBeVisible();
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

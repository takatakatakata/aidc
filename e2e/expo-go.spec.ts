import { chmodSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron as electron, expect, type Page, test } from "@playwright/test";
import { toolbar } from "./ui.ts";

// Expo Go に届ける（Q122 (8)）：Expo を登録し、組み立てて送るものを示し、承認したら届け、公開をやめると開き方を消す。
// 公開の道具は偽物（AIDC_EXPO=fake）で、外へは送らない

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

type Bridge = { aidc: { request(m: string, p: string, b?: unknown): Promise<{ status: number; body: never }> } };
const api = <T>(win: Page, method: string, path: string, body?: unknown) =>
  win.evaluate(
    async ([m, p, b]) => (await (window as unknown as Bridge).aidc.request(m as string, p as string, b)).body,
    [method, path, body] as const,
  ) as Promise<T>;

const put = (root: string, files: Record<string, string>) => {
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(join(root, f, ".."), { recursive: true });
    writeFileSync(join(root, f), body);
  }
};

test("Expo Go に届ける：登録し、送るものを確認して承認すると届き、公開をやめられる", async () => {
  test.setTimeout(120_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-expo-"));
  const folder = mkdtempSync(join(tmpdir(), "aidc-e2e-expo-app-"));
  // Expo のアプリの見本。node_modules/.bin/expo は、本物の組み立ての代わりに、組み立てたファイルを書く
  put(folder, {
    "package.json": JSON.stringify({ name: "kurage", dependencies: { expo: "~58.1.4" } }),
    "app.json": JSON.stringify({ expo: { name: "くらげタップ", slug: "kurage-tap" } }),
    "node_modules/expo/package.json": JSON.stringify({ version: "58.1.4" }),
    "node_modules/.bin/expo": `#!/usr/bin/env node
const fs = require("node:fs");
const out = process.argv[process.argv.indexOf("--output-dir") + 1];
fs.mkdirSync(out + "/_expo/static/js/ios", { recursive: true });
fs.writeFileSync(out + "/_expo/static/js/ios/index-1.hbc", "くらげ");
fs.writeFileSync(out + "/metadata.json", "{}");
`,
  });
  chmodSync(join(folder, "node_modules/.bin/expo"), 0o755);
  const app = await electron.launch({
    args: [appDir],
    env: {
      ...process.env,
      AIDC_DATA_DIR: dataDir,
      AIDC_AGENT: "replay",
      AIDC_SEED: "sample",
      AIDC_VAULT: "memory",
      AIDC_EXPO: "fake",
    },
  });
  const shot = async (page: Page, name: string) => {
    if (process.env.AIDC_SHOTS) await page.screenshot({ path: join(process.env.AIDC_SHOTS, name) });
  };
  const pid = app.process().pid;
  const left = () => readdirSync(tmpdir()).filter((f) => f.startsWith(`aidc-try-${pid}-`));
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("heading", { name: "AIDC" })).toBeVisible();
    const org = await api<{ departments: { id: string; name: string }[] }>(win, "GET", "/api/org");
    const p = await api<{ id: string; version: number }>(win, "POST", "/api/projects", {
      title: "くらげタップ",
      body: "ゲームを作る",
      goal: "遊べる",
      folder,
    });
    await api(win, "POST", `/api/projects/${p.id}/request`, {
      departmentId: org.departments.find((d) => d.name === "企画部")?.id,
      version: p.version,
    });
    const db = new DatabaseSync(join(dataDir, "aidc.sqlite"));
    db.prepare("UPDATE project_runs SET phase = 'completed' WHERE project_id = ?").run(p.id);
    db.prepare("UPDATE projects SET status = 'completed' WHERE id = ?").run(p.id);

    // 登録するまでは押せず、どこで登録するかを示す
    const open = async () => {
      await toolbar(win).getByRole("button", { name: "プロジェクト一覧", exact: true }).click();
      const list = win.getByRole("dialog", { name: "プロジェクト" });
      await list.getByRole("button", { name: /^完了/ }).click();
      await list.getByRole("button", { name: "くらげタップ" }).click();
      return win.getByRole("region", { name: "Expo に公開" });
    };
    let sec = await open();
    await expect(sec).toContainText("設定 › ツールで Expo を登録すると");
    await expect(sec.getByRole("button", { name: "Expo に公開" })).toBeDisabled();
    await win.keyboard.press("Escape");

    // 設定 › ツールで登録する。トークンは前後の数文字だけを示す
    await win.getByRole("button", { name: "設定", exact: true }).click();
    await win.getByRole("tab", { name: "ツール", exact: true }).click();
    await win.getByRole("button", { name: "Expoを開く" }).click();
    const expo = win.getByRole("region", { name: "Expo", exact: true });
    await expect(expo).toContainText("準備が必要");
    await expo.getByLabel("トークン").fill("expo_0123456789abcdefghijklmnop");
    await expo.getByRole("button", { name: "登録", exact: true }).click();
    await expect(expo).toContainText("ceo-account");
    await expect(expo).toContainText("expo…mnop");
    await expect(expo).not.toContainText("expo_0123456789");
    await expect(expo).toContainText("準備完了");
    // 送信先の一覧（設定 › 権限）にも出る
    await win.getByRole("tab", { name: "権限", exact: true }).click();
    await win.getByRole("button", { name: "送信先の一覧を開く" }).click();
    await expect(win.getByRole("cell", { name: /Expo（アカウント：ceo-account）/ })).toBeVisible();
    await shot(win, "expo-1-settings.png");
    await win.getByRole("button", { name: "閉じる" }).click();

    // 組み立てて、送るものを示す。承認するまで送らない
    sec = await open();
    await sec.getByRole("button", { name: "Expo に公開" }).click();
    const confirm = sec.getByRole("region", { name: "送信前の確認" });
    await expect(confirm).toContainText("iPhone 用にビルドしたファイル 2個", { timeout: 30_000 });
    await expect(confirm).toContainText("Expo のアカウント「ceo-account」");
    await expect(confirm).toContainText("ログインなしで中身を取れます");
    await expect(confirm).toContainText("eas-cli 28.5.0");
    await shot(win, "expo-2-confirm.png");
    await confirm.getByRole("button", { name: "承認して公開" }).click();

    // 届けたら、開き方（QRコードと PROJECTS の名前）を示す
    await expect(sec).toContainText("に公開しました", { timeout: 30_000 });
    await expect(sec.getByRole("img", { name: /Expo Go で開くQRコード/ })).toBeVisible();
    await expect(sec).toContainText(/PROJECTS の「aidc-kurage-tap-[0-9a-f]{6}」/);
    await shot(win, "expo-3-published.png");
    expect(left()).toEqual([]);

    // 公開をやめる前に、消せないものを示す
    await sec.getByRole("button", { name: "公開をやめる…" }).click();
    const stop = sec.getByRole("region", { name: "公開をやめる" });
    await expect(stop).toContainText("一度開いた端末に残っているコピー");
    await stop.getByRole("button", { name: "公開をやめる" }).click();
    await expect(sec.getByRole("button", { name: "Expo に公開" })).toBeEnabled();
    const kinds = db
      .prepare("SELECT kind FROM history WHERE kind LIKE 'project_expo_%' ORDER BY rowid")
      .all()
      .map((r) => r.kind);
    expect(kinds).toEqual(["project_expo_published", "project_expo_stopped"]);
    db.close();
  } finally {
    await app.close();
  }
});

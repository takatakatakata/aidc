import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, type Page, test } from "@playwright/test";
import { openInbox, toolbar } from "./ui.ts";

// 毎日使う画面（要件 v0.133）：プロジェクト一覧の絞り込みと検索、全体進捗のボード、
// 計画書の確認のメッセージ、伸びる入力欄。実際のAIは使わない

const appDir = join(import.meta.dirname, "..", "apps", "desktop");
const TITLE = "新人向けに『良い議事録の書き方』を1ページにまとめる";
const DRAFT = "登録画面の文言の見直し";

type Bridge = { aidc: { request(m: string, p: string, b?: unknown): Promise<{ body: unknown }> } };
const api = <T>(win: Page, method: string, path: string, body?: unknown) =>
  win.evaluate(
    async ([m, p, b]) => (await (window as unknown as Bridge).aidc.request(m as string, p as string, b)).body,
    [method, path, body] as const,
  ) as Promise<T>;

test("一覧は依頼中から開いて探せ、全体進捗の札は状態に合う列へ移り、部屋の入力欄は文に合わせて伸びる", async () => {
  test.setTimeout(90_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-daily-"));
  const app = await electron.launch({
    args: [appDir],
    env: {
      ...process.env,
      AIDC_DATA_DIR: dataDir,
      AIDC_AGENT: "replay",
      AIDC_SEED: "sample",
      AIDC_REPLAY_SCENARIO: "m2-flow",
      AIDC_VAULT: "memory",
    },
  });
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible();
    const org = await api<{ departments: { id: string; name: string }[] }>(win, "GET", "/api/org");
    const dept = org.departments.find((d) => d.name === "企画部");
    const add = (title: string) =>
      api<{ id: string; version: number }>(win, "POST", "/api/projects", {
        title,
        body: "1ページの手引きを作る。",
        goal: "A4で1ページに収まる。",
      });
    await add(DRAFT);
    const p = await add(TITLE);

    // 全体進捗：依頼する前は未依頼。依頼すると、計画書の確認を待つ札が「対応待ち」へ移る（開いたままでも）
    await toolbar(win).getByRole("button", { name: "全体進捗" }).click();
    const board = win.getByRole("dialog", { name: "全体進捗" });
    const lane = (name: string) => board.getByRole("region", { name });
    await expect(lane("未依頼").getByRole("listitem")).toHaveCount(2);
    await api(win, "POST", `/api/projects/${p.id}/request`, { departmentId: dept?.id, version: p.version });
    await expect(lane("対応待ち").getByRole("button", { name: TITLE })).toContainText("計画書の確認", {
      timeout: 30_000,
    });
    await expect(lane("未依頼").getByRole("listitem")).toHaveCount(1);
    await expect(board.getByRole("button", { name: "受信箱を開く（1件）" })).toBeVisible();
    await lane("対応待ち").getByRole("button", { name: TITLE }).click();
    const detail = win.getByRole("dialog", { name: TITLE });
    await expect(detail.getByRole("tab", { name: "ワークフロー" })).toHaveAttribute("aria-selected", "true");
    await detail.getByRole("button", { name: "閉じる", exact: true }).click();

    // 一覧：依頼中から開き、件数が付く。名前と部署で探せる
    await toolbar(win).getByRole("button", { name: "プロジェクト一覧", exact: true }).click();
    const list = win.getByRole("dialog", { name: "プロジェクト" });
    const filters = list.getByRole("group", { name: "状態で絞り込む" }).getByRole("button");
    await expect(filters).toHaveText(["依頼中1", "未依頼1", "完了0", "中止0", "すべて2"]);
    await expect(filters.first()).toHaveAttribute("aria-pressed", "true");
    await expect(list.getByRole("button", { name: TITLE })).toBeVisible();
    await expect(list.getByRole("button", { name: DRAFT })).toHaveCount(0);
    await list.getByRole("button", { name: /^完了/ }).click();
    await expect(list.getByText("完了のプロジェクトはありません。")).toBeVisible();
    await list.getByRole("button", { name: /^すべて/ }).click();
    await list.getByRole("searchbox", { name: "プロジェクトを探す" }).fill("企画部");
    await expect(list.getByRole("button", { name: TITLE })).toBeVisible();
    await expect(list.getByRole("button", { name: DRAFT })).toHaveCount(0);
    await list.getByRole("button", { name: "閉じる", exact: true }).click();

    // 部屋：計画書の確認のメッセージに、概要とステップを書き写さない
    await openInbox(win);
    const panel = win.getByRole("region", { name: "Message" });
    await panel
      .getByRole("navigation", { name: "部屋" })
      .getByRole("button", { name: /企画部/ })
      .click();
    await expect(panel.locator(".m-text", { hasText: "計画書を作りました" })).toHaveText(
      "@ceo 計画書を作りました。確認をお願いします。",
    );

    // 入力欄：文に合わせて伸び、上の縁を引くと好きな高さになり、ダブルクリックで戻る
    const box = panel.getByRole("combobox", { name: "メッセージ" });
    const height = () => box.evaluate((e: HTMLElement) => e.offsetHeight);
    expect(await height()).toBe(56);
    await box.fill("指示の1行です。\n".repeat(8));
    const auto = await height();
    expect(auto).toBeGreaterThan(150);
    const grip = panel.getByRole("separator", { name: "入力欄の高さ" });
    const g = await grip.boundingBox();
    if (!g) throw new Error("境目が見えません");
    await win.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
    await win.mouse.down();
    await win.mouse.move(g.x + g.width / 2, g.y + g.height / 2 + 80, { steps: 4 });
    await win.mouse.up();
    await expect.poll(height).toBe(auto - 80);
    await grip.focus();
    await win.keyboard.press("ArrowUp");
    await expect.poll(height).toBe(auto - 56);
    await grip.dblclick();
    await expect.poll(height).toBe(auto);
    await box.fill("行\n".repeat(200));
    expect(await height()).toBeLessThanOrEqual(await win.evaluate(() => Math.round(innerHeight / 2)));
    await box.fill("");
    await expect.poll(height).toBe(56);
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

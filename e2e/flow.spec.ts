import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, type Page, test } from "@playwright/test";
import { openInbox } from "./ui.ts";

// 実際のAIの記録（packages/agent/fixtures/m2-flow）を再生し、CEOの操作を画面から行って、
// 依頼から完了までの流れを確かめる。CEOの判断は記録したとき（spikes/m2/t4-drive.mjs）と同じにする。

const appDir = join(import.meta.dirname, "..", "apps", "desktop");
const TITLE = "新人向けに『良い議事録の書き方』を1ページにまとめる";

const inboxOpen = (win: Page) =>
  win.evaluate(async () => {
    const w = window as unknown as {
      aidc: { request(m: string, p: string): Promise<{ body: { kind: string; status: string; title: string }[] }> };
    };
    return (await w.aidc.request("GET", "/api/inbox")).body.filter((r) => r.status === "open");
  });

test("プロジェクトを作って依頼し、計画書の確認・承認段階・完了承認を画面から行える", async () => {
  test.setTimeout(120_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-flow-"));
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

    // 作成と依頼
    await win.getByRole("button", { name: "プロジェクトを作成" }).first().click();
    await win.getByLabel("プロジェクト名").fill(TITLE);
    await win
      .getByRole("textbox", { name: "内容" })
      .fill(
        "今年入った新人が、会議のあとすぐに議事録を書けるようにしたい。要点・決定事項・宿題（担当と期限）の書き分けが分かる、1ページの手引きを作る。",
      );
    await win
      .getByLabel("目標・合格条件")
      .fill(
        "A4で1ページに収まる。短い見本（架空の定例会議）が付いている。新人が読んで、見本と同じ形で議事録を書ける。",
      );
    await win.getByRole("button", { name: "作成", exact: true }).click();
    await win.getByRole("button", { name: "部署に依頼" }).click();
    await win.getByRole("radio", { name: /企画部/ }).check();
    await win.getByRole("button", { name: "依頼", exact: true }).click();

    // 受信箱から、届いた依頼に順に応える。計画書（計画の変更を含む）はステップごとに承認の要否を選んで承認する。
    // 承認段階は1回差し戻し、次は承認する。最後に完了を承認する
    const dock = win.getByRole("navigation", { name: "ツールバー" });
    await expect(dock.getByRole("button", { name: /Message\s*1/ })).toBeVisible({ timeout: 20_000 });
    await win.getByRole("button", { name: "閉じる" }).click();
    await openInbox(win);
    const panel = win.getByRole("region", { name: "Message" });
    // 受信箱だけでなく、依頼を出した部署の部屋にも対応待ちの件数が付く
    const rooms = panel.getByRole("navigation", { name: "部屋" });
    await expect(rooms.getByRole("button", { name: /受信箱\s*1/ })).toBeVisible();
    await expect(rooms.getByRole("button", { name: /企画部\s*1/ })).toBeVisible();
    const decided: string[] = [];
    let stageReturned = false;
    for (let i = 0; i < 20; i++) {
      await expect.poll(async () => (await inboxOpen(win)).length, { timeout: 30_000 }).toBeGreaterThan(0);
      const [open] = await inboxOpen(win);
      const title = (open?.title ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const card = panel.getByRole("article", { name: new RegExp(title) }).first();
      decided.push(open?.kind ?? "");
      if (open?.kind === "plan_review") {
        await card.getByRole("button", { name: "計画書を確認" }).click();
        const review = win.getByRole("dialog", { name: /計画(書|の変更)の確認/ });
        const boxes = review.getByRole("checkbox");
        await boxes.first().waitFor();
        const n = await boxes.count();
        let checked = 0;
        for (let j = 0; j < n; j++) if (await boxes.nth(j).isChecked()) checked++;
        if (checked === 0 && n > 0) await boxes.nth(Math.max(0, n - 2)).check();
        await review.getByRole("button", { name: "承認", exact: true }).click();
        await expect(review).toBeHidden();
        continue;
      }
      if (open?.kind === "stage_approval" && !stageReturned) {
        stageReturned = true;
        // 確認の対象の資料（そのステップで提出された成果物）を、資料室に移らずに依頼から開ける
        const doc = card.getByRole("list", { name: "確認する資料" }).getByRole("button").first();
        if (process.env.AIDC_SHOTS) {
          await card.evaluate((el) => el.scrollIntoView({ block: "start" }));
          await win.screenshot({ path: join(process.env.AIDC_SHOTS, "stage-docs.png") });
        }
        // 札にはファイルの名前を出し、資料の名前は title に持つ（要件 Q129）
        const docName = (await doc.getAttribute("title")) ?? "";
        await doc.click();
        const sheet = win.getByRole("dialog", { name: docName });
        await expect(sheet.getByText(/^企画部・.+・\d+:\d+$/)).toBeVisible();
        await sheet.getByRole("button", { name: "閉じる" }).click();
        await expect(sheet).toBeHidden();
        await card
          .getByRole("textbox")
          .fill(
            "見本の議事録に「次回までの宿題」の担当者と期限が入っているか、もう一度確かめてください。入っていなければ足してください。",
          );
        await card.getByRole("button", { name: "差し戻し", exact: true }).click();
        continue;
      }
      if (open?.kind === "question") {
        await card.getByRole("textbox").fill("おまかせします。目標・合格条件を満たす範囲で判断してください。");
        await card.getByRole("button", { name: "回答", exact: true }).click();
        continue;
      }
      if (open?.kind === "report") {
        await card.getByRole("button", { name: "確認しました" }).click();
        continue;
      }
      await card.getByRole("button", { name: "承認", exact: true }).click();
      if (open?.kind === "completion_approval") break;
    }
    expect(decided[0]).toBe("plan_review");
    expect(decided).toContain("stage_approval");
    expect(decided.at(-1)).toBe("completion_approval");

    // 完了の直後、部長がメンバー全員に労いの言葉を送り、オフィスに吹き出しを長く出す
    await expect(win.locator(".of-bub.wrap", { hasText: TITLE })).toBeVisible({ timeout: 20_000 });

    // 完了：一覧で完了になり、実績書が資料として開ける
    await dock.getByRole("button", { name: "プロジェクト一覧", exact: true }).click();
    const list = win.getByRole("dialog", { name: "プロジェクト" });
    await expect(list.getByRole("button", { name: /^依頼中/ })).toHaveAttribute("aria-pressed", "true");
    await list.getByRole("button", { name: /^完了/ }).click();
    await expect(list.getByRole("row", { name: new RegExp(`${TITLE}.*完了`) })).toBeVisible({ timeout: 20_000 });
    await list.getByRole("button", { name: TITLE }).click();
    const detail = win.getByRole("dialog", { name: TITLE });
    if (process.env.AIDC_SHOTS) {
      await detail.getByRole("navigation", { name: "現在地" }).scrollIntoViewIfNeeded();
      await win.screenshot({ path: join(process.env.AIDC_SHOTS, "project-docs.png") });
    }
    await detail.getByRole("listitem").filter({ hasText: "実績書" }).getByRole("button").first().click();
    await win.getByRole("dialog").getByRole("tab", { name: "情報" }).click();
    await expect(
      win
        .getByRole("dialog")
        .getByRole("definition")
        .filter({ hasText: /^実績書・/ }),
    ).toBeVisible();
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("進行中のプロジェクトを、詳細から中断・再開し、確認してから中止できる", async () => {
  test.setTimeout(60_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-control-"));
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
    await win.getByRole("button", { name: "プロジェクトを作成" }).first().click();
    await win.getByLabel("プロジェクト名").fill(TITLE);
    await win.getByRole("textbox", { name: "内容" }).fill("新人向けの議事録の手引きを作る。");
    await win.getByLabel("目標・合格条件").fill("A4で1ページに収まる。");
    await win.getByRole("button", { name: "作成", exact: true }).click();
    await win.getByRole("button", { name: "部署に依頼" }).click();
    await win.getByRole("radio", { name: /企画部/ }).check();
    await win.getByRole("button", { name: "依頼", exact: true }).click();

    const dock = win.getByRole("navigation", { name: "ツールバー" });
    await expect(dock.getByRole("button", { name: /Message\s*1/ })).toBeVisible({ timeout: 20_000 });
    await win.getByRole("button", { name: "閉じる" }).click();
    await dock.getByRole("button", { name: "プロジェクト一覧", exact: true }).click();
    const list = win.getByRole("dialog", { name: "プロジェクト" });
    await list.getByRole("button", { name: TITLE }).click();
    const detail = win.getByRole("dialog", { name: TITLE });

    await detail.getByRole("button", { name: "中断", exact: true }).click();
    await expect(detail.getByRole("button", { name: "再開", exact: true })).toBeVisible();
    await detail.getByRole("button", { name: "再開", exact: true }).click();
    await expect(detail.getByRole("button", { name: "中断", exact: true })).toBeVisible();

    // 中止は確認してから行う。やめると何も起きない
    await detail.getByRole("button", { name: "その他の操作" }).click();
    await detail.getByRole("menuitem", { name: "プロジェクトを中止" }).click();
    await expect(detail.getByText(/中止したプロジェクトは再開できません/)).toBeVisible();
    await detail.getByRole("button", { name: "戻る（中止しない）" }).click();
    await detail.getByRole("button", { name: "その他の操作" }).click();
    await detail.getByRole("menuitem", { name: "プロジェクトを中止" }).click();
    await detail.getByLabel(/中止の理由/).fill("方針が変わったため");
    await detail.getByRole("button", { name: "中止する" }).click();
    await detail.getByRole("tab", { name: "成果物" }).click();
    await expect(detail.getByRole("listitem").filter({ hasText: "（中止）" })).toBeVisible({ timeout: 20_000 });
    await expect(dock.getByRole("button", { name: /Message\s*1/ })).toBeHidden();
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

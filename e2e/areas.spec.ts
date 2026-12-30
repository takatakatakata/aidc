import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, type Page, test } from "@playwright/test";
import { openInbox } from "./ui.ts";

// 書いてよい場所と作業場所（M13 段階C）：専用フォルダが git のリポジトリのプロジェクトで、同時に進む2人が
// それぞれ写しの作業用ブランチで作業し、場所の外への書き込みは止められる。ステップの詳細にブランチと止めた記録が出る。
// 手で並べた試験用の応答（packages/agent/fixtures/m13-area、spikes/m13/area-fixture.mjs）を再生し、
// AIDC_REPLAY_HOLD_DIR の印で保存の担当を待たせて、作業中の写しを画面に出す。

const appDir = join(import.meta.dirname, "..", "apps", "desktop");
const TITLE = "画面と保存のある小さなアプリ";

type Bridge = { aidc: { request(m: string, p: string, b?: unknown): Promise<{ status: number; body: never }> } };
const api = <T>(win: Page, method: string, path: string, body?: unknown) =>
  win.evaluate(
    async ([m, p, b]) => (await (window as unknown as Bridge).aidc.request(m as string, p as string, b)).body,
    [method, path, body] as const,
  ) as Promise<T>;

const ID = {
  GIT_AUTHOR_NAME: "試験",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "試験",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...ID } }).trim();

test("作業場所を分ける：同時に進む2人は作業用ブランチで作業し、場所の外への書き込みを止めた記録が詳細に出る", async () => {
  test.setTimeout(120_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-areas-"));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "aidc-e2e-repo-")));
  git(folder, "init", "-q", "-b", "main");
  writeFileSync(join(folder, "index.html"), "<p>top</p>\n");
  git(folder, "add", "-A");
  git(folder, "commit", "-q", "-m", "最初");
  const holdDir = join(dataDir, "hold");
  mkdirSync(holdDir);
  writeFileSync(join(holdDir, "m13-area_aoi-01.hold"), "");
  const app = await electron.launch({
    args: [appDir],
    env: {
      ...process.env,
      AIDC_DATA_DIR: dataDir,
      AIDC_AGENT: "replay",
      AIDC_SEED: "sample",
      AIDC_REPLAY_SCENARIO: "m13-area",
      AIDC_REPLAY_HOLD_DIR: holdDir,
    },
  });
  const shot = async (page: Page, name: string) => {
    if (process.env.AIDC_SHOTS) await page.screenshot({ path: join(process.env.AIDC_SHOTS, name) });
  };
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible();
    const settings = await api<{ version: number }>(win, "GET", "/api/settings");
    await api(win, "POST", "/api/settings", { values: { "run.concurrency": "4" }, version: settings.version });
    const org = await api<{ departments: { id: string; name: string }[] }>(win, "GET", "/api/org");
    const dept = org.departments.find((d) => d.name === "企画部");
    const p = await api<{ id: string; version: number }>(win, "POST", "/api/projects", {
      title: TITLE,
      body: "画面と保存に分けて作る",
      goal: "動く",
      folder,
    });
    await api(win, "POST", `/api/projects/${p.id}/request`, { departmentId: dept?.id, version: p.version });

    // 計画書の確認：同時に進む画面と保存に、重ならない書いてよい場所
    await expect
      .poll(async () =>
        (await api<{ kind: string; status: string }[]>(win, "GET", "/api/inbox")).some(
          (r) => r.kind === "plan_review" && r.status === "open",
        ),
      )
      .toBe(true);
    await openInbox(win);
    await win.getByRole("region", { name: "Message" }).getByRole("button", { name: "計画書を確認" }).first().click();
    const review = win.getByRole("dialog", { name: "計画書の確認" });
    await review.getByRole("button", { name: "詳細をすべて開く" }).click();
    await expect(review.getByRole("listitem").filter({ hasText: /画面[\s\S]*最初から[\s\S]*src\/ui\// })).toBeVisible();
    await expect(
      review.getByRole("listitem").filter({ hasText: /保存[\s\S]*最初から[\s\S]*src\/store\// }),
    ).toBeVisible();
    await review.getByRole("button", { name: "承認", exact: true }).click();
    await expect(review).toBeHidden();

    // 画面の担当が報告し、部長が確かめて終える（保存の担当は作業中のまま）
    type Detail = { run: { plan: { steps: { status: string }[] } } };
    await expect
      .poll(async () => (await api<Detail>(win, "GET", `/api/projects/${p.id}`)).run.plan.steps[0]?.status, {
        timeout: 60_000,
      })
      .toBe("done");

    await win
      .getByRole("navigation", { name: "ツールバー" })
      .getByRole("button", { name: "プロジェクト一覧", exact: true })
      .click();
    await win.getByRole("dialog", { name: "プロジェクト" }).getByRole("button", { name: TITLE }).click();
    const detail = win.getByRole("dialog", { name: TITLE });
    const card = (n: number) => detail.getByRole("group", { name: "ワークフロー" }).locator(`[data-seq="${n}"]`);
    await expect(card(2)).toHaveAttribute("data-state", "working");

    // 画面（終えた）：作業用ブランチは専用フォルダに残り、場所の外の README.md への書き込みを止めた記録
    await card(1).click();
    const d1 = detail.getByRole("region", { name: "ステップ1の詳細" });
    await expect(d1).toContainText("aidc/1-step1");
    await expect(d1).toContainText("変更は専用フォルダのこのブランチに残っています");
    await expect(d1.getByRole("list", { name: "書いてよい場所の外への書き込みを止めたファイル" })).toHaveText(
      "README.md",
    );
    await d1.scrollIntoViewIfNeeded();
    await shot(win, "m13c-denied.png");
    // 保存（作業中）：写しの作業用ブランチで作業している
    await card(2).click();
    const d2 = detail.getByRole("region", { name: "ステップ2の詳細" });
    await expect(d2).toContainText("aidc/1-step2");
    await expect(d2).toContainText("専用フォルダのコピー（.aidc/work/");
    await d2.scrollIntoViewIfNeeded();
    await shot(win, "m13c-branch.png");

    // 専用フォルダ：画面の作業用ブランチが取り込まれ、README.md は書かれていない
    expect(git(folder, "branch", "--list", "aidc/1-step1")).toContain("aidc/1-step1");
    expect(git(folder, "show", "aidc/1-step1:src/ui/画面.md")).toContain("一覧と入力の画面");
    expect(existsSync(join(folder, "README.md"))).toBe(false);
    expect(git(folder, "status", "--porcelain")).toBe("");
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(folder, { recursive: true, force: true });
  }
});

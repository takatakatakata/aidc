import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, type Page, test } from "@playwright/test";
import { openInbox } from "./ui.ts";

// 同じプロジェクトで同時に動かす（M13 段階B）：3人が同時に作業中になり、プロジェクトの詳細とオフィスにすぐ出る。
// 承認段階はステップごとで、画面の承認を待つ間も保存と試験の手順は進む。
// 手で並べた試験用の応答（packages/agent/fixtures/m13-concurrent、spikes/m13/concurrent-fixture.mjs）を再生し、
// AIDC_REPLAY_HOLD_DIR の印（<場面>_<回>.hold）で3人の再生を待たせて、作業中の状態を画面に出す。

const appDir = join(import.meta.dirname, "..", "apps", "desktop");
const TITLE = "一覧と保存のある小さなアプリ";

type Bridge = { aidc: { request(m: string, p: string, b?: unknown): Promise<{ status: number; body: never }> } };
const api = <T>(win: Page, method: string, path: string, body?: unknown) =>
  win.evaluate(
    async ([m, p, b]) => (await (window as unknown as Bridge).aidc.request(m as string, p as string, b)).body,
    [method, path, body] as const,
  ) as Promise<T>;

test("同時に動かす：3人が同時に作業中になり、報告で表示がすぐ変わり、ステップごとの承認でほかのステップが止まらない", async () => {
  test.setTimeout(150_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-concurrent-"));
  const holdDir = join(dataDir, "hold");
  mkdirSync(holdDir);
  const hold = (key: string) => join(holdDir, `m13-concurrent_${key}.hold`);
  for (const key of ["ren-01", "aoi-01", "yamato-01"]) writeFileSync(hold(key), "");
  const app = await electron.launch({
    args: [appDir],
    env: {
      ...process.env,
      AIDC_DATA_DIR: dataDir,
      AIDC_AGENT: "replay",
      AIDC_SEED: "sample",
      AIDC_REPLAY_SCENARIO: "m13-concurrent",
      AIDC_REPLAY_HOLD_DIR: holdDir,
    },
  });
  const shot = async (page: Page, name: string) => {
    if (process.env.AIDC_SHOTS) await page.screenshot({ path: join(process.env.AIDC_SHOTS, name) });
  };
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible();
    // 全体で同時に動かす数を4にする（既定は1）
    const settings = await api<{ version: number }>(win, "GET", "/api/settings");
    await api(win, "POST", "/api/settings", { values: { "run.concurrency": "4" }, version: settings.version });
    const org = await api<{ departments: { id: string; name: string }[] }>(win, "GET", "/api/org");
    const dept = org.departments.find((d) => d.name === "企画部");
    const p = await api<{ id: string; version: number }>(win, "POST", "/api/projects", {
      title: TITLE,
      body: "画面・保存・試験の手順に分けて作る",
      goal: "動く",
    });
    await api(win, "POST", `/api/projects/${p.id}/request`, { departmentId: dept?.id, version: p.version });

    // 計画書の確認：画面（ステップ1）にCEOの承認を求めて承認する
    await expect
      .poll(async () =>
        (await api<{ kind: string; status: string }[]>(win, "GET", "/api/inbox")).some(
          (r) => r.kind === "plan_review" && r.status === "open",
        ),
      )
      .toBe(true);
    await openInbox(win);
    const panel = win.getByRole("region", { name: "Message" });
    await panel.getByRole("button", { name: "計画書を確認する" }).first().click();
    const review = win.getByRole("dialog", { name: "計画書の確認" });
    await review.getByRole("checkbox", { name: "ステップ1にCEOの承認を求める" }).check();
    await review.getByRole("button", { name: "承認する" }).click();
    await expect(review).toBeHidden();

    // 3人が同時に作業中になる
    type Detail = { phase: string; run: { phase: string; tasks: { status: string }[] } };
    const detailOf = () => api<Detail>(win, "GET", `/api/projects/${p.id}`);
    await expect
      .poll(async () => (await detailOf()).run.tasks.filter((t) => t.status === "running").length, {
        timeout: 60_000,
      })
      .toBe(3);
    const summary = await api<{ id: string; working: number }[]>(win, "GET", "/api/projects");
    expect(summary.find((x) => x.id === p.id)?.working).toBe(3);

    // オフィスの部署の札
    await expect(win.getByText("完了0/4・作業中3")).toBeVisible();
    await shot(win, "m13b-office.png");

    // プロジェクトの詳細：作業中の札が3つと「いま作業中 3件」
    await win
      .getByRole("navigation", { name: "ツールバー" })
      .getByRole("button", { name: "プロジェクト一覧", exact: true })
      .click();
    await win.getByRole("dialog", { name: "プロジェクト" }).getByRole("button", { name: TITLE }).click();
    const detail = win.getByRole("dialog", { name: TITLE });
    const sum = detail.getByRole("list", { name: "いま動いているステップ" });
    const flow = detail.getByRole("group", { name: "ステップの流れ" });
    const card = (n: number) => flow.locator(`[data-seq="${n}"]`);
    await expect(sum).toContainText("いま作業中 3件");
    for (const n of [1, 2, 3]) await expect(card(n)).toHaveAttribute("data-state", "working");
    await expect(card(4)).toHaveAttribute("data-state", "waiting");
    await shot(win, "m13b-working.png");

    // @ren の報告が届くと、開いたままの画面がすぐ変わる。画面はCEOの承認待ち、保存と試験の手順は作業中のまま
    rmSync(hold("ren-01"));
    await expect(card(1)).toHaveAttribute("data-state", "approval", { timeout: 30_000 });
    await expect(sum).toContainText("いま作業中 2件");
    await expect(sum).toContainText("CEOの承認待ち 1件");
    for (const n of [2, 3]) await expect(card(n)).toHaveAttribute("data-state", "working");
    expect((await detailOf()).run.phase).toBe("running");
    await shot(win, "m13b-approval.png");

    // 保存と試験の手順を終えると、CEOの承認を待つだけになり、回は承認待ちになる
    rmSync(hold("aoi-01"));
    await expect(card(2)).toHaveAttribute("data-state", "done", { timeout: 30_000 });
    rmSync(hold("yamato-01"));
    await expect(card(3)).toHaveAttribute("data-state", "done", { timeout: 30_000 });
    await expect.poll(async () => (await detailOf()).run.phase, { timeout: 30_000 }).toBe("awaiting_approval");
    await expect(sum).toContainText("いま作業中 0件");
    await expect(card(4)).toHaveAttribute("data-state", "waiting");
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

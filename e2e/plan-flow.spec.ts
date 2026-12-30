import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, type Locator, type Page, test } from "@playwright/test";
import { openInbox } from "./ui.ts";

// 部署の中での並列作業（M13 段階A）：依存のある計画書を、計画書の確認とプロジェクトの詳細でフロー図として示す。
// 手で並べた試験用の応答（packages/agent/fixtures/m13-plan、spikes/m13/plan-fixture.mjs）を再生する。
// 最後の状態は 1 完了、2・3 部長の確認待ち、4 依頼待ち、5 待ち（2・3）、6 待ち（4・5）。
// スマホの画面は、スマホに見立てた別のウィンドウで登録して開く（AIDC_TAILSCALE=fake。phone.spec.ts と同じ）

const appDir = join(import.meta.dirname, "..", "apps", "desktop");
const TITLE = "小さなWebアプリを3人で作る";

type Bridge = { aidc: { request(m: string, p: string, b?: unknown): Promise<{ status: number; body: never }> } };
const api = <T>(win: Page, method: string, path: string, body?: unknown) =>
  win.evaluate(
    async ([m, p, b]) => (await (window as unknown as Bridge).aidc.request(m as string, p as string, b)).body,
    [method, path, body] as const,
  ) as Promise<T>;

const box = async (l: Locator) => {
  const b = await l.boundingBox();
  if (!b) throw new Error("札が見えません");
  return b;
};

test("並列の計画書：計画書の確認とプロジェクトの詳細にフロー図を出し、状態・選択・一覧・スマホの縦の並びを確認する", async () => {
  test.setTimeout(150_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-plan-flow-"));
  const app = await electron.launch({
    args: [appDir],
    env: {
      ...process.env,
      AIDC_DATA_DIR: dataDir,
      AIDC_AGENT: "replay",
      AIDC_SEED: "sample",
      AIDC_REPLAY_SCENARIO: "m13-plan",
      AIDC_TAILSCALE: "fake",
    },
  });
  const shot = async (page: Page, name: string) => {
    if (process.env.AIDC_SHOTS) await page.screenshot({ path: join(process.env.AIDC_SHOTS, name) });
  };
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible();
    const org = await api<{ departments: { id: string; name: string }[] }>(win, "GET", "/api/org");
    const dept = org.departments.find((d) => d.name === "企画部");
    const p = await api<{ id: string; version: number }>(win, "POST", "/api/projects", {
      title: TITLE,
      body: "画面と保存に分けて作る",
      goal: "動く",
    });
    await api(win, "POST", `/api/projects/${p.id}/request`, { departmentId: dept?.id, version: p.version });

    // 計画書の確認：ステップの一覧の上にフロー図（状態なし）。「先に完了するステップ」と「書いてよい場所」は、行を開くと出る
    await expect
      .poll(async () =>
        (await api<{ kind: string; status: string }[]>(win, "GET", "/api/inbox")).some(
          (r) => r.kind === "plan_review" && r.status === "open",
        ),
      )
      .toBe(true);
    await openInbox(win);
    const panel = win.getByRole("region", { name: "Message" });
    await panel.getByRole("button", { name: "計画書を確認" }).first().click();
    const review = win.getByRole("dialog", { name: "計画書の確認" });
    const planFlow = review.getByRole("group", { name: "計画書のワークフロー" });
    await expect(planFlow.getByRole("button")).toHaveCount(6);
    await expect(planFlow.getByRole("button", { name: /ステップ5「統合」.*ステップ2・3のあと/ })).toBeVisible();
    await expect(review.getByText("書いてよい場所")).toHaveCount(0);
    const store = review.getByRole("listitem").filter({ has: win.getByRole("button", { name: /^\d+\s*保存/ }) });
    await store.getByRole("button", { name: /保存/ }).click();
    await expect(store).toContainText("ステップ1のあと");
    await expect(store).toContainText("src/store/");
    await review.getByRole("button", { name: "詳細をすべて開く" }).click();
    await expect(review.getByText("書いてよい場所", { exact: true })).toHaveCount(6);
    await shot(win, "m13-plan-review.png");
    // 送らなくても承認が見える。コメントなしの差し戻しは、コメント欄へ移して理由を示す（要件 Q132 (1)(6)）
    await expect(review.getByRole("button", { name: "承認", exact: true })).toBeInViewport({ ratio: 1 });
    await review.getByRole("button", { name: "差し戻し", exact: true }).click();
    await expect(review.getByRole("textbox", { name: "コメント" })).toBeFocused();
    await expect(review.getByRole("alert")).toHaveText("直してほしい点を、コメントに書いてください。");
    await expect(review.getByRole("alert")).toBeInViewport();
    await review.getByRole("button", { name: "承認", exact: true }).click();
    await expect(review).toBeHidden();

    // 部長が要件の整理のあと、画面と保存をまとめて依頼し、2人の報告が届くまで進める
    type Detail = { run: { tasks: { status: string }[]; plan: { steps: { status: string }[] } } };
    await expect
      .poll(
        async () =>
          (await api<Detail>(win, "GET", `/api/projects/${p.id}`)).run.tasks.filter((t) => t.status === "reported")
            .length,
        {
          timeout: 60_000,
        },
      )
      .toBe(2);

    // プロジェクトの詳細：フロー図と「いま動いているステップ」の1行
    await win
      .getByRole("navigation", { name: "ツールバー" })
      .getByRole("button", { name: "プロジェクト一覧", exact: true })
      .click();
    await win.getByRole("dialog", { name: "プロジェクト" }).getByRole("button", { name: TITLE }).click();
    const detail = win.getByRole("dialog", { name: TITLE });
    const sum = detail.getByRole("list", { name: "実行中のステップ" });
    await expect(sum).toContainText("作業中 0件");
    await expect(sum).toContainText("依頼待ち 1件");
    await expect(sum).toContainText("部長の確認待ち 2件");
    // 仕事の重さは料金でなく利用枠で示す（要件 Q083）。試験の応答には利用枠の状態がないため「—」
    await expect(detail.getByText("使用制限で停止")).toBeVisible();
    await expect(detail.getByText("週の枠（始め → 今）")).toBeVisible();
    await expect(detail.getByText("同じ期間のほかの利用も含みます")).toBeVisible();
    const flow = detail.getByRole("group", { name: "ワークフロー" });
    const card = (n: number) => flow.locator(`[data-seq="${n}"]`);
    const states = ["done", "review", "review", "ready", "waiting", "waiting"];
    for (const [i, s] of states.entries()) await expect(card(i + 1)).toHaveAttribute("data-state", s);
    await expect(card(5)).toContainText("待ち：2・3");
    await expect(card(6)).toContainText("待ち：4・5");
    // 列：左から右へ依存の深さで並び、同時に進められる2・3・4は同じ列
    const [b1, b2, b3, b4, b5, b6] = [
      await box(card(1)),
      await box(card(2)),
      await box(card(3)),
      await box(card(4)),
      await box(card(5)),
      await box(card(6)),
    ];
    expect(b2.x).toBeGreaterThan(b1.x);
    expect(b3.x).toBe(b2.x);
    expect(b4.x).toBe(b2.x);
    expect(b5.x).toBeGreaterThan(b2.x);
    expect(b6.x).toBeGreaterThan(b5.x);
    // 矢印：1→2・3・4、2・3→5、4・5→6。完了した1からの3本はアクセント色
    await expect(detail.locator(".pflow-edge")).toHaveCount(7);
    await expect(detail.locator(".pflow-edge.done")).toHaveCount(3);
    await shot(win, "m13-detail-flow.png");

    // キーボードで札を選ぶと、下に詳細（先に終えるステップ・書いてよい場所）が出る
    await card(5).focus();
    await win.keyboard.press("Enter");
    await expect(detail.getByRole("region", { name: "ステップ5の詳細" })).toContainText("ステップ2・3のあと");
    await win.keyboard.press("Enter");
    await expect(detail.getByRole("region", { name: "ステップ5の詳細" })).toBeHidden();
    // 1行の一覧から押すと、そのステップを選ぶ
    await sum.getByRole("button", { name: "4 @yamato" }).click();
    await expect(detail.getByRole("region", { name: "ステップ4の詳細" })).toContainText("tests/");
    await expect(card(4)).toBeFocused();
    await shot(win, "m13-detail-selected.png");

    // 計画のタブに、「先に完了するステップ」の列が付いた表がある（v0.133）
    await detail.getByRole("tab", { name: "計画" }).click();
    await expect(detail.getByRole("columnheader", { name: "先に完了するステップ" })).toBeVisible();
    await expect(detail.getByRole("row", { name: /統合.*ステップ2・3のあと/ })).toBeVisible();
    await detail.getByRole("tab", { name: "ワークフロー" }).click();
    await expect(flow).toBeVisible();

    // スマホ：上から下に流し、同時に進むステップをまとめる
    await win.getByRole("button", { name: "閉じる", exact: true }).click();
    await win.getByRole("navigation", { name: "ツールバー" }).getByRole("button", { name: "設定" }).click();
    await win.getByRole("tab", { name: "スマホ・タブレットからの操作" }).click();
    await win.getByRole("button", { name: "端末を追加" }).click();
    const pairing = await api<{ url: string }>(win, "POST", "/api/devices/pairings");
    const opened = app.waitForEvent("window");
    await app.evaluate(({ BrowserWindow }, url) => {
      const w = new BrowserWindow({ width: 393, height: 852, webPreferences: { partition: "phone" } });
      w.webContents.setUserAgent(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1",
      );
      void w.loadURL(url);
    }, pairing.url);
    const phone = await opened;
    await phone.waitForLoadState();
    const cdp = await phone.context().newCDPSession(phone);
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 0,
      height: 0,
      deviceScaleFactor: 0,
      mobile: false,
      screenWidth: 393,
      screenHeight: 852,
    });
    await phone.reload();
    await phone.waitForLoadState();
    await phone.getByRole("button", { name: "登録を申し込む" }).click();
    await win.getByRole("button", { name: "許可", exact: true }).click();
    const tabs = phone.getByRole("navigation", { name: "画面の切り替え" });
    await tabs.getByRole("button", { name: "プロジェクト" }).click({ timeout: 30_000 });
    await phone.getByText(TITLE).first().click();
    const pflow = phone.getByRole("group", { name: "ワークフロー" });
    const pcard = (n: number) => pflow.locator(`[data-seq="${n}"]`);
    await expect(pcard(1)).toBeVisible();
    await expect(pflow.getByText("同時に進む（3件）")).toBeVisible();
    const [p1, p2, p5, p6] = [await box(pcard(1)), await box(pcard(2)), await box(pcard(5)), await box(pcard(6))];
    expect(p2.y).toBeGreaterThan(p1.y);
    expect(p5.y).toBeGreaterThan(p2.y);
    expect(p6.y).toBeGreaterThan(p5.y);
    await pcard(6).scrollIntoViewIfNeeded();
    await shot(phone, "m13-phone-flow.png");
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

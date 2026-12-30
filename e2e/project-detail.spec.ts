import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron as electron, expect, type Locator, type Page, test } from "@playwright/test";
import { openInbox, toolbar } from "./ui.ts";

// プロジェクトの詳細の配置（要件 Q078、v0.131）：CEOの対応の操作がスクロールせずに見え、
// 書きかけのコメントが、資料を開いたり閉じたりしても消えないことを確かめる。実際のAIは使わない

const appDir = join(import.meta.dirname, "..", "apps", "desktop");
const TITLE = "新人向けに『良い議事録の書き方』を1ページにまとめる";
const COMMENT = "見本の議事録に、宿題の担当者と期限を足してください。";

type Bridge = { aidc: { request(m: string, p: string, b?: unknown): Promise<{ body: unknown }> } };
const api = <T>(win: Page, method: string, path: string, body?: unknown) =>
  win.evaluate(
    async ([m, p, b]) => (await (window as unknown as Bridge).aidc.request(m as string, p as string, b)).body,
    [method, path, body] as const,
  ) as Promise<T>;

/** 画面を送らずに、全体が見えているか */
const inView = async (win: Page, l: Locator) => {
  const [b, h] = [await l.boundingBox(), await win.evaluate(() => window.innerHeight)];
  return Boolean(b && b.y >= 0 && b.y + b.height <= h);
};

test("プロジェクトの詳細で対応でき、書きかけのコメントが画面を離れても残る", async () => {
  test.setTimeout(90_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-detail-"));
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
    const org = await api<{ departments: { id: string; name: string; managerId: string | null }[] }>(
      win,
      "GET",
      "/api/org",
    );
    const dept = org.departments.find((d) => d.name === "企画部");
    const p = await api<{ id: string; version: number }>(win, "POST", "/api/projects", {
      title: TITLE,
      body: "1ページの手引きを作る。",
      goal: "A4で1ページに収まる。",
    });
    await api(win, "POST", `/api/projects/${p.id}/request`, { departmentId: dept?.id, version: p.version });
    type Req = { kind: string; status: string; title: string };
    const kinds = async () =>
      (await api<Req[]>(win, "GET", "/api/inbox")).filter((r) => r.status === "open").map((r) => r.kind);
    await expect.poll(kinds, { timeout: 30_000 }).toEqual(["plan_review"]);

    const open = async () => {
      await toolbar(win).getByRole("button", { name: "プロジェクト一覧", exact: true }).click();
      await win.getByRole("dialog", { name: "プロジェクト" }).getByRole("button", { name: TITLE }).click();
    };
    const detail = win.getByRole("dialog", { name: TITLE });
    const acts = detail.getByRole("group", { name: "CEOの対応の操作" });

    // 計画書の確認：書きかけは、詳細に戻って開き直しても残る
    await open();
    const toPlan = acts.getByRole("button", { name: "計画書を確認" });
    expect(await inView(win, toPlan)).toBe(true);
    await toPlan.click();
    const review = win.getByRole("dialog", { name: "計画書の確認" });
    await review.getByRole("textbox").fill("見本を先に作ってください");
    await review.getByRole("button", { name: "戻る", exact: true }).click();
    await toPlan.click();
    await expect(review.getByRole("textbox")).toHaveValue("見本を先に作ってください");
    await review.getByRole("textbox").fill("");
    const boxes = review.getByRole("checkbox");
    await boxes.nth(Math.max(0, (await boxes.count()) - 2)).check();
    await review.getByRole("button", { name: "承認", exact: true }).click();
    await expect(review).toBeHidden();

    // 承認段階まで進める（途中の質問や報告には、受信箱と同じ操作を詳細から行う）
    await expect(detail).toBeVisible();
    await expect(async () => {
      const [k] = await kinds();
      if (k === "question") {
        await acts.getByRole("textbox").fill("おまかせします。");
        await acts.getByRole("button", { name: "回答", exact: true }).click({ timeout: 2000 });
      } else if (k === "report") await acts.getByRole("button", { name: "確認しました" }).click({ timeout: 2000 });
      else if (k === "plan_review") throw new Error("計画の変更");
      expect(await kinds()).toEqual(["stage_approval"]);
    }).toPass({ timeout: 40_000 });

    // 承認・差し戻しがスクロールせずに見え、目標・合格条件が添えてある
    const desk = detail.getByRole("region", { name: "CEOの対応" });
    await expect(desk).toContainText("A4で1ページに収まる。");
    for (const name of ["承認", "差し戻し"])
      expect(await inView(win, acts.getByRole("button", { name, exact: true }))).toBe(true);

    // 資料を開いて戻っても、Esc で閉じて開き直しても、受信箱でも、書きかけが残る
    await acts.getByRole("textbox").fill(COMMENT);
    await detail.getByRole("tab", { name: "依頼内容" }).click();
    const doc = desk.getByRole("list", { name: "確認する資料" }).getByRole("button").first();
    const docName = (await doc.getAttribute("title")) ?? "";
    await doc.click();
    const sheet = win.getByRole("dialog", { name: docName });
    await expect(sheet).toBeVisible();
    await sheet.getByRole("button", { name: "戻る", exact: true }).click();
    await expect(acts.getByRole("textbox")).toHaveValue(COMMENT);
    // 戻ったときは同じタブ、開き直したときは状態に合ったタブから見せる
    await expect(detail.getByRole("tab", { name: "依頼内容" })).toHaveAttribute("aria-selected", "true");
    await win.keyboard.press("Escape");
    await expect(detail).toBeHidden();
    await openInbox(win);
    const card = win
      .getByRole("region", { name: "Message" })
      .getByRole("article", { name: /^承認段階/ })
      .first();
    await expect(card.getByRole("textbox")).toHaveValue(COMMENT);
    await open();
    await expect(acts.getByRole("textbox")).toHaveValue(COMMENT);
    await expect(detail.getByRole("tab", { name: "ワークフロー" })).toHaveAttribute("aria-selected", "true");

    // 権限プロンプトも同じ場所に並び、1件ずつ答える
    const db = new DatabaseSync(join(dataDir, "aidc.sqlite"));
    db.function("aidc_mask", (v: unknown) => v as string);
    const run = db.prepare("SELECT id FROM project_runs WHERE project_id = ?").get(p.id) as { id: string };
    db.prepare(
      `INSERT INTO op_confirms (id, run_id, agent_run_id, employee_id, role, tool, op_key, label, detail, reason, unsandboxed, status)
       VALUES ('op-e2e', ?, 'ar-e2e', ?, 'manager', 'Bash', 'k1', 'コマンドを実行する', 'brew install go', '試験を動かすため', 1, 'paused')`,
    ).run(run.id, dept?.managerId ?? "");
    db.close();
    await win.reload();
    await open();
    await expect(detail).toContainText("対応待ち 2件（1件目）");
    // 画面を読み直しても残っている
    await expect(acts.getByRole("textbox")).toHaveValue(COMMENT);
    await detail.getByRole("button", { name: "次へ" }).click();
    await expect(desk).toContainText("brew install go");
    await expect(acts.getByRole("textbox")).toHaveValue("");
    expect(await inView(win, acts.getByRole("button", { name: "許可", exact: true }))).toBe(true);
    await acts.getByRole("button", { name: "許可", exact: true }).click();
    await expect(desk.getByRole("status")).toContainText(/権限プロンプト「コマンドを実行する」：.*許可しました/);

    // 差し戻すと、同じ場所に結果が出る。送った書きかけは消える
    await expect(acts.getByRole("textbox")).toHaveValue(COMMENT);
    await acts.getByRole("button", { name: "差し戻し", exact: true }).click();
    await expect(desk.getByRole("status")).toContainText("差し戻し済み");
    const kept = await win.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith("aidc.kept.")));
    expect(kept).toEqual([]);
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("「…」のメニューとタブをキーボードで操作でき、Esc はメニューだけを閉じる", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-detail-"));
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
    const org = await api<{ departments: { id: string }[] }>(win, "GET", "/api/org");
    const p = await api<{ id: string; version: number }>(win, "POST", "/api/projects", {
      title: TITLE,
      body: "1ページの手引きを作る。",
      goal: "A4で1ページに収まる。",
    });
    await api(win, "POST", `/api/projects/${p.id}/request`, {
      departmentId: org.departments[0]?.id,
      version: p.version,
    });
    await toolbar(win).getByRole("button", { name: "プロジェクト一覧", exact: true }).click();
    await win.getByRole("dialog", { name: "プロジェクト" }).getByRole("button", { name: TITLE }).click();
    const detail = win.getByRole("dialog", { name: TITLE });

    const more = detail.getByRole("button", { name: "その他の操作" });
    await more.focus();
    await win.keyboard.press("Enter");
    await expect(detail.getByRole("menuitem", { name: "プロジェクトを中止" })).toBeFocused();
    await win.keyboard.press("Escape");
    await expect(detail.getByRole("menu")).toHaveCount(0);
    await expect(more).toBeFocused();
    await expect(detail).toBeVisible();

    // 押したボタンが送っている間だけ無効になり、位置が外れても、Esc で閉じられる
    await detail.getByRole("button", { name: "中断", exact: true }).click();
    await expect(detail.getByRole("button", { name: "再開", exact: true })).toBeVisible();
    await win.evaluate(() => (document.activeElement as HTMLElement).blur());
    await win.keyboard.press("Escape");
    await expect(detail).toBeHidden();
    await toolbar(win).getByRole("button", { name: "プロジェクト一覧", exact: true }).click();
    await win.getByRole("dialog", { name: "プロジェクト" }).getByRole("button", { name: TITLE }).click();

    // ふだんはワークフローから開く。並びは、依頼内容、計画、ワークフロー、成果物、設定（v0.133）
    await expect(detail.getByRole("tab")).toHaveText(["依頼内容", "計画", "ワークフロー", "成果物", "設定"]);
    const plan = detail.getByRole("tab", { name: "計画" });
    await plan.focus();
    await win.keyboard.press("ArrowRight");
    await expect(detail.getByRole("tab", { name: "ワークフロー" })).toBeFocused();
    await expect(detail.getByRole("tab", { name: "ワークフロー" })).toHaveAttribute("aria-selected", "true");
    await win.keyboard.press("End");
    await expect(detail.getByRole("tabpanel", { name: "設定" })).toContainText("権限モード");
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

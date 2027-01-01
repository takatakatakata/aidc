import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron as electron, expect, type Page, test } from "@playwright/test";
import { openInbox, toolbar } from "./ui.ts";

// 許可ルール（Q135）、サンドボックスの外で動かすコマンド（Q136）、標準で試す（Q137）：
// 会社全体・社員・プロジェクトで決め、「確認」のルールで届いた確認は「この1回」だけに答える。スマホでは強める変更だけができる

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

const api = <T>(win: Page, method: string, path: string, body?: unknown) =>
  win.evaluate(
    async ([m, p, b]) => {
      const w = window as unknown as {
        aidc: { request(m: string, p: string, b?: unknown): Promise<{ body: unknown }> };
      };
      return (await w.aidc.request(m as string, p as string, b)).body;
    },
    [method, path, body] as const,
  ) as Promise<T>;

type Rules = { rules: { pattern: string; action: string; outside: boolean }[] };

test("許可ルールを会社全体・社員・プロジェクトで決め、標準で試す道具を選び、スマホでは強める変更だけをする", async () => {
  test.setTimeout(90_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-rules-"));
  const app = await electron.launch({
    args: [appDir],
    env: {
      ...process.env,
      AIDC_DATA_DIR: dataDir,
      AIDC_AGENT: "replay",
      AIDC_SEED: "sample",
      AIDC_VAULT: "memory",
      AIDC_TAILSCALE: "fake",
    },
  });
  const shot = async (page: Page, name: string) => {
    if (process.env.AIDC_SHOTS) await page.screenshot({ path: join(process.env.AIDC_SHOTS, name) });
  };
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible();
    const org = await api<{ departments: { id: string; managerId: string | null }[] }>(win, "GET", "/api/org");
    const dept = org.departments[0];
    const p = await api<{ id: string; version: number }>(win, "POST", "/api/projects", {
      title: "タスク管理アプリ",
      body: "作る",
      goal: "動く",
      completionApproval: false,
    });
    await api(win, "POST", `/api/projects/${p.id}/request`, { departmentId: dept?.id, version: p.version });
    const db = new DatabaseSync(join(dataDir, "aidc.sqlite"));
    db.function("aidc_mask", (v: unknown) => v as string);
    const run = db.prepare("SELECT id FROM project_runs WHERE project_id = ?").get(p.id) as { id: string };
    db.prepare("UPDATE project_runs SET phase = 'completed' WHERE id = ?").run(run.id);
    db.prepare(
      `INSERT INTO op_confirms (id, run_id, agent_run_id, employee_id, role, tool, op_key, label, detail, reason, unsandboxed, by_rule, status)
       VALUES ('op-rule', ?, 'ar-e2e', ?, 'manager', 'Bash', 'k1', 'サンドボックスの外でコマンドを実行する', 'git push origin work', '', 1, 1, 'paused')`,
    ).run(run.id, dept?.managerId ?? "");
    await win.reload();

    // 会社全体：用途の名前で足す。初めは「確認」で、外で動くと何が効かなくなるかを示す
    await toolbar(win).getByRole("button", { name: "設定" }).click();
    await win.getByRole("tab", { name: "権限" }).click();
    await shot(win, "rules-1-settings.png");
    await win.getByRole("button", { name: "会社全体の許可ルールを開く" }).click();
    const sheet = win.getByRole("dialog", { name: "許可ルール" });
    await expect(sheet).toContainText("ルールはまだありません");
    await sheet.getByRole("button", { name: "コマンドを追加" }).click();
    const form = sheet.getByRole("region", { name: "コマンドを追加" });
    await expect(form.getByRole("combobox", { name: "用途" })).toBeFocused();
    await expect(form).toContainText("あなたと同じ権限で動きます");
    await expect(form).toContainText("フックも、サンドボックスの外で動きます");
    await expect(form.getByRole("radio", { name: /^確認/ })).toBeChecked();
    await expect(form.getByRole("radio", { name: /^禁止/ })).toHaveCount(0);
    await shot(win, "rules-2-form.png");
    await form.getByRole("button", { name: "追加", exact: true }).click();
    // 自分で書く：空のままでは足せない
    await sheet.getByRole("button", { name: "コマンドを追加" }).click();
    // Cloudflare に公開：組み立て済みのものを送る形と、前の版に戻す2つを足し、ほかのアプリにも及ぶことを示す
    await form.getByRole("combobox", { name: "用途" }).selectOption({ label: "Cloudflare に公開" });
    await expect(form).toContainText("npx cf deploy --prebuilt *");
    await expect(form).toContainText("npx cf workers deployments create *");
    await expect(form).toContainText("ほかのアプリも上書きしたり、前の版に戻したりできます");
    await expect(form.getByRole("radio", { name: /^確認/ })).toBeChecked();
    await shot(win, "rules-2-cloudflare.png");
    await form.getByRole("combobox", { name: "用途" }).selectOption({ label: "コマンドを自分で書く" });
    await form.getByRole("checkbox", { name: "サンドボックスの外で動かす" }).uncheck();
    await form.getByRole("button", { name: "追加", exact: true }).click();
    await expect(form.getByRole("alert")).toHaveText("コマンドを入力してください");
    await form.getByRole("textbox", { name: "コマンド" }).fill("gh repo delete *");
    await form.getByRole("radio", { name: /^禁止/ }).check();
    await form.getByRole("button", { name: "追加", exact: true }).click();
    await expect(sheet.getByRole("checkbox", { name: "gh repo delete *をサンドボックスの外で動かす" })).toBeDisabled();
    await sheet.getByRole("button", { name: "保存" }).click();
    await expect(sheet).toContainText("保存しました");
    await shot(win, "rules-3-company.png");
    expect((await api<Rules>(win, "GET", "/api/permission-rules/company")).rules).toEqual([
      { pattern: "git push *", action: "ask", outside: true },
      { pattern: "git fetch *", action: "ask", outside: true },
      { pattern: "git pull *", action: "ask", outside: true },
      { pattern: "gh *", action: "ask", outside: true },
      { pattern: "gh repo delete *", action: "deny", outside: false },
    ]);
    // 戻ると、設定に件数を示す。保存していない変更は、離れる前に尋ねる
    await sheet.getByRole("radio", { name: "gh *：許可" }).check();
    await sheet.getByRole("button", { name: "戻る" }).click();
    await win.getByRole("button", { name: "保存せずに移る" }).click();
    await expect(win.getByRole("dialog", { name: "設定" })).toContainText("コマンド 5件（サンドボックスの外 4件）");
    await win.keyboard.press("Escape");

    // 受信箱：「確認」のルールで届いたものは、範囲を選ばずに答える
    await openInbox(win);
    const card = win.getByRole("article", { name: "権限プロンプト：サンドボックスの外でコマンドを実行する" });
    await expect(card).toContainText("許可ルールが「確認」のため");
    await expect(card.getByRole("radio")).toHaveCount(0);
    await shot(win, "rules-4-inbox.png");
    await card.getByRole("button", { name: "許可", exact: true }).click();
    await expect(card).toBeHidden();

    // プロジェクト：会社全体の「確認」に負ける「許可」は、そのことを示す
    await toolbar(win).getByRole("button", { name: "プロジェクト一覧", exact: true }).click();
    await win.getByRole("dialog", { name: "プロジェクト" }).getByRole("button", { name: "タスク管理アプリ" }).click();
    await win.getByRole("tab", { name: "設定" }).click();
    const row = (name: string) => win.getByRole("region", { name, exact: true });
    await row("標準で試す").getByRole("button", { name: "標準で試すを変更" }).click();
    await row("標準で試す").getByRole("radio", { name: "GitHub：標準で試す" }).check();
    await expect(row("標準で試す")).not.toContainText("準備が必要");
    await row("標準で試す").getByRole("radio", { name: "iOS での確認：標準で試す" }).check();
    await expect(row("標準で試す")).toContainText("準備が必要：「iOS シミュレーター」を許可ルールに追加");
    await row("標準で試す").getByRole("radio", { name: "ブラウザでの確認：標準で試す" }).check();
    await expect(row("標準で試す")).toContainText("準備が必要：Claude Code に Playwright のプラグインを追加");
    // 外で動かすコマンドが要らない道具は、準備を求めない
    await row("標準で試す").getByRole("radio", { name: "文字数を数える：標準で試す" }).check();
    await row("標準で試す").getByRole("radio", { name: "サーバーを止める：標準で試す" }).check();
    await row("標準で試す").getByRole("radio", { name: "プレビュー：標準で試す" }).check();
    await expect(
      row("標準で試す").getByRole("row", { name: /文字数を数える|サーバーを止める|プレビュー/ }),
    ).toHaveCount(3);
    await expect(
      row("標準で試す")
        .getByRole("row", { name: /文字数を数える|サーバーを止める|プレビュー/ })
        .filter({ hasText: "準備が必要" }),
    ).toHaveCount(0);
    await shot(win, "rules-5-trials.png");
    await row("標準で試す").getByRole("radio", { name: "ブラウザでの確認：AIDC の道具" }).check();
    await row("標準で試す").getByRole("button", { name: "保存" }).click();
    await expect(row("標準で試す")).toContainText("GitHub、iOS での確認、文字数を数える、サーバーを止める、プレビュー");
    await row("許可ルール").getByRole("button", { name: "許可ルールを開く" }).click();
    await expect(sheet).toContainText("プロジェクト「タスク管理アプリ」");
    await sheet.getByRole("button", { name: "コマンドを追加" }).click();
    await form.getByRole("radio", { name: /^許可/ }).check();
    await form.getByRole("button", { name: "追加", exact: true }).click();
    await expect(sheet).toContainText("会社全体の「確認」が優先されます");
    await sheet.getByRole("button", { name: "保存" }).click();
    await expect(sheet).toContainText("保存しました");
    await shot(win, "rules-6-project.png");
    await win.keyboard.press("Escape");

    // 社員：「外で動かす」の列がない
    await toolbar(win).getByRole("button", { name: "人事", exact: true }).click();
    await win
      .getByRole("dialog", { name: "人事" })
      .getByRole("row", { name: /高橋 美咲/ })
      .click();
    await win.getByRole("tab", { name: "権限" }).click();
    await win.getByRole("button", { name: "高橋 美咲の許可ルールを開く" }).click();
    await expect(sheet).toContainText("社員「高橋 美咲」");
    await expect(sheet.getByRole("columnheader", { name: "サンドボックスの外で動かす" })).toHaveCount(0);
    await shot(win, "rules-7-employee.png");
    await win.keyboard.press("Escape");

    // スマホ：強める変更だけができる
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
    await phone.getByRole("button", { name: "登録を申し込む" }).click();
    await expect(phone.getByText("PCの許可を待っています")).toBeVisible();
    const waiting = (await api<{ id: string; version: number; status: string }[]>(win, "GET", "/api/devices")).at(-1);
    await api(win, "POST", `/api/devices/${waiting?.id}/approve`, { version: waiting?.version });
    const tabs = phone.getByRole("navigation", { name: "画面の切り替え" });
    await tabs.getByRole("button", { name: "設定" }).click({ timeout: 30_000 });
    await phone.getByRole("button", { name: /緊急時の制限/ }).click();
    await phone.getByRole("button", { name: "会社全体の許可ルールを開く" }).click();
    const small = phone.getByRole("dialog", { name: "許可ルール" });
    await expect(small.getByRole("radio", { name: "git push *：許可" })).toBeDisabled();
    await expect(small.getByRole("button", { name: "git push *のルールを外す" })).toBeDisabled();
    await small.getByRole("radio", { name: "git push *：禁止" }).check();
    expect(await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    await shot(phone, "rules-8-phone.png");
    await small.getByRole("button", { name: "コマンドを追加" }).click();
    await shot(phone, "rules-9-phone-form.png");
    await small.getByRole("button", { name: "キャンセル" }).click();
    await small.getByRole("button", { name: "保存" }).click();
    await expect(small).toContainText("保存しました");
    expect((await api<Rules>(win, "GET", "/api/permission-rules/company")).rules[0]).toEqual({
      pattern: "git push *",
      action: "deny",
      outside: false,
    });
    db.close();
  } finally {
    await app.close();
  }
});

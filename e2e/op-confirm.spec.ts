import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron as electron, expect, type Page, test } from "@playwright/test";
import { openInbox, toolbar } from "./ui.ts";

// 権限プロンプト（Q123）：社員が範囲の外の操作をしようとして作業を区切った確認に、受信箱から答える。
// 「このプロジェクトでは今後も」で許すと決まりが残り、部長に続きの出来事が届く。決まりはプロジェクトの詳細で取り消せる。
// 社員の確認の道具は実際の AI でしか呼ばれないため、区切ったあとの確認を保存データに置いて試す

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

test("権限プロンプトに受信箱から答え、今後も許可した操作をプロジェクトの詳細で取り消し、サンドボックスを選ぶ", async () => {
  test.setTimeout(60_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-op-"));
  const app = await electron.launch({
    args: [appDir],
    env: { ...process.env, AIDC_DATA_DIR: dataDir, AIDC_AGENT: "replay", AIDC_SEED: "sample", AIDC_VAULT: "memory" },
  });
  const shot = async (page: Page, name: string) => {
    if (process.env.AIDC_SHOTS) await page.screenshot({ path: join(process.env.AIDC_SHOTS, name) });
  };
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible();
    const org = await api<{ departments: { id: string; name: string; managerId: string | null }[] }>(
      win,
      "GET",
      "/api/org",
    );
    const dept = org.departments[0];
    const p = await api<{ id: string; version: number }>(win, "POST", "/api/projects", {
      title: "Go の道具",
      body: "Go で道具を作る",
      goal: "動く",
      completionApproval: false,
    });
    await api(win, "POST", `/api/projects/${p.id}/request`, { departmentId: dept?.id, version: p.version });
    const db = new DatabaseSync(join(dataDir, "aidc.sqlite"));
    // 保存のときに秘密の値を伏せる関数（アプリの中では AIDC が用意する）
    db.function("aidc_mask", (v: unknown) => v as string);
    const run = db.prepare("SELECT id FROM project_runs WHERE project_id = ?").get(p.id) as { id: string };
    // 部長の実行を止めておく（再生する応答がないため）
    db.prepare("UPDATE project_runs SET phase = 'completed' WHERE id = ?").run(run.id);
    db.prepare(
      `INSERT INTO op_confirms (id, run_id, agent_run_id, employee_id, role, tool, op_key, label, detail, reason, unsandboxed, status)
       VALUES ('op-e2e', ?, 'ar-e2e', ?, 'manager', 'Bash', 'k1', 'サンドボックスの外でコマンドを実行する', 'brew install go', 'Go を入れて試験を動かすため', 1, 'paused')`,
    ).run(run.id, dept?.managerId ?? "");
    await win.reload();

    // 受信箱に確認が出て、対応待ちに数える
    await openInbox(win);
    const card = win.getByRole("article", { name: "権限プロンプト：サンドボックスの外でコマンドを実行する" });
    await expect(card).toContainText("brew install go");
    await expect(card).toContainText("Go を入れて試験を動かすため");
    await expect(card).toContainText("サンドボックスの外で動きます");
    await expect(card).toContainText("作業を区切っています");
    await shot(win, "op-1-inbox.png");
    await card.getByRole("radio", { name: /このプロジェクトでは今後も/ }).check();
    await card.getByRole("button", { name: "許可", exact: true }).click();
    // 答えたものは対応待ちから外れ、「すべて」で結果を示す
    await expect(card).toBeHidden();
    await win.getByRole("region", { name: "Message" }).getByRole("button", { name: "すべて" }).click();
    await expect(card).toContainText("許可しました（このプロジェクトでは今後も）");
    const ev = db
      .prepare("SELECT kind, body FROM manager_events WHERE run_id = ? AND kind = 'op_answered'")
      .get(run.id) as { body: string } | undefined;
    expect(ev?.body).toMatch(/許可しました/);

    // プロジェクトの詳細：許した操作を示し、取り消せる。権限モードを毎回聞くに変えられる
    await toolbar(win).getByRole("button", { name: "プロジェクト一覧", exact: true }).click();
    await win.getByRole("dialog", { name: "プロジェクト" }).getByRole("button", { name: "Go の道具" }).click();
    await win.getByRole("tab", { name: "設定" }).click();
    const row = (name: string) => win.getByRole("region", { name, exact: true });
    await expect(row("許可した操作")).toContainText("brew install go");
    await expect(row("操作の記録")).toContainText("CEOが操作を許可（このプロジェクトでは今後も）");
    await row("許可した操作").scrollIntoViewIfNeeded();
    await shot(win, "op-2-project.png");
    await row("許可した操作")
      .getByRole("button", { name: /の許可の取り消し/ })
      .click();
    await expect(row("許可した操作")).toContainText("ありません");
    // 選んだだけでは変わらず、「保存」で反映する
    const mode = () =>
      (db.prepare("SELECT permission_mode FROM projects WHERE id = ?").get(p.id) as { permission_mode: string })
        .permission_mode;
    await row("権限モード").getByRole("button", { name: "権限モードを変更" }).click();
    await row("権限モード")
      .getByRole("radio", { name: /^Manual/ })
      .check();
    expect(mode()).toBe("");
    await row("権限モード").getByRole("button", { name: "保存", exact: true }).click();
    await expect(row("権限モード").getByRole("radio")).toHaveCount(0);
    await expect(row("権限モード")).toContainText("Manual");
    expect(mode()).toBe("ask");

    // サンドボックス（Q124）：既定は「標準」。サンドボックスなしは守られなくなるものを確かめてから選ぶ
    const fenceOf = () => (db.prepare("SELECT fence FROM projects WHERE id = ?").get(p.id) as { fence: string }).fence;
    const fence = row("サンドボックス");
    await expect(fence).toContainText("会社全体の既定（標準）");
    await fence.getByRole("button", { name: "サンドボックスを変更" }).click();
    await fence.getByRole("radio", { name: /^サンドボックスなし/ }).check();
    const risk = fence.getByRole("region", { name: "このプロジェクトをサンドボックスなしにします" });
    await expect(risk).toContainText("AIDC の認証情報と保存データ");
    const go = fence.getByRole("button", { name: "サンドボックスなしにする" });
    await expect(go).toBeDisabled();
    await risk.scrollIntoViewIfNeeded();
    await shot(win, "op-3-fence-none.png");
    await risk.getByRole("checkbox", { name: "守られなくなるものを確認しました" }).check();
    await go.click();
    await expect(fence.getByRole("radio")).toHaveCount(0);
    await expect(fence).toContainText("サンドボックスなし");
    expect(fenceOf()).toBe("none");
    await fence.getByRole("button", { name: "サンドボックスを変更" }).click();
    await fence.getByRole("radio", { name: /^強化/ }).check();
    await fence.getByRole("button", { name: "保存", exact: true }).click();
    await expect(fence).toContainText("強化");
    await expect(fence.getByRole("radio")).toHaveCount(0);
    expect(fenceOf()).toBe("standard");
    db.close();
  } finally {
    await app.close();
  }
});

test("コマンドの確認に答えながら許可ルールに追加し、「確認」のルールを「許可」に変える。スマホでは広い形を選べない", async () => {
  test.setTimeout(90_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-op-rule-"));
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
    // 届いたときの印（opOf）と同じ作り方。印が合わないコマンドは、伏せられたものとして扱う
    const put = (id: string, command: string, o: { outside: boolean; byRule?: boolean }) =>
      db
        .prepare(
          `INSERT INTO op_confirms (id, run_id, agent_run_id, employee_id, role, tool, op_key, label, detail, reason, unsandboxed, by_rule, status)
           VALUES (?, ?, 'ar-e2e', ?, 'manager', 'Bash', ?, ?, ?, 'ログイン画面の変更を送るため', ?, ?, 'paused')`,
        )
        .run(
          id,
          run.id,
          dept?.managerId ?? "",
          createHash("sha256")
            .update(`Bash\0${command}${o.outside ? "\n[unsandboxed]" : ""}`)
            .digest("hex"),
          o.outside ? "サンドボックスの外でコマンドを実行する" : "コマンドを実行する",
          command,
          o.outside ? 1 : 0,
          o.byRule ? 1 : 0,
        );
    const rules = async () =>
      (
        await api<{ rules: { pattern: string; action: string; outside: boolean }[] }>(
          win,
          "GET",
          `/api/permission-rules/project?id=${p.id}`,
        )
      ).rules;
    put("op-push", "git push origin aidc/login", { outside: true });
    await win.reload();

    // 取り消せない操作は「このコマンドだけ」から始まる。広い形を選ぶと、足すルールをその場に示す
    await openInbox(win);
    const card = win.getByRole("article", { name: "権限プロンプト：サンドボックスの外でコマンドを実行する" });
    await expect(card.getByRole("radio", { name: /このプロジェクトでは今後も/ })).toHaveCount(0);
    await card.getByRole("radio", { name: /^許可ルールに追加/ }).check();
    const form = card.getByRole("group", { name: "許可する形" });
    await expect(form.getByRole("radio", { name: /^git push origin aidc\/login/ })).toBeChecked();
    await expect(card).toContainText("取り消せないことがあります");
    await expect(card.getByRole("radio", { name: /だけ（ほかのプロジェクトでも）/ })).toBeDisabled();
    await form.getByRole("radio", { name: /^git push \*/ }).check();
    await expect(card).toContainText("追加するルール：git push * を「許可」、サンドボックスの外で動かす");
    await card.scrollIntoViewIfNeeded();
    await shot(win, "op-rule-1-add.png");
    // 直した形が空なら押せず、当たらない形は断る
    await form.getByRole("button", { name: "文字を直す" }).click();
    const text = form.getByRole("textbox", { name: /^直した形/ });
    const go = card.getByRole("button", { name: "許可して追加" });
    await text.fill("");
    await expect(go).toBeDisabled();
    await text.fill("git pull *");
    await go.click();
    await expect(card).toContainText("今回のコマンドに当たる形で入力してください");
    expect(await rules()).toEqual([]);
    await text.fill("git push origin *");
    await shot(win, "op-rule-2-edit.png");
    await go.click();
    await expect(card).toBeHidden();
    await win.getByRole("region", { name: "Message" }).getByRole("button", { name: "すべて" }).click();
    await expect(card).toContainText("許可しました（git push origin * を許可ルールに追加）");
    expect(await rules()).toEqual([{ pattern: "git push origin *", action: "allow", outside: true }]);

    // 「確認」のルールで届いたものは、この1回か、次から確認しないか
    const now = await api<{ version: string }>(win, "GET", `/api/permission-rules/project?id=${p.id}`);
    await api(win, "PUT", `/api/permission-rules/project?id=${p.id}`, {
      rules: [{ pattern: "npx cf deploy --prebuilt *", action: "ask", outside: true }],
      version: now.version,
    });
    put("op-ask", "npx cf deploy --prebuilt --message a", { outside: false, byRule: true });
    db.prepare("UPDATE op_confirms SET unsandboxed = 1 WHERE id = 'op-ask'").run();
    await win.reload();
    await openInbox(win);
    const ask = win.getByRole("article", { name: "権限プロンプト：コマンドを実行する" });
    await expect(ask).toContainText("プロジェクトの許可ルールが「確認」のため");
    await expect(ask.getByRole("radio")).toHaveCount(2);
    await ask.getByRole("radio", { name: /^次から確認しない/ }).check();
    await expect(ask).toContainText("npx cf deploy --prebuilt * を「確認」から「許可」に変えます");
    await ask.scrollIntoViewIfNeeded();
    await shot(win, "op-rule-3-ask.png");
    await ask.getByRole("button", { name: "許可", exact: true }).click();
    await expect(ask).toBeHidden();
    expect(await rules()).toEqual([{ pattern: "npx cf deploy --prebuilt *", action: "allow", outside: true }]);

    // つないだコマンドは1つずつ選ぶ
    put("op-chain", "npm run build && npm test", { outside: true });
    await win.reload();
    await openInbox(win);
    await card.getByRole("radio", { name: /^許可ルールに追加/ }).check();
    await expect(card.getByRole("group", { name: /^許可する形（/ })).toHaveCount(2);
    await card.getByRole("group", { name: "許可する形（2つ目）" }).getByRole("radio", { name: "追加しない" }).check();
    await expect(card).toContainText("追加するルール：npm run * を「許可」");
    await card.scrollIntoViewIfNeeded();
    await shot(win, "op-rule-4-chain.png");

    // スマホ：広い形は選べず、同じコマンドだけを今後も許可できる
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
    const waiting = (await api<{ id: string; version: number }[]>(win, "GET", "/api/devices")).at(-1);
    await api(win, "POST", `/api/devices/${waiting?.id}/approve`, { version: waiting?.version });
    const small = phone.getByRole("article", { name: "権限プロンプト：サンドボックスの外でコマンドを実行する" });
    await phone
      .getByRole("navigation", { name: "画面の切り替え" })
      .getByRole("button", { name: /受信箱/ })
      .click({ timeout: 30_000 });
    await expect(small.getByRole("radio")).toHaveCount(3);
    await small.getByRole("radio", { name: /このプロジェクトでは今後も/ }).check();
    await expect(small).toContainText("広く許すのは、PC で行います");
    expect(await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    await shot(phone, "op-rule-5-phone.png");
    db.close();
  } finally {
    await app.close();
  }
});

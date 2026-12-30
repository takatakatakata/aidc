import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";
import { toolbar } from "./ui.ts";

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

// 設定の残りの項目（M7⑥）：実行管理の上限と中断・起動、オフィス表示、アクセス権限
test("実行管理・オフィス表示・アクセス権限を変えると、版に残り、画面と実行に反映する", async () => {
  test.setTimeout(60_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-settings-"));
  const pickDir = realpathSync(mkdtempSync(join(tmpdir(), "aidc-e2e-pick-")));
  const app = await electron.launch({
    args: [appDir],
    env: {
      ...process.env,
      AIDC_DATA_DIR: dataDir,
      AIDC_PICK_DIR: pickDir,
      AIDC_AGENT: "replay",
      AIDC_SEED: "sample",
      AIDC_VAULT: "memory",
    },
  });
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("heading", { name: "AIDC" })).toBeVisible();
    await expect(win.locator(".of-plaque", { hasText: "企画部" })).toContainText("待機中");

    // 画面の共通の決まり（要件 Q132）：タブを替えても高さは変わらず、保存は送らなくても見える。補足はその場に開く
    await win.getByRole("button", { name: "設定", exact: true }).click();
    const sheet = win.getByRole("dialog", { name: "設定" });
    const heights = new Set<number>();
    for (const name of ["Claude Code", "実行管理", "通知設定", "会社情報", "アクセス権限"]) {
      await sheet.getByRole("tab", { name, exact: true }).click();
      heights.add(Math.round((await sheet.boundingBox())?.height ?? 0));
      if (name !== "会社情報")
        await expect(sheet.getByRole("button", { name: "保存", exact: true })).toBeInViewport({ ratio: 1 });
    }
    expect(heights.size).toBe(1);
    await sheet.getByRole("tab", { name: "実行管理" }).click();
    const more = sheet.getByRole("button", { name: "補足" }).first();
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await more.click();
    await expect(more).toHaveAttribute("aria-expanded", "true");
    await expect(sheet.getByText(/AIDC全体の数です/)).toBeVisible();

    // 実行管理
    await win.getByRole("tab", { name: "実行管理" }).click();
    await win.getByLabel("1回の作業の時間の上限").fill("45");
    await win.getByRole("button", { name: "すぐに止める" }).click();
    await win.getByRole("button", { name: "中断して待つ" }).click();
    await win.getByLabel("参考の料金の表示").uncheck();
    await win.getByRole("button", { name: "保存", exact: true }).click();
    await expect(win.getByText(/保存しました（設定の版 1）/)).toBeVisible();
    await expect(win.getByRole("cell", { name: "30分 → 45分" })).toBeVisible();
    await expect(win.getByRole("cell", { name: "自動で続ける → 中断して待つ" })).toBeVisible();

    // オフィス表示
    await win.getByRole("tab", { name: "オフィス表示" }).click();
    await win.getByLabel("社員の動き").uncheck();
    await win.getByRole("button", { name: "部署名だけ" }).click();
    await win.getByLabel("最初に開くエリア").selectOption({ label: "企画部の部屋" });
    await win.getByRole("button", { name: "依頼済み", exact: true }).click();
    await win.getByRole("button", { name: "保存", exact: true }).click();
    await expect(win.getByText(/オフィスの表示に反映しました/)).toBeVisible();
    await expect(win.getByRole("cell", { name: "オフィス全体 → 企画部" })).toBeVisible();

    // Claude Code：Bash のアプリ全体のオン・オフはここにある（v0.108）。タブを移っても変更は残る
    await win.getByRole("tab", { name: "Claude Code", exact: true }).click();
    await win.getByLabel("Bash").uncheck();
    // アクセス権限
    await win.getByRole("tab", { name: "アクセス権限" }).click();
    await expect(win.getByLabel("Bash")).toHaveCount(0);
    await expect(win.getByText("登録していません（制限しない）")).toBeVisible();
    await win.getByRole("button", { name: "場所を追加" }).click();
    await expect(win.getByText(pickDir, { exact: true })).toBeVisible();
    await win.getByRole("button", { name: "すべて止める" }).click();
    await expect(win.getByRole("cell", { name: "Anthropic（Claude Code の推論）" })).toBeVisible();
    // 安全装置の欄に、内容といまの状態を常に示す（Q113）
    const safety = win.getByRole("region", { name: "安全装置" });
    await expect(safety.getByText("取り返しのつかない操作は断る")).toBeVisible();
    await expect(safety.getByText(/登録した機密値 0 件と、決まった形の値 \d+ 種類を調べます/)).toBeVisible();
    await expect(safety.getByText(/版の印 1日3回まで、書き込み 1時間に30件まで/)).toBeVisible();
    await win.getByRole("button", { name: "保存", exact: true }).click();
    await expect(win.getByText(/次の実行から、この範囲で動かします/)).toBeVisible();
    await expect(
      win.getByRole("cell", {
        name: "WebSearch・WebFetch、Bash、ブラウザでの確認 → WebSearch・WebFetch、ブラウザでの確認",
      }),
    ).toBeVisible();
    await expect(win.getByRole("cell", { name: `制限しない → ${pickDir}` })).toBeVisible();
    await expect(win.getByRole("cell", { name: "権限のとおり → すべて止める" })).toBeVisible();

    // GitHub：アプリ全体で使える操作で選ぶと、接続がないことを示して設定 › 外部ツールへ案内する（v0.117）。
    // 接続の設定は外部ツールで行う。トークンは前後の数文字だけを示し、main まで上げるときは危なさを確かめてから
    // 保存する。初めて登録すると GitHub を選んだ状態で保存する（Q112）
    await expect(win.getByRole("region", { name: "GitHub", exact: true })).toHaveCount(0);
    await win.getByLabel("GitHub", { exact: true }).check();
    await expect(win.locator(".cap-ready")).toContainText("接続を登録していません。");
    await win.getByRole("button", { name: "外部ツールで準備" }).click();
    const ghConn = win.getByRole("region", { name: "GitHub", exact: true });
    await expect(ghConn).toContainText("準備が要ります");
    await expect(ghConn.getByText("下の「トークンの作り方」のとおりに")).toBeVisible();
    await ghConn.getByLabel("トークン").fill(`github_pat_${"x1Y2".repeat(16)}`);
    await win.getByLabel("追加するリポジトリ（owner/repo）").fill("acme/app");
    await win.getByRole("button", { name: "リポジトリを追加" }).click();
    await win.getByLabel("acme/appの段階の上限").selectOption({ label: "main まで" });
    const register = ghConn.getByRole("button", { name: "登録", exact: true });
    await expect(register).toBeDisabled();
    await win.getByLabel("危なさと安全装置を確認しました").check();
    await register.click();
    await expect(win.getByText(`github_pat_x1Y2…x1Y2`)).toBeVisible();
    await expect(ghConn.getByRole("button", { name: "接続を確認" })).toBeVisible();
    await win.getByRole("tab", { name: "アクセス権限" }).click();
    await expect(win.getByRole("cell", { name: /→ .*、GitHub$/ })).toBeVisible();
    await expect(win.locator(".cap-ready")).toHaveCount(0);
    await expect(win.getByRole("button", { name: "保存", exact: true })).toBeDisabled();
    await win.getByRole("button", { name: "閉じる" }).click();

    // 社員の権限で GitHub の段階を選べる（上限の main まで）
    await win
      .getByRole("navigation", { name: "ツールバー" })
      .getByRole("button", { name: "人事", exact: true })
      .click();
    await win.getByRole("row", { name: /@ren/ }).click();
    await win.getByRole("button", { name: "社員の権限を変える" }).click();
    // GitHub もほかの権限と同じくチェックで選び、選ぶとリポジトリごとの段階を「読む」から選べる
    await expect(win.locator(".gh-cap select")).toHaveCount(0);
    await win.getByLabel("GitHub", { exact: true }).check();
    const gh = win.locator(".gh-cap select");
    await expect(gh).toHaveValue("read");
    await expect(gh.locator("option")).toHaveText(["なし", "読む", "作業用ブランチ", "main まで"]);
    await gh.selectOption({ label: "作業用ブランチ" });
    await win.getByRole("button", { name: "保存", exact: true }).click();
    await expect(win.getByText(/、GitHub「acme\/app」：作業用ブランチ$/)).toBeVisible();
    // 外部への送信を「すべて止める」にしているため、実際に使える権限には入らない（設定は残る）
    await expect(win.getByRole("listitem").filter({ hasText: "GitHub" })).toHaveCount(0);
    // 部署の一覧では、リポジトリごとに段階を選ぶ。main までを選ぶと、危なさと安全装置を示す（Q121）
    await win.getByRole("button", { name: "部署の管理" }).click();
    const caps = win.getByRole("region", { name: "部長とメンバーの権限" });
    await expect(caps.getByLabel("小林 蓮：GitHub「acme/app」")).toHaveValue("branch");
    await expect(caps.getByLabel("全員：GitHub「acme/app」")).toHaveValue("mixed");
    await expect(caps.getByText("停止中", { exact: true }).first()).toBeVisible();
    await caps.getByLabel("中村 葵：GitHub「acme/app」").selectOption({ label: "main まで" });
    await expect(caps.getByText("危なさ", { exact: true })).toBeVisible();
    if (process.env.AIDC_SHOTS) {
      await caps.evaluate((el) => el.scrollIntoView({ block: "start" }));
      await win.screenshot({ path: join(process.env.AIDC_SHOTS, "caps-github.png") });
    }
    await caps.getByRole("button", { name: "キャンセル", exact: true }).click();
    await win.getByRole("button", { name: "閉じる" }).click();

    // 画面への反映：部署の札は部署名だけ、利用枠に料金を出さない、プロジェクト一覧は依頼済みで開く
    await expect(win.locator(".of-plaque", { hasText: "企画部" })).not.toContainText("待機中");
    await win.getByRole("button", { name: /^使用量/ }).click();
    await expect(win.getByRole("dialog", { name: "使用量" })).toBeVisible();
    await expect(win.getByRole("columnheader", { name: "参考の料金" })).toHaveCount(0);
    await win.getByRole("button", { name: "閉じる" }).click();
    await toolbar(win).getByRole("button", { name: "プロジェクト一覧" }).click();
    await expect(win.getByRole("button", { name: "依頼済み", exact: true })).toHaveAttribute("aria-pressed", "true");
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(pickDir, { recursive: true, force: true });
  }
});

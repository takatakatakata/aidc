import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";
import { toolbar } from "./ui.ts";

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

// 設定（段階3。要件「設定 › 共通」・Q132）：左の目次から分類を選び、右の見出しごとに変えて保存する
test("設定の目次から実行・表示・ツール・権限・データを変えると、履歴に残り、画面と実行に反映する", async () => {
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

    // 左の目次は短い1語の10項目。どれを開いても画面の大きさは変わらず、保存は送らなくても見える（Q132）
    await win.getByRole("button", { name: "設定", exact: true }).click();
    const sheet = win.getByRole("dialog", { name: "設定" });
    const tab = (name: string) => sheet.getByRole("tab", { name, exact: true });
    const save = sheet.getByRole("button", { name: "保存", exact: true });
    const names = ["権限", "ツール", "モデル", "実行", "会社", "表示", "通知", "モバイル", "データ", "アプリ"];
    await expect(sheet.getByRole("tab")).toHaveText(names);
    const heights = new Set<number>();
    for (const name of names) {
      await tab(name).click();
      await expect(tab(name)).toHaveAttribute("aria-selected", "true");
      heights.add(Math.round((await sheet.boundingBox())?.height ?? 0));
      await expect(save).toBeInViewport({ ratio: 1 });
    }
    expect(heights.size).toBe(1);

    // 補足は、その場に開く
    await tab("実行").click();
    const more = sheet.getByRole("button", { name: "補足" }).first();
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await more.click();
    await expect(more).toHaveAttribute("aria-expanded", "true");
    await expect(sheet.getByText(/部長とメンバーの作業を合わせた数です/)).toBeVisible();

    // 範囲の外は、項目の下に理由を示して保存しない
    await sheet.getByLabel("作業1回の制限時間").fill("1");
    await expect(sheet.getByText("5〜240の数を入力してください")).toBeVisible();
    await save.click();
    await expect(sheet.getByRole("alert").filter({ hasText: "入力できる範囲の外です" })).toBeVisible();
    // 実行と表示をまとめて変える。分類を移っても変更は残り、目次に印が付く
    await sheet.getByLabel("作業1回の制限時間").fill("45");
    await sheet.getByRole("radio", { name: /^すぐに停止/ }).check();
    await sheet.getByRole("radio", { name: /^中断したまま待機/ }).check();
    await tab("表示").click();
    await expect(sheet.locator(".side-mark")).toHaveCount(1);
    await sheet.getByLabel("社員のアニメーション").uncheck();
    await sheet.getByRole("radio", { name: "部署名のみ" }).check();
    await sheet.getByLabel("起動時の表示エリア").selectOption({ label: "企画部の部屋" });
    await sheet.getByRole("radio", { name: "未依頼" }).check();
    await expect(sheet.getByText("7件の変更があります")).toBeVisible();
    await expect(sheet.locator(".side-mark")).toHaveCount(2);
    await save.click();
    await expect(sheet.getByText("保存しました", { exact: true })).toBeVisible();
    await expect(sheet.locator(".side-mark")).toHaveCount(0);

    // 変更履歴は「開く」の先にあり、戻ると元の行に戻る
    const openLog = async () => {
      await tab("アプリ").click();
      await sheet.getByRole("button", { name: "設定の変更履歴を開く" }).click();
    };
    await openLog();
    await expect(sheet.getByRole("cell", { name: "30分 → 45分" })).toBeVisible();
    await expect(sheet.getByRole("cell", { name: "自動で再開 → 中断したまま待機" })).toBeVisible();
    await expect(sheet.getByRole("cell", { name: "オフィス全体 → 企画部" })).toBeVisible();
    await sheet.getByRole("button", { name: "アプリに戻る" }).click();
    await expect(sheet.getByRole("button", { name: "設定の変更履歴を開く" })).toBeFocused();

    // データ：専用フォルダの範囲
    await tab("データ").click();
    await sheet.getByRole("button", { name: "フォルダを追加" }).click();
    await expect(sheet.getByText(pickDir, { exact: true })).toBeVisible();
    // ツール：Bash を会社全体で外す
    await tab("ツール").click();
    await sheet.getByRole("checkbox", { name: "Bash" }).uncheck();
    // 権限：外部への送信をすべて禁止にすると、送信先の一覧に反映する
    await tab("権限").click();
    await sheet.getByRole("radio", { name: /^すべて禁止/ }).check();
    await sheet.getByRole("button", { name: "送信先の一覧を開く" }).click();
    await expect(sheet.getByRole("cell", { name: /^Anthropic/ })).toBeVisible();
    await sheet.getByRole("button", { name: "権限に戻る" }).click();
    await save.click();
    await expect(sheet.getByText("保存しました", { exact: true })).toBeVisible();
    await openLog();
    await expect(
      sheet.getByRole("cell", {
        name: "WebSearch・WebFetch、Bash、ブラウザでの確認、スキル・道具の導入 → WebSearch・WebFetch、ブラウザでの確認、スキル・道具の導入",
      }),
    ).toBeVisible();
    await expect(sheet.getByRole("cell", { name: new RegExp(`→ ${pickDir}$`) })).toBeVisible();
    await expect(sheet.getByRole("cell", { name: "権限に従う → すべて禁止" })).toBeVisible();

    // GitHub：許可と準備が1つの行に並び、「開く」で接続を設定する（v0.134）。トークンは前後の数文字だけを示し、
    // マージまで上げるときはリスクを確かめてから保存する。初めて登録すると GitHub を許可した状態になる（Q112）
    await tab("ツール").click();
    const ghRow = sheet.getByRole("listitem").filter({ has: win.getByRole("checkbox", { name: "GitHub" }) });
    await expect(ghRow).toContainText("準備が必要");
    await sheet.getByRole("button", { name: "GitHubを開く" }).click();
    const ghConn = sheet.getByRole("region", { name: "GitHub", exact: true });
    await expect(ghConn).toContainText("準備が必要");
    await ghConn.getByLabel("トークン").fill(`github_pat_${"x1Y2".repeat(16)}`);
    await ghConn.getByLabel("追加するリポジトリ（owner/repo）").fill("acme/app");
    await ghConn.getByRole("button", { name: "リポジトリを追加" }).click();
    await ghConn.getByLabel(/^acme\/appの/).selectOption({ label: "マージ" });
    const register = ghConn.getByRole("button", { name: "登録", exact: true });
    await register.click();
    await expect(ghConn.getByText("リスクと安全対策を確認し、チェックを付けてください")).toBeVisible();
    await ghConn.getByLabel("リスクと安全対策を確認しました").check();
    await register.click();
    await expect(ghConn.getByText("github_pat_x1Y2…x1Y2")).toBeVisible();
    await expect(ghConn.getByRole("button", { name: "接続を確認" })).toBeVisible();
    await sheet.getByRole("button", { name: "ツールに戻る" }).click();
    await expect(sheet.getByRole("checkbox", { name: "GitHub" })).toBeChecked();
    await expect(save).toBeDisabled();
    await win.getByRole("button", { name: "閉じる", exact: true }).click();

    // 安全対策は、使い方に内容といまの状態を示す（Q113）
    await win.getByRole("button", { name: "使い方", exact: true }).click();
    await win.getByRole("tab", { name: "安全対策" }).click();
    const safety = win.getByRole("region", { name: "安全対策" });
    await expect(safety.getByText("取り消せない操作の拒否")).toBeVisible();
    await expect(safety.getByText(/APIキーなどの形式 \d+ 種類を検査します/)).toBeVisible();
    await expect(safety.getByText(/バージョンタグ 1日3回まで、書き込み 1時間に30件まで/)).toBeVisible();
    await win.getByRole("button", { name: "閉じる", exact: true }).click();

    // 社員の権限で GitHub の段階を選べる（上限のマージまで）
    await win
      .getByRole("navigation", { name: "ツールバー" })
      .getByRole("button", { name: "人事", exact: true })
      .click();
    await win.getByRole("row", { name: /@ren/ }).click();
    await win.getByRole("tab", { name: "権限", exact: true }).click();
    await win.getByRole("button", { name: "社員の権限を変更" }).click();
    // GitHub もほかの権限と同じくチェックで選び、選ぶとリポジトリごとの段階を「読み取り」から選べる
    await expect(win.locator(".gh-cap select")).toHaveCount(0);
    await win.getByLabel("GitHub", { exact: true }).check();
    const gh = win.locator(".gh-cap select");
    await expect(gh).toHaveValue("read");
    await expect(gh.locator("option")).toHaveText(["なし", "読み取り", "書き込み", "マージ"]);
    await gh.selectOption({ label: "書き込み" });
    await win.getByRole("button", { name: "保存", exact: true }).click();
    // 外部送信の制限を「すべて禁止」にしているため、付与元に「会社全体でオフ」と示す（設定は残る）
    await expect(win.getByRole("row", { name: "GitHub「acme/app」：書き込み 会社全体でオフ" })).toBeVisible();
    // 部署の一覧では、リポジトリごとに段階を選ぶ。マージを選ぶと、リスクと安全対策を示す（Q121）
    await win.getByRole("tab", { name: "概要", exact: true }).click();
    await win.getByRole("button", { name: "企画部", exact: true }).last().click();
    await win.getByRole("button", { name: "権限を変更", exact: true }).click();
    const caps = win.getByRole("region", { name: "企画部の権限" });
    await expect(caps.getByLabel("小林 蓮：GitHub「acme/app」")).toHaveValue("branch");
    await expect(caps.getByLabel("全員：GitHub「acme/app」")).toHaveValue("mixed");
    await expect(caps.getByText("オフ", { exact: true }).first()).toBeVisible();
    await caps.getByLabel("中村 葵：GitHub「acme/app」").selectOption({ label: "マージ" });
    await expect(caps.getByText("リスク", { exact: true })).toBeVisible();
    if (process.env.AIDC_SHOTS) {
      await caps.evaluate((el) => el.scrollIntoView({ block: "start" }));
      await win.screenshot({ path: join(process.env.AIDC_SHOTS, "caps-github.png") });
    }
    await win.getByRole("button", { name: "元に戻す", exact: true }).click();
    await win.getByRole("button", { name: "閉じる" }).click();

    // 画面への反映：部署の札は部署名だけ、使用量に料金を出さない、プロジェクト一覧は選んだ「未依頼」で開く
    await expect(win.locator(".of-plaque", { hasText: "企画部" })).not.toContainText("待機中");
    await win.getByRole("button", { name: /^使用量/ }).click();
    await expect(win.getByRole("dialog", { name: "使用量" })).toBeVisible();
    await expect(win.getByRole("columnheader", { name: "参考の料金" })).toHaveCount(0);
    await win.getByRole("button", { name: "閉じる" }).click();
    await toolbar(win).getByRole("button", { name: "プロジェクト一覧" }).click();
    await expect(win.getByRole("button", { name: /^未依頼/ })).toHaveAttribute("aria-pressed", "true");
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(pickDir, { recursive: true, force: true });
  }
});

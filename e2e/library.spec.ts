import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, type Page, test } from "@playwright/test";

// 資料室・ゴミ箱・定期実行の設定（M5）。実際のAIは使わない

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

async function launch(name: string) {
  const dataDir = mkdtempSync(join(tmpdir(), `aidc-e2e-${name}-`));
  const app = await electron.launch({
    args: [appDir],
    env: { ...process.env, AIDC_DATA_DIR: dataDir, AIDC_AGENT: "replay", AIDC_SEED: "sample" },
  });
  const win = await app.firstWindow();
  await expect(win.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible();
  return {
    win,
    close: async () => {
      await app.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

test("会社の資料室に資料を追加して読み、ゴミ箱に移して元に戻す", async () => {
  const { win, close } = await launch("library");
  try {
    await win.getByRole("navigation", { name: "ツールバー" }).getByRole("button", { name: "資料室" }).click();
    const places = win.getByRole("navigation", { name: "保存先" });
    await places.getByRole("button", { name: /^会社/ }).click();
    await win.getByRole("button", { name: "資料を追加" }).click();
    const add = win.getByRole("form", { name: "会社の資料室に資料を追加" });
    await add.getByRole("radio", { name: "本文を書く" }).check();
    await add.getByLabel("名前").fill("表現ルール");
    await add.getByLabel("本文", { exact: true }).fill("# 表現ルール\n\n- 敬体で書く\n- 数字は半角");
    await add.getByRole("button", { name: "追加", exact: true }).click();
    await expect(add).toBeHidden();

    // 資料はアイコンで並ぶ（要件 Q129）。Markdown を整形して表示する
    await win.getByRole("button", { name: /表現ルール/ }).click();
    await expect(win.getByRole("heading", { name: "表現ルール", level: 1 })).toBeVisible();
    await expect(win.getByRole("listitem").filter({ hasText: "敬体で書く" })).toBeVisible();
    // CEO向けの印を「情報」のタブで付ける（要件 Q129 (3)）
    await win.getByRole("tab", { name: "情報" }).click();
    await win.getByRole("checkbox", { name: "Message でほかの資料より先に出す" }).check();
    await expect(win.getByRole("checkbox", { name: "Message でほかの資料より先に出す" })).toBeChecked();

    // ゴミ箱に移す（確認してから）
    await win.getByRole("button", { name: "その他の操作" }).click();
    await win.getByRole("menuitem", { name: "ゴミ箱に移す" }).click();
    await expect(win.getByText("ゴミ箱に移します。30日間は元に戻せます。")).toBeVisible();
    await win.getByRole("button", { name: "ゴミ箱に移す" }).click();
    await expect(places.getByRole("button", { name: /^ゴミ箱\s*1/ })).toBeVisible();
    await places.getByRole("button", { name: /^ゴミ箱/ }).click();
    const row = win.getByRole("row", { name: /表現ルール/ });
    await expect(row).toContainText("会社の資料室");
    await expect(row).toContainText("30日");

    // 完全に削除は確認を挟む。やめて、元に戻す
    await row.getByRole("button", { name: "完全に削除" }).click();
    await expect(win.getByText(/完全に削除します。すべての版のファイルを削除し、元に戻せません/)).toBeVisible();
    await win.getByRole("button", { name: "キャンセル", exact: true }).click();
    await row.getByRole("button", { name: "元に戻す" }).click();
    await expect(win.getByText("ゴミ箱は空です。")).toBeVisible();
    // 0件になったら件数を添えない
    await expect(places.getByRole("button", { name: "ゴミ箱", exact: true })).toBeVisible();
    await places.getByRole("button", { name: /^会社\s*1/ }).click();
    await expect(win.getByRole("button", { name: /表現ルール/ })).toBeVisible();
    // CEO向けの資料は「CEO向け」のフォルダにも集まる
    await expect(win.getByRole("button", { name: /CEO向け.*1件/ })).toBeVisible();
    // 表の表示に切り替えられる
    await win.getByRole("button", { name: "表で表示" }).click();
    await expect(win.getByRole("row", { name: /表現ルール/ })).toBeVisible();
    await win.getByRole("button", { name: "アイコンで表示" }).click();
    // 閉じて開き直しても、前に見ていた所から始まる
    await win.getByRole("button", { name: "閉じる", exact: true }).click();
    await win.getByRole("navigation", { name: "ツールバー" }).getByRole("button", { name: "資料室" }).click();
    await expect(places.getByRole("button", { name: /^会社/ })).toHaveAttribute("aria-current", "true");
  } finally {
    await close();
  }
});

test("見た目の資料：Markdownの色の番号に色見本が付き、図（SVG）は絵として出て、中のスクリプトは動かない", async () => {
  const { win, close } = await launch("visual");
  const dir = mkdtempSync(join(tmpdir(), "aidc-e2e-svg-"));
  try {
    const svg = join(dir, "配色見本.svg");
    writeFileSync(
      svg,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 80"><rect width="240" height="80" fill="#1B2A4A"/><circle cx="60" cy="40" r="24" fill="#FFEEF5"/><rect x="120" y="20" width="80" height="40" fill="#4A3E36" stroke="#FF8A3D" stroke-width="3"/><script>document.title="ran"</script></svg>`,
    );
    await api(win, "POST", "/api/documents", {
      place: "company",
      title: "アート方針",
      body: "# アート方針\n\n| 部分 | 色 |\n|---|---|\n| 傘 | **#FFEEF5** |\n| ふち | `#FF8A3D` |\n| 課題 | #123 |\n",
    });
    await api(win, "POST", "/api/documents", { place: "company", title: "配色見本", path: svg });

    await win.getByRole("navigation", { name: "ツールバー" }).getByRole("button", { name: "資料室" }).click();
    const places = win.getByRole("navigation", { name: "保存先" });
    await places.getByRole("button", { name: /^会社/ }).click();
    await win.getByRole("button", { name: /アート方針/ }).click();
    const md = win.locator(".doc-body.md");
    await expect(md.getByRole("table")).toBeVisible();
    await expect(md.locator(".sw")).toHaveCount(2);
    await expect(md.locator(".sw").first()).toHaveCSS("background-color", "rgb(255, 238, 245)");
    await expect(md.getByRole("cell", { name: "#FFEEF5" })).toBeVisible();
    if (process.env.AIDC_SHOTS) await win.screenshot({ path: join(process.env.AIDC_SHOTS, "swatch.png") });
    await win.getByRole("button", { name: "戻る" }).click();
    await places.getByRole("button", { name: /^会社/ }).click();

    await win.getByRole("button", { name: /配色見本/ }).click();
    const img = win.getByRole("img", { name: "配色見本" });
    await expect(img).toBeVisible();
    await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    expect(await win.title()).not.toBe("ran");
    if (process.env.AIDC_SHOTS) await win.screenshot({ path: join(process.env.AIDC_SHOTS, "svg.png") });
  } finally {
    await close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("定期実行をフォームとCron式で設定し、説明・Cron式・次回の予定を確認して保存する", async () => {
  const { win, close } = await launch("schedule");
  try {
    await win.getByRole("button", { name: "プロジェクトを作成" }).click();
    await win.locator("#pf-title").fill("週次のショート動画");
    await win.locator("#pf-body").fill("新商品の紹介動画を作る");
    await win.locator("#pf-goal").fill("30秒に収まる");
    await win.getByText("同じ内容で定期的に実行する").click();

    // 毎週：月曜に水・金を足す
    await win.getByRole("button", { name: "水", exact: true }).click();
    await win.getByRole("button", { name: "金", exact: true }).click();
    await expect(win.getByText("毎週月・水・金曜 9:00")).toBeVisible();
    await expect(win.getByText("0 9 * * 1,3,5")).toBeVisible();
    await expect(win.locator(".sc-next li")).toHaveCount(3);

    // Cron式で書く。短すぎる間隔は理由を示し、保存できない
    await win.getByRole("button", { name: "Cron式で編集" }).click();
    await expect(win.getByLabel("Cron式")).toHaveValue("0 9 * * 1,3,5");
    await win.getByLabel("Cron式").fill("*/30 * * * *");
    await expect(win.getByText("1時間より短い間隔では実行できません")).toBeVisible();
    // 作成は押せるままにし、押すと直す所を示す（要件 Q132 (6)）
    await win.getByRole("button", { name: "作成", exact: true }).click();
    await expect(win.getByText("定期実行の予定を確認してください")).toBeVisible();
    // フォームで表せない式は、確かめてから切り替える
    await win.getByLabel("Cron式").fill("0 9,17 * * *");
    await expect(win.getByText("フォームでは表せない式です")).toBeVisible();
    // フォームで表せる式は、合う繰り返し方で開く
    await win.getByLabel("Cron式").fill("45 7 * * 2,4");
    await win.getByRole("button", { name: "フォームで編集" }).click();
    await expect(win.getByRole("button", { name: "火", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(win.getByLabel("時刻")).toHaveValue("07:45");

    await win.getByRole("button", { name: "作成", exact: true }).click();
    await expect(win.getByText("Cron式 45 7 * * 2,4")).toBeVisible();
    const list = await api<{ title: string; recurring: string }[]>(win, "GET", "/api/projects");
    expect(list.find((p) => p.title === "週次のショート動画")?.recurring).toBe("毎週火・木曜 7:45");
  } finally {
    await close();
  }
});

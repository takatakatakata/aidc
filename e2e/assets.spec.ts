import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";

// 素材棚（Q126、M21）：Unity のダウンロードとフォルダを棚に入れ、プロジェクトの「使う素材」で選ぶ。実際のAIは使わない

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

test("素材を棚に入れ、プロジェクトで選び、依頼の前でも詳細から変えられる", async () => {
  const root = mkdtempSync(join(tmpdir(), "aidc-e2e-assets-"));
  const dataDir = join(root, "data");
  const home = join(root, "home");
  const pkgDir = join(home, "Library", "Unity", "Asset Store-5.x", "Ruins Co", "3D Models");
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(join(pkgDir, "Stylized Ruins.unitypackage"), "p");
  writeFileSync(join(pkgDir, "Ruins Props.unitypackage"), "pp");
  writeFileSync(join(pkgDir, "Ruins Sky.unitypackage"), "ppp");
  const steps = join(root, "足音");
  mkdirSync(steps);
  writeFileSync(join(steps, "step.wav"), "w");
  const app = await electron.launch({
    args: [appDir],
    env: {
      ...process.env,
      AIDC_DATA_DIR: dataDir,
      AIDC_AGENT: "replay",
      AIDC_SEED: "sample",
      AIDC_ASSET_HOME: home,
      AIDC_PICK_DIR: steps,
    },
  });
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible();
    const toolbar = win.getByRole("navigation", { name: "ツールバー" });
    await toolbar.getByRole("button", { name: "資料室" }).click();
    await win.getByRole("navigation", { name: "保存先" }).getByRole("button", { name: "素材" }).click();
    await expect(win.getByText("素材はまだありません。")).toBeVisible();

    // Unity でダウンロード済みの素材を棚に入れる。登録の欄は横に開き、ライセンスは標準の規約を入れておく
    const shelfTab = win.getByRole("tab", { name: /^素材棚/ });
    const unityTab = win.getByRole("tab", { name: /^Unity でダウンロード済み/ });
    await unityTab.click();
    await expect(unityTab).toContainText("3");
    await win.getByRole("checkbox", { name: "「Stylized Ruins」を選ぶ" }).check();
    await win.getByRole("button", { name: "1件を追加" }).click();
    const bulk = win.getByRole("form", { name: "まとめて追加" });
    await expect(bulk.getByLabel(/ライセンス/)).toHaveValue("Standard Unity Asset Store EULA");
    await bulk.getByLabel(/分類/).fill("背景");
    await bulk.getByRole("button", { name: "1件を追加" }).click();
    await expect(bulk).toBeHidden();
    await shelfTab.click();
    await expect(win.getByRole("button", { name: "「Stylized Ruins」を編集" })).toContainText("背景");

    // 残りの2件は、探して選び、まとめて棚に入れる
    await unityTab.click();
    await win.getByRole("searchbox", { name: "ダウンロード済みの素材を探す" }).fill("sky");
    await expect(win.getByRole("checkbox", { name: "「Ruins Props」を選ぶ" })).toHaveCount(0);
    await win.getByRole("checkbox", { name: "「Ruins Sky」を選ぶ" }).check();
    await win.getByRole("searchbox", { name: "ダウンロード済みの素材を探す" }).fill("");
    await win.getByRole("checkbox", { name: "「Ruins Props」を選ぶ" }).check();
    await win.getByRole("button", { name: "2件を追加" }).click();
    await bulk.getByLabel(/分類/).fill("小物");
    if (process.env.AIDC_SHOTS) await win.screenshot({ path: join(process.env.AIDC_SHOTS, "asset-bulk.png") });
    await bulk.getByRole("button", { name: "2件を追加" }).click();
    await expect(bulk).toBeHidden();
    await expect(win.getByRole("button", { name: "「Ruins Props」を編集" })).toContainText("小物");
    // 棚に入れ終えたら、Unity のタブは出さない
    await expect(unityTab).toHaveCount(0);

    // 分類で絞り込める
    await win.getByRole("combobox", { name: "分類" }).selectOption("小物");
    await expect(win.getByRole("button", { name: /を編集$/ })).toHaveCount(2);
    await win.getByRole("combobox", { name: "分類" }).selectOption("");

    // フォルダの素材を棚に入れる
    await win.getByRole("button", { name: "フォルダを追加" }).click();
    await expect(win.getByRole("form", { name: "素材を追加" }).getByLabel("名前")).toHaveValue("足音");
    await win.getByLabel("ライセンス").fill("CC0");
    await win.getByRole("form", { name: "素材を追加" }).getByRole("button", { name: "追加", exact: true }).click();
    await expect(win.getByRole("button", { name: "「足音」を編集" })).toContainText("フォルダ");

    // プロジェクトの作成で選ぶ
    await win.getByRole("button", { name: "閉じる" }).click();
    await toolbar.getByRole("button", { name: "プロジェクトを作成" }).click();
    await win.getByLabel("プロジェクト名").fill("遺跡の3つ目の場面");
    await win.getByRole("textbox", { name: "内容" }).fill("場面を足す");
    await win.getByLabel("目標・合格条件").fill("遊べる");
    // 選ぶ面を開き、札を探して押すと選ばれ、上に出る。「完了」で作成の画面に戻る
    await win.getByRole("button", { name: "使う素材を選ぶ" }).click();
    await win.getByRole("searchbox", { name: /素材を探す/ }).fill("stylized");
    await win.getByRole("button", { name: /Stylized Ruins/, pressed: false }).click();
    await expect(win.getByRole("button", { name: "「Stylized Ruins」を外す" })).toBeVisible();
    if (process.env.AIDC_SHOTS) await win.screenshot({ path: join(process.env.AIDC_SHOTS, "asset-picker.png") });
    await win.getByRole("button", { name: "完了", exact: true }).click();
    // 書いた内容も、選んだ素材も残っている
    await expect(win.getByLabel("プロジェクト名")).toHaveValue("遺跡の3つ目の場面");
    await expect(win.getByRole("button", { name: "「Stylized Ruins」を外す" })).toBeVisible();
    await win.getByRole("button", { name: "作成", exact: true }).click();
    const sec = win.getByRole("region", { name: "使う素材" });
    await expect(sec).toContainText("Stylized Ruins");
    await expect(sec).not.toContainText("足音");

    // 詳細から変える
    await sec.getByRole("button", { name: "使う素材を変更" }).click();
    await sec.getByRole("button", { name: /足音/, pressed: false }).click();
    await expect(sec.getByRole("button", { name: "「足音」を外す" })).toBeVisible();
    await sec.getByRole("button", { name: "保存", exact: true }).click();
    await expect(sec.getByRole("listitem")).toHaveText([/Stylized Ruins/, /足音/]);

    // 素材棚で、使っているプロジェクトが分かり、使っている間は外せない
    await sec.getByRole("button", { name: "素材棚を開く" }).click();
    await expect(win.getByRole("button", { name: "「足音」を編集" })).toBeVisible();
    if (process.env.AIDC_SHOTS) await win.screenshot({ path: join(process.env.AIDC_SHOTS, "asset-shelf.png") });
    await win.getByRole("button", { name: "「足音」を編集" }).click();
    await expect(win.getByText("「遺跡の3つ目の場面」が使っているため、棚から外せません。")).toBeVisible();
    await expect(win.getByRole("button", { name: "棚から外す" })).toBeDisabled();
  } finally {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});

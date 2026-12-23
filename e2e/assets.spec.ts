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
    await win.getByRole("tab", { name: "素材" }).click();
    await expect(win.getByText("素材はまだありません。")).toBeVisible();

    // Unity でダウンロード済みの素材を棚に入れる（入手先は発行元から）
    await win.getByRole("button", { name: "「Stylized Ruins」を棚に入れる" }).click();
    const form = win.getByRole("form", { name: "素材を棚に入れる" });
    await expect(form.getByLabel("入手先")).toHaveValue("Unity アセットストア（Ruins Co）");
    await form.getByLabel("ライセンス").fill("アセットストアの標準の規約");
    await form.getByRole("button", { name: "棚に入れる" }).click();
    await expect(win.getByRole("row", { name: /Stylized Ruins/ })).toContainText("アセットストアの標準の規約");
    await expect(win.getByText("Unity でダウンロード済み（まだ棚にない）")).toHaveCount(0);

    // フォルダの素材を棚に入れる
    await win.getByRole("button", { name: "フォルダを登録" }).click();
    await expect(win.getByLabel("名前（社員が指定に使う）")).toHaveValue("足音");
    await win.getByLabel("ライセンス").fill("CC0");
    await win.getByRole("form", { name: "素材を棚に入れる" }).getByRole("button", { name: "棚に入れる" }).click();
    await expect(win.getByRole("row", { name: /足音/ })).toContainText("フォルダ");

    // プロジェクトの作成で選ぶ
    await win.getByRole("button", { name: "閉じる" }).click();
    await toolbar.getByRole("button", { name: "プロジェクトを作成" }).click();
    await win.getByLabel("プロジェクト名").fill("遺跡の3つ目の場面");
    await win.getByRole("textbox", { name: "内容" }).fill("場面を足す");
    await win.getByLabel("目標・合格条件").fill("遊べる");
    await win.getByRole("checkbox", { name: /Stylized Ruins/ }).check();
    await win.getByRole("button", { name: "作成する" }).click();
    const sec = win.getByRole("region", { name: "使う素材" });
    await expect(sec).toContainText("Stylized Ruins");
    await expect(sec).not.toContainText("足音");

    // 詳細から変える
    await sec.getByRole("button", { name: "使う素材を変える" }).click();
    await sec.getByRole("checkbox", { name: /足音/ }).check();
    await sec.getByRole("button", { name: "保存する" }).click();
    await expect(sec.getByRole("listitem")).toHaveText([/Stylized Ruins/, /足音/]);

    // 素材棚で、使っているプロジェクトが分かり、使っている間は外せない
    await sec.getByRole("button", { name: "素材棚を開く" }).click();
    await win.getByRole("row", { name: /足音/ }).click();
    await expect(win.getByText("「遺跡の3つ目の場面」が使っているため、棚から外せません。")).toBeVisible();
    await expect(win.getByRole("button", { name: "棚から外す" })).toBeDisabled();
  } finally {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});

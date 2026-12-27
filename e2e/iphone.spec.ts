import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron as electron, expect, type Page, test } from "@playwright/test";
import { toolbar } from "./ui.ts";

// iPhone に入れる（Q122 (9)）と Godot（Q122 (10)）：設定 › 外部ツールで準備の様子と Godot の状態を見て、
// プロジェクトの詳細から、部長が添えた Xcode のプロジェクトを組み立てて入れる。
// 組み立て・署名・取り付けの道具と Godot は偽物（AIDC_IPHONE=fake・AIDC_GODOT=fake）で、何も動かさない

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

type Bridge = { aidc: { request(m: string, p: string, b?: unknown): Promise<{ status: number; body: never }> } };
const api = <T>(win: Page, method: string, path: string, body?: unknown) =>
  win.evaluate(
    async ([m, p, b]) => (await (window as unknown as Bridge).aidc.request(m as string, p as string, b)).body,
    [method, path, body] as const,
  ) as Promise<T>;

/** Godot が書き出した形の Xcode のプロジェクト（組み立ては偽の道具が行う） */
function fakeProject(folder: string) {
  mkdirSync(join(folder, "ios", "Game.xcodeproj"), { recursive: true });
  writeFileSync(join(folder, "ios", "Game.xcodeproj", "project.pbxproj"), "// !$*UTF8*$!\n{}\n");
  writeFileSync(join(folder, "ios", "Game.pck"), "pck");
}

test("iPhone に入れる：準備の様子と Godot を見て、プロジェクトから組み立てて入れると業務履歴に残る", async () => {
  test.setTimeout(120_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-iphone-"));
  const folder = mkdtempSync(join(tmpdir(), "aidc-e2e-iphone-app-"));
  fakeProject(folder);
  const app = await electron.launch({
    args: [appDir],
    env: {
      ...process.env,
      AIDC_DATA_DIR: dataDir,
      AIDC_AGENT: "replay",
      AIDC_SEED: "sample",
      AIDC_VAULT: "memory",
      AIDC_IPHONE: "fake",
      AIDC_GODOT: "fake",
      AIDC_UNITY: "fake",
    },
  });
  const shot = async (page: Page, name: string) => {
    if (process.env.AIDC_SHOTS) await page.screenshot({ path: join(process.env.AIDC_SHOTS, name) });
  };
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("heading", { name: "AIDC" })).toBeVisible();

    // 設定 › 外部ツール：準備の様子。チームの ID や端末の識別子は出さない
    await win.getByRole("button", { name: "設定", exact: true }).click();
    await win.getByRole("button", { name: "外部ツール" }).click();
    const setup = win.getByRole("region", { name: "Xcode と iPhone" });
    await expect(setup).toContainText("使えます");
    // 準備ができているときは、接続の手順をたたんでおき、開くと CEO が行うことを番号つきで示す
    const steps = setup.getByText("Xcode の「設定」（Settings）の「Accounts」");
    await expect(steps).toBeHidden();
    await setup.getByText("接続の手順").click();
    await expect(steps).toBeVisible();
    await expect(setup).toContainText("初めて入れるときに、AIDC が Xcode で開発用のプロファイルを用意します");
    await expect(setup).toContainText("有料のチーム（Apple Developer Program）");
    await expect(setup).toContainText("iPhone 17・iOS 26.3.1・つながっています");
    await expect(setup).toContainText("つないだ iPhone を含みません。入れるときに用意します");
    await expect(setup).not.toContainText("FAKE");
    await setup.scrollIntoViewIfNeeded();
    await shot(win, "iphone-1-settings.png");
    // Godot：使える状態と、社員に付けるスキル（読むだけ。書き換える欄はない）
    const godot = win.getByRole("region", { name: "Godot" });
    await expect(godot).toContainText("使えます");
    await expect(godot).toContainText("条件に合う社員に、Godot の場所と版を伝え、下のスキルを必ず付けます。");
    await expect(godot).toContainText("/Applications/Godot.app（4.8.stable.official.fake）");
    await godot.getByText("社員に付けるスキル「godot」").click();
    await expect(godot.locator("pre")).toContainText("name: godot");
    await expect(godot.locator("pre")).toContainText("Xcode の組み立て（`xcodebuild`）をしない");
    await expect(godot.getByRole("textbox")).toHaveCount(0);
    await godot.scrollIntoViewIfNeeded();
    await shot(win, "iphone-1b-godot.png");
    await godot.getByRole("button", { name: "確かめ直す" }).click();
    await expect(godot).toContainText("使えます");

    // Unity：使える状態と、スキル、CEO への注意
    const unity = win.getByRole("region", { name: "Unity" });
    await expect(unity).toContainText("使えます");
    await expect(unity).toContainText("6000.7.1f1");
    await expect(unity).toContainText("サンドボックスの外で動きます");
    await unity.getByText("社員に付けるスキル「unity」").click();
    await expect(unity.locator("pre")).toContainText("name: unity");
    await expect(unity.getByRole("textbox")).toHaveCount(0);
    await unity.getByText("社員に付けるスキル「unity」").click();
    await unity.scrollIntoViewIfNeeded();
    await shot(win, "iphone-1c-unity.png");
    await unity.getByRole("button", { name: "確かめ直す" }).click();
    await expect(unity).toContainText("使えます");
    await win.keyboard.press("Escape");

    const org = await api<{ departments: { id: string; name: string }[] }>(win, "GET", "/api/org");
    const p = await api<{ id: string; version: number }>(win, "POST", "/api/projects", {
      title: "3D ゲーム",
      body: "ゲームを作る",
      goal: "遊べる",
      folder,
    });
    await api(win, "POST", `/api/projects/${p.id}/request`, {
      departmentId: org.departments.find((d) => d.name === "企画部")?.id,
      version: p.version,
    });
    const db = new DatabaseSync(join(dataDir, "aidc.sqlite"));
    db.prepare("UPDATE project_runs SET phase = 'completion_review', launches = ? WHERE project_id = ?").run(
      JSON.stringify([
        {
          title: "3D ゲーム",
          folder: "ios/Game.xcodeproj",
          command: "",
          output: ".",
          device: "iphone",
          from: "manager",
          kind: "ios",
        },
      ]),
      p.id,
    );

    await toolbar(win).getByRole("button", { name: "プロジェクト一覧", exact: true }).click();
    await win.getByRole("dialog", { name: "プロジェクト" }).getByRole("button", { name: "3D ゲーム" }).click();
    // 種類 ios のアプリは、動かしてみるには出さない
    await expect(win.getByRole("region", { name: "動かしてみる" })).toHaveCount(0);
    const sec = win.getByRole("region", { name: "iPhone に入れる", exact: true });
    await expect(sec).toContainText("ios/Game.xcodeproj");
    await sec.scrollIntoViewIfNeeded();
    await shot(win, "iphone-2-detail.png");
    const button = sec.getByRole("button", { name: "iPhone に入れる" });
    await button.click();
    await expect(sec).toContainText("「3D ゲーム」をiPhone 17に入れて起動しました", { timeout: 20_000 });
    await expect(sec.getByRole("button", { name: "もう一度入れる" })).toBeEnabled();
    await shot(win, "iphone-3-done.png");
    const h = db.prepare("SELECT summary FROM history WHERE kind = 'project_iphone_installed'").all() as {
      summary: string;
    }[];
    expect(h.map((x) => x.summary)).toEqual([
      expect.stringContaining("「3D ゲーム」を iPhone（iPhone 17）に入れて起動した"),
    ]);

    // 実機での確かめ（Q128）：CEO が端末を選ぶと、部署がその端末を使えるようになる。端末の識別子は出さない
    const perm = win.getByRole("region", { name: "権限プロンプト" });
    await expect(perm).toContainText("実機での確かめ");
    await perm.getByRole("button", { name: "端末を選ぶ" }).click();
    const pick = perm.getByRole("checkbox", { name: /iPhone 17/ });
    // 保存してから印が付く（状態は実行サービスが持つ）
    await pick.click();
    await expect(pick).toBeChecked();
    await expect(perm).toContainText("自動ロック を「なし」");
    await expect(perm).not.toContainText("FAKE");
    await perm.scrollIntoViewIfNeeded();
    await shot(win, "iphone-4-devices.png");
    expect(db.prepare("SELECT summary FROM history WHERE kind = 'project_devices'").all()).toEqual([
      { summary: "「3D ゲーム」で、部署が実機で確かめるときに使ってよい端末を1台にした" },
    ]);
    db.close();
  } finally {
    await app.close();
  }
});

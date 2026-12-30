import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ElectronApplication, _electron as electron, expect, type Page, test } from "@playwright/test";
import { toolbar } from "./ui.ts";

// 作成の下書き（M8、Q106）：プロジェクトの作成・部署の作成・新規雇用で、入力の途中を下書きに保存し、
// 入力を変えたまま閉じるときに尋ね、続きから作成すると下書きが消える

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

const drafts = (win: Page, kind: string) =>
  win.evaluate(async (k) => {
    const w = window as unknown as {
      aidc: { request(m: string, p: string): Promise<{ body: { title: string }[] }> };
    };
    return (await w.aidc.request("GET", `/api/form-drafts?kind=${k}`)).body.map((d) => d.title);
  }, kind);

async function launch(name: string): Promise<{ app: ElectronApplication; win: Page; done(): Promise<void> }> {
  const dataDir = mkdtempSync(join(tmpdir(), `aidc-e2e-${name}-`));
  const app = await electron.launch({
    args: [appDir],
    env: { ...process.env, AIDC_DATA_DIR: dataDir, AIDC_AGENT: "replay", AIDC_SEED: "sample" },
  });
  const win = await app.firstWindow();
  await expect(win.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible();
  return {
    app,
    win,
    done: async () => {
      await app.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

const ask = (win: Page) => win.getByRole("alertdialog", { name: "入力した内容を下書きに保存しますか？" });
const close = (win: Page) => win.getByRole("button", { name: "閉じる", exact: true }).click();

test("プロジェクトの作成：閉じるときに尋ね、下書きから続けて作成すると下書きが消える", async () => {
  test.setTimeout(60_000);
  const { win, done } = await launch("draft-project");
  try {
    const openForm = () => toolbar(win).getByRole("button", { name: "プロジェクトを作成" }).click();
    const form = win.getByRole("dialog", { name: "プロジェクトを作成" });

    // 何も入力していなければ尋ねずに閉じる
    await openForm();
    await expect(form.getByRole("button", { name: "下書きに保存" })).toBeDisabled();
    await close(win);
    await expect(form).toHaveCount(0);

    // 入力に戻ると入力は残る。保存せずに閉じると何も残らない
    await openForm();
    await win.getByLabel("プロジェクト名").fill("捨てる入力");
    await close(win);
    await ask(win).getByRole("button", { name: "入力に戻る" }).click();
    await expect(win.getByLabel("プロジェクト名")).toHaveValue("捨てる入力");
    await close(win);
    await ask(win).getByRole("button", { name: "保存せずに閉じる" }).click();
    await expect(form).toHaveCount(0);
    expect(await drafts(win, "project")).toEqual([]);

    // 必須の欄が空でも、下書きに保存して閉じられる
    await openForm();
    await win.getByLabel("プロジェクト名").fill("議事録の手引き");
    await close(win);
    await ask(win).getByRole("button", { name: "下書きに保存して閉じる" }).click();
    await expect(form).toHaveCount(0);
    expect(await drafts(win, "project")).toEqual(["議事録の手引き"]);

    // 一覧から開いて続きを書き、作成すると下書きは消える
    await openForm();
    const list = win.getByRole("region", { name: /^下書き\s*1件$/ });
    await list.getByRole("button", { name: "議事録の手引き", exact: true }).click();
    await expect(win.getByLabel("プロジェクト名")).toHaveValue("議事録の手引き");
    await win.getByRole("textbox", { name: "内容" }).fill("新人向けに議事録の書き方を1ページにまとめる。");
    await win.getByLabel("目標・合格条件").fill("A4で1ページに収まる。");
    await win.getByRole("button", { name: "作成", exact: true }).click();
    await expect(win.getByRole("dialog", { name: "議事録の手引き" })).toBeVisible();
    await expect(ask(win)).toHaveCount(0);
    expect(await drafts(win, "project")).toEqual([]);
    await close(win);

    // 「下書きに保存」で残した下書きは、一覧から1件ずつ削除できる
    await openForm();
    await win.getByLabel("プロジェクト名").fill("あとで考える");
    await form.getByRole("button", { name: "下書きに保存" }).click();
    await expect(form.getByText(/下書きに保存しました/)).toBeVisible();
    await form.getByRole("button", { name: "下書き「あとで考える」を削除" }).click();
    await form.getByRole("button", { name: "削除する" }).click();
    await expect(win.getByRole("region", { name: /^下書き/ })).toHaveCount(0);
    expect(await drafts(win, "project")).toEqual([]);
  } finally {
    await done();
  }
});

test("部署の作成と新規雇用：下書きに保存して続きから作成できる", async () => {
  test.setTimeout(90_000);
  const { win, done } = await launch("draft-dept");
  try {
    // 部署の作成：人事 › 部署の中で別の項目を選ぶときにも尋ねる
    await toolbar(win).getByRole("button", { name: "人事", exact: true }).click();
    await win.getByRole("tab", { name: "部署", exact: true }).click();
    const sheet = win.getByRole("dialog", { name: "人事" });
    await sheet.getByRole("button", { name: "部署を作成" }).click();
    await win.locator("#d-name").fill("海外SNS部");
    await sheet.getByRole("button", { name: "組織図" }).click();
    await ask(win).getByRole("button", { name: "下書きに保存して閉じる" }).click();
    await expect(sheet.getByRole("region", { name: "組織図" })).toBeVisible();
    expect(await drafts(win, "department")).toEqual(["海外SNS部"]);
    await sheet.getByRole("button", { name: "部署を作成" }).click();
    await sheet
      .getByRole("region", { name: /^下書き\s*1件$/ })
      .getByRole("button", { name: "海外SNS部", exact: true })
      .click();
    await expect(win.locator("#d-name")).toHaveValue("海外SNS部");
    await win.locator("#d-domain").fill("英語圏向けSNSの企画と運用");
    await sheet.getByRole("button", { name: "作成", exact: true }).click();
    await expect(
      sheet.getByRole("navigation", { name: "部署" }).getByRole("button", { name: /海外SNS部/ }),
    ).toBeVisible();
    expect(await drafts(win, "department")).toEqual([]);
    await close(win);
    await expect(ask(win)).toHaveCount(0);

    // 新規雇用：生成した見た目と名前を下書きに残す。保存した後は尋ねずに閉じる
    await toolbar(win).getByRole("button", { name: "人事", exact: true }).click();
    await win.getByRole("button", { name: "新規雇用" }).click();
    const hire = win.getByRole("dialog", { name: "新規雇用" });
    await hire.getByRole("button", { name: "おまかせで作る" }).click();
    await win.locator("#h-name").fill("北村 セナ");
    await hire.getByRole("button", { name: "下書きに保存" }).click();
    await expect(hire.getByText(/下書きに保存しました/)).toBeVisible();
    await close(win);
    await expect(ask(win)).toHaveCount(0);
    expect(await drafts(win, "hire")).toEqual(["北村 セナ"]);

    await toolbar(win).getByRole("button", { name: "人事", exact: true }).click();
    await win.getByRole("button", { name: "新規雇用" }).click();
    await hire
      .getByRole("region", { name: /^下書き\s*1件$/ })
      .getByRole("button", { name: "北村 セナ", exact: true })
      .click();
    await expect(win.locator("#h-name")).toHaveValue("北村 セナ");
    await expect(hire.getByRole("img", { name: /^見た目：/ })).toBeVisible();
    await win.locator("#h-id").fill("sena");
    await hire.getByRole("button", { name: "雇用", exact: true }).click();
    await expect(win.getByRole("dialog", { name: /北村 セナ/ })).toBeVisible();
    expect(await drafts(win, "hire")).toEqual([]);
  } finally {
    await done();
  }
});

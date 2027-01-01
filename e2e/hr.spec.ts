import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Locator,
  type Page,
  test,
} from "@playwright/test";

// 組織と人事（M4）：雇用と配属、解雇とIDの再利用、部署の解体と読み取り専用の部屋、相談役の操作の案

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

type Emp = {
  id: string;
  name: string;
  handle: string;
  departmentId: string | null;
  dismissed: boolean;
  capabilities: string[];
  version: number;
};
type Org = {
  departments: {
    id: string;
    name: string;
    domain: string;
    memberIds: string[];
    dissolved: boolean;
  }[];
  employees: Emp[];
};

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

async function launch(
  name: string,
): Promise<{ app: ElectronApplication; win: Page; dataDir: string; done(): Promise<void> }> {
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
    dataDir,
    done: async () => {
      await app.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

const dock = (win: Page) => win.getByRole("navigation", { name: "ツールバー" });

/** 人事 › 新規雇用で、見た目を作って雇用する（未配属） */
async function hireFromForm(win: Page, name: string, handle: string) {
  await dock(win).getByRole("button", { name: "人事", exact: true }).click();
  await win.getByRole("button", { name: "新規雇用" }).click();
  const hire = win.getByRole("dialog", { name: "新規雇用" }).getByRole("button", { name: "雇用", exact: true });
  // 書き足りないまま押すと、足りない欄へ移して理由を示す（Q132）
  await hire.click();
  await expect(win.locator("#h-name")).toBeFocused();
  await expect(win.getByText("名前を入力してください")).toBeVisible();
  await win.locator("#h-name").fill(name);
  await win.locator("#h-id").fill(handle);
  await hire.click();
  await expect(win.getByText("見た目を作ってください")).toBeVisible();
  await win.getByRole("button", { name: "おまかせで作る" }).click();
  await hire.click();
}

/** 人事 › 部署で、企画部の詳細を開く */
async function openDept(win: Page) {
  await dock(win).getByRole("button", { name: "人事", exact: true }).click();
  await win.getByRole("tab", { name: "部署", exact: true }).click();
  await win
    .getByRole("navigation", { name: "部署" })
    .getByRole("button", { name: /企画部/ })
    .click();
}

test("新規雇用した社員は人事の窓口で待ち、人事 › 部署からメンバーに追加できる", async () => {
  test.setTimeout(60_000);
  const { win, done } = await launch("hire");
  try {
    await hireFromForm(win, "北村 セナ", "sena");
    // 雇用すると社員の詳細を開く
    await expect(win.getByRole("dialog").getByText("@sena").first()).toBeVisible();
    await win.getByRole("button", { name: "閉じる" }).click();
    // オフィスの人事の窓口で配属を待ち、選ぶと「部署にアサイン」を出す
    await win.getByRole("button", { name: /^北村 セナ（/ }).click();
    const pop = win.getByRole("region", { name: "北村 セナの様子" });
    await expect(pop.getByText("人事の窓口", { exact: false })).toBeVisible();
    await expect(pop.getByRole("button", { name: "部署にアサイン" })).toBeVisible();
    await win.getByRole("button", { name: "全体に戻る" }).click();

    await openDept(win);
    await win.getByRole("button", { name: "メンバーを追加" }).click();
    const add = win.getByRole("dialog", { name: "企画部に追加する社員" });
    await add.getByRole("checkbox", { name: /北村 セナ/ }).check();
    await add.getByRole("button", { name: "追加", exact: true }).click();
    await expect
      .poll(
        async () => (await api<Org>(win, "GET", "/api/org")).employees.find((e) => e.handle === "sena")?.departmentId,
      )
      .toBe((await api<Org>(win, "GET", "/api/org")).departments[0]?.id);
    // 部署のメンバー一覧と、Message のメンションの候補に出る
    await win.getByRole("button", { name: "閉じる" }).click();
    await dock(win).getByRole("button", { name: "Message", exact: true }).click();
    await win.getByRole("button", { name: "企画部", exact: true }).click();
    await win.getByLabel("メッセージ").fill("@se");
    await expect(win.getByRole("listbox", { name: "メンションの候補" }).getByText("北村 セナ")).toBeVisible();
  } finally {
    await done();
  }
});

test("部長とメンバーの権限を、部署の一覧からまとめて変える。配属の画面では、その人の権限を確認して変える", async () => {
  test.setTimeout(90_000);
  const { win, done } = await launch("capabilities");
  const shot = async (name: string) => {
    if (process.env.AIDC_SHOTS) await win.screenshot({ path: join(process.env.AIDC_SHOTS, `${name}.png`) });
  };
  const capsOf = async (handle: string) =>
    (await api<Org>(win, "GET", "/api/org")).employees.find((e) => e.handle === handle)?.capabilities;
  try {
    // iOS での確認は、会社全体で選んでから持たせる。選んだだけではだれも使えないことを示す
    await dock(win).getByRole("button", { name: "設定", exact: true }).click();
    await win.getByRole("tab", { name: "ツール", exact: true }).click();
    await win.getByRole("checkbox", { name: "iOS での確認" }).check();
    // iOS での確認と、スキル・道具の導入（初めは誰にも付いていない。Q139）
    await expect(win.getByText("付与した社員がいません")).toHaveCount(2);
    await expect(win.getByText(/名に付与/).first()).toBeVisible();
    await shot("caps-settings");
    await win.getByRole("button", { name: "保存", exact: true }).click();
    await win.getByRole("button", { name: "社員の権限を開く" }).click();

    const region = win.getByRole("region", { name: "企画部の権限" });
    const box = (name: string) => region.getByRole("checkbox", { name });
    const save = win.getByRole("dialog", { name: "人事" }).getByRole("button", { name: "保存", exact: true });
    await expect(save).toBeDisabled();
    // 部長も、メンバーと同じ項目から選べる。足りない権限を示し、一緒に選べる
    await box("高橋 美咲：Bash").uncheck();
    await box("高橋 美咲：iOS での確認").check();
    await expect(region.getByText(/iOS での確認を使うには、Bash も要ります/)).toBeVisible();
    await shot("caps-missing");
    await region.getByRole("button", { name: "足りない権限も選ぶ" }).click();
    await expect(box("高橋 美咲：Bash")).toBeChecked();
    // 全員にまとめて付ける
    await box("全員：iOS での確認").check();
    await shot("caps-table");
    await save.click();
    await expect(save).toBeDisabled();
    expect([...((await capsOf("misaki")) ?? [])].sort()).toEqual(["browser", "command", "ios", "web"]);
    expect(await capsOf("ren")).toContain("ios");

    // 保存しないまま離れようとすると、変更が失われることを確かめる
    await box("小林 蓮：Bash").uncheck();
    await win.getByRole("button", { name: "企画部に戻る" }).click();
    const leave = win.getByRole("alertdialog", { name: "保存していない変更があります" });
    await leave.getByRole("button", { name: "保存せずに移る" }).click();
    await expect(region).toHaveCount(0);
    expect(await capsOf("ren")).toContain("command");

    // 雇用では3つを初めから選び、配属の画面でその人の権限を変えられる
    await win.getByRole("button", { name: "閉じる" }).click();
    await hireFromForm(win, "北村 セナ", "sena");
    await expect(win.getByRole("dialog").getByText("@sena").first()).toBeVisible();
    expect(await capsOf("sena")).toEqual(["web", "command", "browser"]);
    await win.getByRole("button", { name: "閉じる" }).click();
    await openDept(win);
    await win.getByRole("button", { name: "メンバーを追加" }).click();
    const add = win.getByRole("dialog", { name: "企画部に追加する社員" });
    await add.getByRole("checkbox", { name: /北村 セナ/ }).check();
    await add.getByRole("button", { name: "権限を変更" }).click();
    await add.getByRole("checkbox", { name: "ブラウザでの確認" }).uncheck();
    await shot("caps-assign");
    await add.getByRole("button", { name: "追加", exact: true }).click();
    await expect(add).toHaveCount(0);
    await win.getByRole("button", { name: "権限を変更", exact: true }).click();
    await expect(box("北村 セナ：WebSearch・WebFetch")).toBeChecked();
    await expect(box("北村 セナ：ブラウザでの確認")).not.toBeChecked();
    expect(await capsOf("sena")).toEqual(["web", "command"]);
  } finally {
    await done();
  }
});

test("解雇した社員のIDを、新しく雇う社員に使える。解雇済みの社員のIDは付け替える", async () => {
  test.setTimeout(60_000);
  const { win, done } = await launch("dismiss");
  try {
    await hireFromForm(win, "北村 セナ", "sena");
    await win.getByRole("button", { name: "その他の操作" }).click();
    await win.getByRole("menuitem", { name: "解雇" }).click();
    await win.getByRole("button", { name: "解雇する" }).click();
    await expect(win.getByRole("button", { name: "同じ設定で雇用" })).toBeVisible();
    await win.getByRole("button", { name: "閉じる" }).click();

    await hireFromForm(win, "南 セナ", "sena");
    await expect(win.getByRole("dialog").getByText("@sena").first()).toBeVisible();
    const org = await api<Org>(win, "GET", "/api/org");
    const old = org.employees.find((e) => e.name === "北村 セナ");
    const now = org.employees.find((e) => e.name === "南 セナ");
    expect(now).toMatchObject({ handle: "sena", dismissed: false });
    expect(old?.dismissed).toBe(true);
    expect(old?.handle).not.toBe("sena");
    // 人事 › 社員の解雇済みに、元のIDと付け替えの理由が出る
    await win.getByRole("button", { name: "閉じる" }).click();
    await dock(win).getByRole("button", { name: "人事", exact: true }).click();
    await win.getByLabel("解雇済みも表示").check();
    await win.getByRole("row", { name: /北村 セナ/ }).click();
    await expect(win.getByText("新しい社員が @sena を使ったため、IDを変えました。")).toBeVisible();
  } finally {
    await done();
  }
});

test("部署を解体すると、部屋は「解体した部署」に移って読み取り専用で残る", async () => {
  test.setTimeout(60_000);
  const { win, done } = await launch("dissolve");
  try {
    await dock(win).getByRole("button", { name: "人事", exact: true }).click();
    await win.getByRole("tab", { name: "部署", exact: true }).click();
    await win.getByRole("button", { name: "部署を作成" }).click();
    await win.locator("#d-name").fill("海外SNS部");
    await win.locator("#d-domain").fill("英語圏向けSNSの企画と運用");
    await win.getByRole("button", { name: "作成", exact: true }).click();
    await expect(win.getByRole("heading", { name: "海外SNS部" })).toBeVisible();
    await win.getByRole("button", { name: "その他の操作" }).click();
    await win.getByRole("menuitem", { name: "部署を解体" }).click();
    await expect(win.getByRole("button", { name: "解体する" })).toBeDisabled();
    await win.locator("#dd-confirm").fill("海外SNS部");
    await win.getByRole("button", { name: "解体する" }).click();
    await expect
      .poll(
        async () => (await api<Org>(win, "GET", "/api/org")).departments.find((d) => d.name === "海外SNS部")?.dissolved,
      )
      .toBe(true);
    await win.getByRole("button", { name: "閉じる" }).click();

    await dock(win).getByRole("button", { name: "Message", exact: true }).click();
    const nav = win.getByRole("navigation", { name: "部屋" });
    await expect(nav.getByText("解体した部署")).toBeVisible();
    await nav.getByRole("button", { name: "海外SNS部" }).click();
    await expect(win.getByText("解体済み")).toBeVisible();
    await expect(win.getByText(/部署「海外SNS部」は解体されました/)).toBeVisible();
    await expect(win.getByLabel("メッセージ")).toHaveCount(0);
  } finally {
    await done();
  }
});

test("相談役に相談し、操作の案を確認して実行する。スレッドを削除しても実行した操作は残る", async () => {
  test.setTimeout(120_000);
  const { win, done, dataDir } = await launch("advisor");
  try {
    await dock(win).getByRole("button", { name: "Message", exact: true }).click();
    await win
      .getByRole("navigation", { name: "部屋" })
      .getByRole("button", { name: /^相談役/ })
      .click();
    const box = win.getByLabel("メッセージ");
    // 相談役の部屋では、相談役だけが候補に出る
    await box.fill("@");
    const pop = win.getByRole("listbox", { name: "メンションの候補" });
    await expect(pop.getByRole("option")).toHaveCount(1);
    await box.fill("海外向けにSNSを運用する部署を作りたい。どんなメンバーを用意すべき？");
    await win.getByRole("button", { name: "送信" }).click();
    await expect(win.getByText(/部長1人とメンバー3人/).first()).toBeVisible({ timeout: 20_000 });
    await box.fill("その構成で作って。");
    await win.getByRole("button", { name: "送信" }).click();
    const card = win.getByRole("article", { name: /操作の案/ });
    await expect(card.getByRole("button", { name: "確認して実行" })).toBeVisible({ timeout: 20_000 });
    // まだ部署はない。CEOの対応待ちに数える
    expect((await api<Org>(win, "GET", "/api/org")).departments.map((d) => d.name)).toEqual(["企画部"]);
    await card.getByRole("button", { name: "確認して実行" }).click();
    await expect(card.getByText(/に実行しました/)).toBeVisible();
    const org = await api<Org>(win, "GET", "/api/org");
    expect(org.departments.find((d) => d.name === "海外SNS部")?.memberIds).toHaveLength(3);

    // すでにある部署と役割の編集を頼む。変わる項目だけを変更前と変更後で示し、権限の変更は目立たせる
    await box.fill(
      "企画部の担当領域に「社外向けの提案書」も加えて、部長の高橋 美咲の権限は WebSearch・WebFetch だけにしてください。それと、役割「レビュー」の共通スキルに、数字と固有名詞は必ず出典と照らして確かめる、という一文を足してください。",
    );
    await win.getByRole("button", { name: "送信" }).click();
    const edit = win.getByRole("article", { name: /操作の案/ }).last();
    await expect(edit.getByRole("button", { name: "確認して実行" })).toBeVisible({ timeout: 20_000 });
    await expect(edit.getByText("部署「企画部」を編集")).toBeVisible();
    await expect(edit.getByText(/権限（社員の権限）が変わります/)).toBeVisible();
    await expect(edit.getByText("役割「レビュー」を編集")).toBeVisible();
    await expect(edit.locator(".diff .dl.add").first()).toContainText("出典");
    if (process.env.AIDC_SHOTS) {
      // 案の全体が入るように Message を大きくして撮り、元に戻す
      await win.getByRole("button", { name: "Message を大きくする" }).click();
      await edit.evaluate((el) => el.scrollIntoView({ block: "start" }));
      await win.screenshot({ path: join(process.env.AIDC_SHOTS, "advisor-edit.png") });
      await win.getByRole("button", { name: "Message を元の大きさに戻す" }).click();
    }
    await edit.getByRole("button", { name: "確認して実行" }).click();
    await expect(edit.getByText(/に実行しました/)).toBeVisible();
    const after = await api<Org>(win, "GET", "/api/org");
    const kikaku = after.departments.find((d) => d.name === "企画部");
    expect(after.employees.find((e) => e.handle === "misaki")?.capabilities).toEqual(["web"]);
    expect(kikaku?.domain).toContain("社外向けの提案書");

    // コマンドの許可と MCP の付与を頼む（M28）。いまのルールを読み、変えるものだけを変更前と変更後で示す
    const db = new DatabaseSync(join(dataDir, "aidc.sqlite"));
    db.prepare("INSERT INTO claude_tools (kind, name, present, last_seen) VALUES ('mcp', 'Playwright', 1, '')").run();
    db.close();
    const prj = await api<{ id: string }>(win, "POST", "/api/projects", {
      title: "タスク管理アプリ",
      body: "作る",
      goal: "動く",
    });
    const rulesPath = `/api/permission-rules/project?id=${prj.id}`;
    type Rules = { rules: { pattern: string; action: string; outside: boolean }[]; version: string };
    const cf = { pattern: "npx cf deploy --prebuilt *", action: "ask", outside: true };
    await api(win, "PUT", rulesPath, {
      rules: [cf],
      version: (await api<Rules>(win, "GET", rulesPath)).version,
    });
    const shoot = async (card: Locator, name: string) => {
      if (!process.env.AIDC_SHOTS) return;
      await win.getByRole("button", { name: "Message を大きくする" }).click();
      await card.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await win.screenshot({ path: join(process.env.AIDC_SHOTS, name) });
      await win.getByRole("button", { name: "Message を元の大きさに戻す" }).click();
    };
    await box.fill("中村 葵に GitHub へ送るのを許して。公開（npx cf deploy）は、今までどおり毎回確認したい。");
    await win.getByRole("button", { name: "送信" }).click();
    const rule = win.getByRole("article", { name: "操作の案：タスク管理アプリで git push を許可" });
    await expect(rule.getByText("プロジェクト「タスク管理アプリ」の許可ルールを変更")).toBeVisible({ timeout: 20_000 });
    await expect(rule.getByText("権限が広がります。次に社員が動くときから効きます。")).toBeVisible();
    await expect(rule.locator("dd")).toContainText("許可・サンドボックスの外で動かす");
    await expect(rule.getByText("変えないもの：npx cf deploy --prebuilt *（確認）")).toBeVisible();
    await shoot(rule, "advisor-rule.png");
    await rule.getByRole("button", { name: "確認して実行" }).click();
    await expect(rule.getByText(/に実行しました/)).toBeVisible();
    expect((await api<Rules>(win, "GET", rulesPath)).rules).toEqual([
      cf,
      { pattern: "git push *", action: "allow", outside: true },
    ]);
    await box.fill("葵が、どのプロジェクトでも MCP の Playwright を使えるようにして。");
    await win.getByRole("button", { name: "送信" }).click();
    const tool = win.getByRole("article", { name: /操作の案：中村 葵に MCP/ });
    await expect(tool.getByText("会社全体で MCP「Playwright」を許可")).toBeVisible({ timeout: 20_000 });
    await expect(tool.getByText(/^権限（MCP）が広がります/)).toBeVisible();
    await shoot(tool, "advisor-mcp.png");
    await tool.getByRole("button", { name: "確認して実行" }).click();
    await expect(tool.getByText(/に実行しました/)).toBeVisible();
    const aoi = (await api<Org>(win, "GET", "/api/org")).employees.find((e) => e.handle === "aoi");
    expect(aoi?.capabilities).toContain("mcp:Playwright");

    // スレッドは、部屋の一覧の「相談役」の下に並ぶ（Q134）。書きかけは、スレッドと部屋ごとに残る
    const nav = win.getByRole("navigation", { name: "部屋" });
    const threads = nav.getByRole("group", { name: "相談役のスレッド" });
    const first = threads.getByRole("button", { name: /^海外向け/ });
    await expect(first).toHaveAttribute("aria-current", "page");
    await box.fill("海外の続き");
    await nav.getByRole("button", { name: "新しい相談", exact: true }).first().click();
    const second = threads.getByRole("button", { name: "新しい相談" });
    await expect(second).toHaveAttribute("aria-current", "page");
    await expect(win.getByRole("heading", { name: "新しい相談" })).toBeVisible();
    await expect(box).toHaveValue("");
    await box.fill("別の相談");
    // 部署の部屋からも、1回でスレッドを開ける
    await nav.getByRole("button", { name: "企画部", exact: true }).click();
    await expect(box).toHaveValue("");
    await expect(first).not.toHaveAttribute("aria-current", "page");
    await first.click();
    await expect(win.getByRole("heading", { name: /^海外向け/ })).toBeVisible();
    await expect(box).toHaveValue("海外の続き");
    await second.click();
    await expect(box).toHaveValue("別の相談");
    await win.getByRole("button", { name: "スレッド「新しい相談」を削除" }).click();
    await win.getByRole("button", { name: "削除する" }).click();
    await expect(threads.getByRole("button")).toHaveCount(1);
    await expect(first).toHaveAttribute("aria-current", "page");

    // 6件目からは「さらに表示」で開く。開いているスレッドは隠さない
    for (let i = 1; i <= 6; i++) {
      const t = await api<{ id: string }>(win, "POST", "/api/advisor/threads");
      await api(win, "POST", `/api/advisor/threads/${t.id}/messages`, { body: `相談その${i}` });
    }
    await expect(threads.getByRole("button", { name: "さらに表示" })).toBeVisible();
    await expect(first).toBeVisible();
    await expect(threads.getByRole("button", { name: "相談その1" })).toHaveCount(0);
    await threads.getByRole("button", { name: "さらに表示" }).click();
    await expect(threads.getByRole("button", { name: "相談その1" })).toBeVisible();
    await threads.getByRole("button", { name: "たたむ" }).click();
    for (const t of await api<{ id: string; title: string }[]>(win, "GET", "/api/advisor/threads"))
      if (t.title.startsWith("相談その")) await api(win, "DELETE", `/api/advisor/threads/${t.id}`);
    await expect(threads.getByRole("button")).toHaveCount(1);

    // スレッドを削除する（実行した操作は残る）。最後のスレッドなら空のスレッドができる
    await win.getByRole("button", { name: /スレッド「海外向け.*」を削除/ }).click();
    await expect(win.getByText(/やり取り（\d+件）を削除します/)).toBeVisible();
    await win.getByRole("button", { name: "削除する" }).click();
    await expect(threads.getByRole("button", { name: "新しい相談" })).toBeVisible();
    expect((await api<Org>(win, "GET", "/api/org")).departments.map((d) => d.name)).toContain("海外SNS部");
  } finally {
    await done();
  }
});

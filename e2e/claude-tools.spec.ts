import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron as electron, expect, type Page, test } from "@playwright/test";
import { openInbox, toolbar } from "./ui.ts";

// スキル・プラグイン・MCP（Q125）と MCP の操作の許可ルール（Q135）：スキルとプラグインは初めから全員が使え、設定・役割・社員で外す。
// MCP は設定で選び、操作ごとに許可・確認・禁止を決める。CEOの Claude Code の置き場は試験用に作る（AIDC_CLAUDE_HOME）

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

const launch = async (dataDir: string, home: string) =>
  electron.launch({
    args: [appDir],
    env: {
      ...process.env,
      AIDC_DATA_DIR: dataDir,
      AIDC_AGENT: "replay",
      AIDC_SEED: "sample",
      AIDC_VAULT: "memory",
      AIDC_TAILSCALE: "fake",
      AIDC_CLAUDE_HOME: home,
    },
  });
const shot = async (page: Page, name: string) => {
  if (process.env.AIDC_SHOTS) await page.screenshot({ path: join(process.env.AIDC_SHOTS, name), fullPage: true });
};

test("スキルとプラグインは初めから全員が使え、設定・役割・社員で外す", async () => {
  test.setTimeout(60_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-tools-"));
  const home = mkdtempSync(join(tmpdir(), "aidc-e2e-cchome-"));
  for (const [name, desc] of [
    ["slides", "資料の作り方"],
    ["review", "レビューの手順"],
    ["notes", "メモの取り方"],
  ] as const) {
    mkdirSync(join(home, ".claude", "skills", name), { recursive: true });
    writeFileSync(join(home, ".claude", "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: ${desc}\n---\n`);
  }
  const plugin = join(home, ".claude", "plugins", "cache", "mkt", "figma", "1.0.0");
  mkdirSync(plugin, { recursive: true });
  writeFileSync(
    join(home, ".claude", "plugins", "installed_plugins.json"),
    JSON.stringify({ version: 2, plugins: { "figma@mkt": [{ scope: "user", installPath: plugin }] } }),
  );
  const app = await launch(dataDir, home);
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible();

    // 設定 › ツール：初めから使え、会社全体で使わせないものを外す
    await toolbar(win).getByRole("button", { name: "設定" }).click();
    await win.getByRole("tab", { name: "ツール", exact: true }).click();
    await expect(win.getByText("3件中3件を許可")).toBeVisible();
    await expect(win.getByText("1件中1件を許可")).toBeVisible();
    await win.getByRole("button", { name: "スキルを開く" }).click();
    const sec = win.getByRole("region", { name: "スキル・プラグイン・MCP" });
    await expect(sec.getByText("資料の作り方")).toBeVisible();
    await expect(sec.getByRole("checkbox", { name: /^すべて許可/ })).toHaveCount(0);
    await sec.getByRole("checkbox", { name: /^notes/ }).uncheck();
    await shot(win, "tools-1-company.png");
    await win.getByRole("button", { name: "保存", exact: true }).click();
    await expect(win.getByText("保存しました。次の実行から反映します")).toBeVisible();
    await win.getByRole("button", { name: "ツールに戻る" }).click();
    await expect(win.getByText("3件中2件を許可")).toBeVisible();
    // 自分で入れたものも、使う人を選べる。削除は Claude Code で行う
    await win.getByRole("button", { name: "スキルを開く" }).click();
    await sec.getByRole("button", { name: "reviewを開く" }).click();
    await expect(win.getByText("削除は、Claude Code で行います。")).toBeVisible();
    await win.getByRole("radio", { name: /選んだ社員・役割/ }).check();
    await win.getByRole("checkbox", { name: "中村 葵" }).check();
    await shot(win, "tools-1b-users.png");
    await win.getByRole("button", { name: "保存", exact: true }).click();
    await win.getByRole("button", { name: "スキルに戻る" }).click();
    await expect(sec.getByRole("listitem").filter({ hasText: "review" })).toContainText("中村 葵");
    await sec.getByRole("button", { name: "reviewを開く" }).click();
    await win.getByRole("radio", { name: /^全員/ }).check();
    await win.getByRole("button", { name: "保存", exact: true }).click();
    await win.getByRole("button", { name: "スキルに戻る" }).click();
    await expect(sec.getByRole("listitem").filter({ hasText: "review" })).toContainText("全員");
    expect(await api(win, "GET", "/api/claude-tools")).toMatchObject({ allowed: [], off: ["skill:notes"] });
    await win.getByRole("button", { name: "閉じる" }).click();

    // 人事 › 役割：この役割に使わせないものを外す（会社全体で外したものは出さない）
    const org = await api<{ employees: { id: string; handle: string; roleId: string; roleName: string }[] }>(
      win,
      "GET",
      "/api/org",
    );
    const ren = org.employees.find((e) => e.handle === "ren");
    if (!ren) throw new Error("ren");
    await toolbar(win).getByRole("button", { name: "人事", exact: true }).click();
    await win.getByRole("tab", { name: "役割", exact: true }).click();
    await win
      .getByRole("navigation", { name: "役割" })
      .getByRole("button", { name: new RegExp(`^${ren.roleName}`) })
      .click();
    await win.getByRole("button", { name: "編集" }).click();
    await expect(win.getByRole("checkbox", { name: "slides" })).toBeChecked();
    await expect(win.getByRole("checkbox", { name: "notes" })).toHaveCount(0);
    await win.getByRole("checkbox", { name: "figma@mkt" }).uncheck();
    await shot(win, "tools-2-role.png");
    await win.getByRole("button", { name: "保存", exact: true }).click();
    await expect(win.getByText("プラグイン「figma@mkt」")).toBeVisible();

    // 社員の詳細：この社員だけ外す
    const detail = async () =>
      api<{ toolsOff: string[]; effective: { capability: string; from: string[] }[] }>(
        win,
        "GET",
        `/api/employees/${ren.id}`,
      );
    const caps = async () =>
      (await detail()).effective.map((c) => c.capability).filter((c) => /^(skill|plugin)/.test(c));
    expect(await caps()).toEqual(["skill:*"]);
    await win.getByRole("button", { name: "閉じる" }).click();
    await toolbar(win).getByRole("button", { name: "人事", exact: true }).click();
    await win.getByRole("row", { name: new RegExp(`@${ren.handle}`) }).click();
    await win.getByRole("tab", { name: "権限", exact: true }).click();
    await expect(win.getByRole("checkbox", { name: /^プラグイン「figma@mkt」/ })).toBeDisabled();
    const box = win.getByRole("checkbox", { name: "スキル「slides」" });
    await expect(box).toBeChecked();
    await box.uncheck();
    await shot(win, "tools-3-person.png");
    await win.getByRole("button", { name: "保存", exact: true }).click();
    await expect.poll(async () => (await detail()).toolsOff).toEqual(["skill:slides"]);
    expect(await caps()).toEqual(["skill:review"]);
  } finally {
    await app.close();
  }
});

test("MCP を許可し、操作ごとの許可ルールを決め、お知らせを閉じる", async () => {
  test.setTimeout(60_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-mcp-"));
  const app = await launch(dataDir, mkdtempSync(join(tmpdir(), "aidc-e2e-cchome-")));
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible();
    const db = new DatabaseSync(join(dataDir, "aidc.sqlite"));
    db.function("aidc_mask", (v: unknown) => v as string);
    db.exec(`
      INSERT INTO claude_tools (kind, name, source, present) VALUES
        ('mcp', 'claude.ai Slack', 'connector', 1), ('mcp', 'notes', '', 1);
      INSERT INTO mcp_tools (server, tool) VALUES
        ('claude.ai Slack', 'search'), ('claude.ai Slack', 'post_message'), ('claude.ai Slack', 'delete_message');
      INSERT INTO notices (id, kind, body) VALUES
        ('n1', 'mcp-new', 'まだ許可していない MCP（notes）が見つかりました。社員には使わせていません。使わせるときは、設定 › ツールで許可します。');
    `);
    db.close();
    await win.reload();

    // 受信箱のお知らせから設定を開く
    await openInbox(win);
    const notice = win.getByRole("region", { name: "お知らせ" });
    await expect(notice).toContainText("notes");
    await shot(win, "tools-4-notice.png");
    await notice.getByRole("button", { name: "ツールの設定を開く" }).click();
    const sec = win.getByRole("region", { name: "スキル・プラグイン・MCP" });
    await expect(sec.getByText("新規の MCP が2件あります")).toBeVisible();
    await sec.getByRole("button", { name: "claude.ai Slackを開く" }).click();
    await expect(win.getByRole("button", { name: "claude.ai Slackの許可ルールを開く" })).toBeDisabled();
    await win.getByRole("button", { name: "MCPに戻る" }).click();
    await sec.getByRole("checkbox", { name: /^すべて許可/ }).click();
    await expect(sec.getByRole("region", { name: "MCP をすべて許可する前の確認" })).toContainText("許可ルールに従って");
    await sec.getByRole("button", { name: "キャンセル", exact: true }).click();
    await sec.getByRole("checkbox", { name: /^claude.ai Slack/ }).check();
    await win.getByRole("button", { name: "保存", exact: true }).click();
    await expect(win.getByText("保存しました。次の実行から反映します")).toBeVisible();
    await sec.getByRole("button", { name: "claude.ai Slackを開く" }).click();
    await expect(win.getByText("権限モードに従う")).toBeVisible();

    // 操作ごとに決める
    await win.getByRole("button", { name: "claude.ai Slackの許可ルールを開く" }).click();
    const sheet = win.getByRole("dialog", { name: "許可ルール" });
    await expect(sheet.getByRole("tab", { name: "MCP", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(sheet.getByRole("heading", { name: "claude.ai Slack" })).toBeVisible();
    await sheet.getByRole("radio", { name: "search：許可" }).check();
    await sheet.getByRole("radio", { name: "delete_message：禁止" }).check();
    await shot(win, "tools-5-rules.png");
    await sheet.getByRole("button", { name: "保存", exact: true }).click();
    await expect(sheet.getByText("保存しました。次に社員が動くときから反映します")).toBeVisible();
    // 全体を「確認」にすると、操作ごとの「許可」は外れて選べない
    await sheet.getByRole("radiogroup", { name: "claude.ai Slack全体" }).getByRole("radio", { name: "確認" }).check();
    await expect(sheet.getByRole("radio", { name: "search：許可" })).toBeDisabled();
    await expect(sheet.getByRole("radio", { name: "search：権限モードに従う" })).toBeChecked();
    await sheet.getByRole("button", { name: "元に戻す" }).click();
    await expect(sheet.getByRole("radio", { name: "search：許可" })).toBeChecked();
    await sheet.getByRole("button", { name: "戻る", exact: true }).click();
    // 開いていた一覧に戻り、まとめが出る
    await sec.getByRole("button", { name: "claude.ai Slackを開く" }).click();
    await expect(win.getByText("許可 1件、禁止 1件")).toBeVisible();
    await shot(win, "tools-6-mcp.png");

    // 社員のルールでは、会社全体の強いルールが優先されることを示す
    const org = await api<{ employees: { id: string; handle: string }[] }>(win, "GET", "/api/org");
    const ren = org.employees.find((e) => e.handle === "ren");
    await win.getByRole("button", { name: "閉じる", exact: true }).click();
    await toolbar(win).getByRole("button", { name: "人事", exact: true }).click();
    await win.getByRole("row", { name: /@ren/ }).click();
    await win.getByRole("tab", { name: "権限", exact: true }).click();
    await win
      .getByRole("button", { name: /の許可ルールを開く/ })
      .first()
      .click();
    await sheet.getByRole("tab", { name: "MCP", exact: true }).click();
    await expect(sheet.getByText("会社全体の「禁止」が優先されます")).toBeVisible();
    await sheet.getByRole("radio", { name: "post_message：確認" }).check();
    await shot(win, "tools-7-person-rules.png");
    await sheet.getByRole("button", { name: "保存", exact: true }).click();
    await expect(sheet.getByText("保存しました。次に社員が動くときから反映します")).toBeVisible();
    expect(await api(win, "GET", `/api/permission-rules/employee?id=${ren?.id}`)).toMatchObject({
      mcp: [{ server: "claude.ai Slack", tool: "post_message", action: "ask" }],
    });
    await win.getByRole("button", { name: "閉じる", exact: true }).click();

    // スマホ：お知らせが出て、MCP のルールは強める変更だけができる
    const pairing = await api<{ url: string }>(win, "POST", "/api/devices/pairings");
    const phoneOpened = app.waitForEvent("window");
    await app.evaluate(({ BrowserWindow }, url) => {
      const w = new BrowserWindow({ width: 393, height: 852, webPreferences: { partition: "phone" } });
      w.webContents.setUserAgent(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1",
      );
      void w.loadURL(url);
    }, pairing.url);
    const phone = await phoneOpened;
    await phone.waitForLoadState();
    await phone.getByRole("button", { name: "登録を申し込む" }).click();
    await expect(phone.getByText("PCの許可を待っています")).toBeVisible();
    const devices = await api<{ id: string; status: string; version: number }[]>(win, "GET", "/api/devices");
    const d = devices.find((x) => x.status === "pending");
    await api(win, "POST", `/api/devices/${d?.id}/approve`, { version: d?.version });
    const tabs = phone.getByRole("navigation", { name: "画面の切り替え" });
    await expect(tabs).toBeVisible({ timeout: 30_000 });
    const fits = async () =>
      expect(await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    await expect(phone.getByRole("region", { name: "お知らせ" })).toContainText("notes");
    await expect(phone.getByRole("button", { name: "ツールの設定を開く" })).toHaveCount(0);
    await fits();
    await shot(phone, "tools-8-phone-notice.png");
    await tabs.getByRole("button", { name: "設定" }).click();
    await phone.getByRole("button", { name: /緊急時の制限/ }).click();
    await phone.getByRole("button", { name: "会社全体の許可ルールを開く" }).click();
    const small = phone.getByRole("dialog", { name: "許可ルール" });
    await small.getByRole("tab", { name: "MCP", exact: true }).click();
    await expect(small.getByRole("radio", { name: "post_message：許可" })).toBeDisabled();
    await expect(small.getByRole("radio", { name: "delete_message：権限モードに従う" })).toBeDisabled();
    await small.getByRole("radio", { name: "search：確認" }).check();
    await fits();
    await shot(phone, "tools-9-phone-rules.png");
    await small.getByRole("button", { name: "保存", exact: true }).click();
    await expect(small).toContainText("保存しました");

    // お知らせは閉じたら出さない
    await openInbox(win);
    await notice.getByRole("button", { name: "お知らせを閉じる" }).click();
    await expect(notice).toHaveCount(0);
    expect(await api(win, "GET", "/api/notices")).toEqual([]);
  } finally {
    await app.close();
  }
});

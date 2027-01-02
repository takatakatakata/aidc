import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron as electron, expect, type Page, test } from "@playwright/test";
import { openInbox, toolbar } from "./ui.ts";

// スキルを作る・プラグインを導入する・確かめる（M28 段階E、要件 Q139）：導入の確認、使う人の決定、設定 › ツールの一覧、役割の見本。
// 社員の応答は、実際の AI の記録（packages/agent/fixtures/m28-install、spikes/m28/t4-install.mjs）を再生し、
// 入れる・外すところは試験用の代わり（AIDC_TOOLS=fake）を使う

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

type Bridge = { aidc: { request(m: string, p: string, b?: unknown): Promise<{ status: number; body: never }> } };
const api = <T>(win: Page, method: string, path: string, body?: unknown) =>
  win.evaluate(
    async ([m, p, b]) => (await (window as unknown as Bridge).aidc.request(m as string, p as string, b)).body,
    [method, path, body] as const,
  ) as Promise<T>;
type Request = { id: string; kind: string; status: string; version: number; title: string };
type Installed = { name: string; status: string };

test("社員が作ったスキルとプラグイン：PC で導入を許可し、確認のあとに使う人を決め、設定で変更・削除する", async () => {
  test.setTimeout(150_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-install-"));
  // 記録では、2つとも入ってから確認を頼んでいる。1つ目の許可で部長が動き始めないよう、2つ目が入るまで待たせる
  const holdDir = join(dataDir, "hold");
  const hold = join(holdDir, "m28-install_misaki-06.hold");
  mkdirSync(holdDir);
  writeFileSync(hold, "");
  const app = await electron.launch({
    args: [appDir],
    env: {
      ...process.env,
      AIDC_DATA_DIR: dataDir,
      AIDC_AGENT: "replay",
      AIDC_SEED: "sample",
      AIDC_REPLAY_SCENARIO: "m28-install",
      AIDC_REPLAY_HOLD_DIR: holdDir,
      AIDC_TOOLS: "fake",
      AIDC_CLAUDE_HOME: join(dataDir, "cchome"),
      AIDC_TAILSCALE: "fake",
    },
  });
  const win = await app.firstWindow();
  const shot = async (name: string, page: Page = win) => {
    if (process.env.AIDC_SHOTS) await page.screenshot({ path: join(process.env.AIDC_SHOTS, name) });
  };
  try {
    await expect(win.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible();
    const db = new DatabaseSync(join(dataDir, "aidc.sqlite"));
    db.function("aidc_mask", (v) => v);
    db.prepare("UPDATE employees SET capabilities = '[\"command\"]' WHERE position = 'member'").run();
    db.prepare("UPDATE employees SET capabilities = '[\"command\",\"install\"]' WHERE handle = 'ren'").run();
    db.close();
    const org = await api<{ departments: { id: string }[] }>(win, "GET", "/api/org");
    const p = await api<{ id: string; version: number }>(win, "POST", "/api/projects", {
      title: "足りないスキルと道具をそろえる",
      body: "スキルを1つ作り、プラグインを1つ導入して、お知らせのページを作る",
      goal: "2つとも社員が使える",
      completionApproval: false,
    });
    await api(win, "POST", `/api/projects/${p.id}/request`, {
      departmentId: org.departments[0]?.id,
      version: p.version,
    });
    const open = async (kind: string) =>
      (await api<Request[]>(win, "GET", "/api/inbox")).filter((r) => r.status === "open" && r.kind === kind);
    await expect.poll(async () => (await open("plan_review")).length, { timeout: 20_000 }).toBe(1);
    const plan = (await open("plan_review"))[0];
    const detail = await api<{ run: { plan: Plan | null; proposedPlan: Plan | null } }>(
      win,
      "GET",
      `/api/projects/${p.id}`,
    );
    const shortages = (detail.run.proposedPlan ?? detail.run.plan)?.shortages ?? [];
    await api(win, "POST", `/api/requests/${plan?.id}/decide`, {
      version: plan?.version,
      decision: "approve",
      approvalStepIds: [],
      needs: Object.fromEntries(shortages.map((s) => [s.key, s.options[0]])),
    });
    await expect.poll(async () => (await open("tool_install")).length, { timeout: 40_000 }).toBe(2);

    // 導入の確認：AIDC が調べた中身と、社員が調べたことを分けて示す
    await openInbox(win);
    const panel = win.getByRole("region", { name: "Message" });
    const card = (name: RegExp) => panel.getByRole("article", { name });
    const plugin = card(/プラグイン「design-tokens」を導入する/);
    await expect(plugin.getByText("スキル 3、MCP 1、フック 0（全6ファイル、うちプログラム 1）")).toBeVisible();
    await expect(plugin.getByText("サンドボックスの外で動くものは、この Mac")).toBeVisible();
    await plugin.scrollIntoViewIfNeeded();
    await shot("install-1-plugin.png");
    const skillAsk = card(/スキル「release-notes」を導入する/);
    await expect(
      skillAsk.getByText("~/.claude/skills/release-notes（あなたが自分で入れたスキルと同じ場所）"),
    ).toBeVisible();
    await expect(skillAsk.getByText("使えます（AIDC の道具の名前は含まれていません）")).toBeVisible();
    await skillAsk.scrollIntoViewIfNeeded();
    await shot("install-2-skill.png");

    // スマホ：内容は見られるが、許可は PC だけ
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
    const cdp = await phone.context().newCDPSession(phone);
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 0,
      height: 0,
      deviceScaleFactor: 0,
      mobile: false,
      screenWidth: 393,
      screenHeight: 852,
    });
    await phone.reload();
    await phone.getByRole("button", { name: "登録を申し込む" }).click();
    await expect(phone.getByText("PCの許可を待っています")).toBeVisible();
    const devices = await api<{ id: string; version: number }[]>(win, "GET", "/api/devices");
    await api(win, "POST", `/api/devices/${devices[0]?.id}/approve`, { version: devices[0]?.version });
    await expect(phone.getByText("導入の許可は、PC で行います。").first()).toBeVisible({ timeout: 30_000 });
    await expect(phone.getByRole("button", { name: "導入を許可" }).first()).toBeDisabled();
    expect(await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    await shot("install-3-phone.png", phone);
    await phone.close();

    for (const name of [/スキル「release-notes」を導入する/, /プラグイン「design-tokens」を導入する/])
      await card(name).getByRole("button", { name: "導入を許可" }).click();
    await expect
      .poll(async () =>
        (await api<Installed[]>(win, "GET", "/api/tool-installs")).map((t) => `${t.name}:${t.status}`).sort(),
      )
      .toEqual(["design-tokens:checking", "release-notes:checking"]);
    // スキルは、CEO のスキルと同じ場所に置かれる
    expect(existsSync(join(dataDir, "cchome", ".claude", "skills", "release-notes", "SKILL.md"))).toBe(true);
    // 設定 › ツール：スキルはスキルの一覧に、プラグインはプラグインの一覧に出て、確認が終わるまで「確認中」
    const list = win.getByRole("region", { name: "スキル・プラグイン・MCP" });
    const openTools = async () => {
      await toolbar(win).getByRole("button", { name: "設定" }).click();
      await win.getByRole("tab", { name: "ツール", exact: true }).click();
    };
    await openTools();
    await expect(win.getByText("確認中 1件")).toHaveCount(2);
    await shot("install-4-tools.png");
    await win.getByRole("button", { name: "スキルを開く" }).click();
    const row = (name: string) => list.getByRole("listitem").filter({ hasText: name });
    await expect(row("release-notes")).toContainText("確認中");
    await expect(row("release-notes")).toContainText("中村 葵 だけ");
    await expect(row("release-notes").getByRole("checkbox")).toBeDisabled();
    await list.getByRole("button", { name: /^プラグイン/ }).click();
    await expect(row("design-tokens")).toContainText("確認中");
    await shot("install-4-list.png");
    rmSync(hold);

    // 使う人の決定
    await expect.poll(async () => (await open("tool_use")).length, { timeout: 40_000 }).toBe(2);
    await win.getByRole("button", { name: "閉じる" }).first().click();
    await openInbox(win);
    const skillUse = card(/スキル「release-notes」/).filter({ hasText: "確認した社員" });
    await expect(skillUse.getByText("中村 葵（導入した社員とは別）")).toBeVisible();
    await skillUse.getByRole("radio", { name: /選んだ社員・役割/ }).check();
    await expect(skillUse.getByRole("button", { name: "決定" })).toBeDisabled();
    await skillUse.getByRole("checkbox", { name: "山本 大和" }).check();
    await skillUse.scrollIntoViewIfNeeded();
    await shot("install-5-use.png");
    await skillUse.getByRole("button", { name: "決定" }).click();
    const pluginUse = card(/プラグイン「design-tokens」/).filter({ hasText: "確認した社員" });
    await pluginUse.getByRole("radio", { name: /このプロジェクトの社員/ }).check();
    await pluginUse.getByRole("button", { name: "決定" }).click();
    await expect.poll(async () => (await open("tool_use")).length).toBe(0);

    // 設定で、使う人を変え、削除する（記録は残る）
    await openTools();
    await win.getByRole("button", { name: "スキルを開く" }).click();
    await expect(row("release-notes")).toContainText("山本 大和");
    await expect(row("release-notes").getByRole("checkbox")).toBeChecked();
    await list.getByRole("button", { name: "release-notesを開く" }).click();
    await expect(
      win.getByRole("tabpanel", { name: "ツール" }).getByText("終えられた。AIDC の道具は使わず"),
    ).toBeVisible();
    await win.getByRole("radio", { name: /^全員/ }).check();
    await shot("install-6-detail.png");
    await win.getByRole("button", { name: "保存", exact: true }).click();
    await win.getByRole("button", { name: "スキルに戻る" }).click();
    await expect(row("release-notes")).toContainText("全員");
    await list.getByRole("button", { name: /^プラグイン/ }).click();
    await list.getByRole("button", { name: "design-tokens@claude-plugins-officialを開く" }).click();
    await win.getByRole("button", { name: "削除", exact: true }).click();
    await win.getByRole("button", { name: "削除する" }).click();
    // 削除すると、一覧に戻る
    await expect(list).toBeVisible();
    await expect(row("design-tokens")).toHaveCount(0);
    await list.getByRole("button", { name: "削除済みの記録を見る（1件）" }).click();
    const gone = win.getByRole("region", { name: "削除済みのプラグイン" });
    await gone.getByRole("button", { name: "design-tokensを開く" }).click();
    await expect(win.getByText("削除済み", { exact: false }).first()).toBeVisible();
    await shot("install-7-removed.png");
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
type Plan = { shortages: { key: string; options: string[] }[] };

test("役割の見本：選ぶと役割名と共通スキルに文が入り、そのまま作れる", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-role-sample-"));
  const app = await electron.launch({
    args: [appDir],
    env: {
      ...process.env,
      AIDC_DATA_DIR: dataDir,
      AIDC_AGENT: "replay",
      AIDC_SEED: "sample",
      AIDC_CLAUDE_HOME: join(dataDir, "cchome"),
      AIDC_TAILSCALE: "fake",
    },
  });
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible();
    await toolbar(win).getByRole("button", { name: "人事", exact: true }).click();
    await win.getByRole("tab", { name: "役割", exact: true }).click();
    await win.getByRole("button", { name: "役割を作成" }).first().click();
    await win.getByLabel("見本").selectOption("導入の確認");
    await expect(win.getByLabel("役割名")).toHaveValue("導入の確認");
    if (process.env.AIDC_SHOTS) await win.screenshot({ path: join(process.env.AIDC_SHOTS, "install-8-role.png") });
    await win.getByRole("button", { name: "保存", exact: true }).click();
    await expect
      .poll(async () => (await api<{ name: string }[]>(win, "GET", "/api/roles")).map((r) => r.name))
      .toContain("導入の確認");
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

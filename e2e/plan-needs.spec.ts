import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron as electron, expect, type Page, test } from "@playwright/test";
import { openInbox } from "./ui.ts";

// 計画のときの権限の確認（M28 段階D、要件 Q138）：足りない権限と CEOの準備を計画書の確認に示し、承認と一緒に答える。
// 部長の応答は、実際の AI の記録（packages/agent/fixtures/m28-plan、spikes/m28/t3-plan.mjs plan）を再生する

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

type Bridge = { aidc: { request(m: string, p: string, b?: unknown): Promise<{ status: number; body: never }> } };
const api = <T>(win: Page, method: string, path: string, body?: unknown) =>
  win.evaluate(
    async ([m, p, b]) => (await (window as unknown as Bridge).aidc.request(m as string, p as string, b)).body,
    [method, path, body] as const,
  ) as Promise<T>;

test("計画書の確認：足りない権限を選んで承認すると、権限とルールが足される。許可しないものがあると承認できない", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-plan-needs-"));
  const app = await electron.launch({
    args: [appDir],
    env: {
      ...process.env,
      AIDC_DATA_DIR: dataDir,
      AIDC_AGENT: "replay",
      AIDC_SEED: "sample",
      AIDC_REPLAY_SCENARIO: "m28-plan",
      AIDC_CLAUDE_HOME: join(dataDir, "cchome"),
      AIDC_TAILSCALE: "fake",
    },
  });
  const shot = async (name: string, page?: Page) => {
    if (process.env.AIDC_SHOTS) await (page ?? win).screenshot({ path: join(process.env.AIDC_SHOTS, name) });
  };
  const win = await app.firstWindow();
  try {
    await expect(win.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible();
    const db = new DatabaseSync(join(dataDir, "aidc.sqlite"));
    db.prepare("INSERT INTO claude_tools (kind, name, present, last_seen) VALUES ('mcp', 'Playwright', 1, '')").run();
    db.function("aidc_mask", (v) => v);
    db.prepare("UPDATE employees SET capabilities = '[\"command\"]' WHERE position = 'member'").run();
    db.close();
    const org = await api<{ departments: { id: string }[] }>(win, "GET", "/api/org");
    const p = await api<{ id: string; version: number }>(win, "POST", "/api/projects", {
      title: "ログイン画面を作る",
      body: "ログイン画面を作って送る",
      goal: "ログインできる",
    });
    await api(win, "POST", `/api/projects/${p.id}/request`, {
      departmentId: org.departments[0]?.id,
      version: p.version,
    });
    await expect
      .poll(async () => (await api<{ kind: string }[]>(win, "GET", "/api/inbox")).map((r) => r.kind).sort())
      .toEqual(["application", "plan_review"]);

    await openInbox(win);
    const panel = win.getByRole("region", { name: "Message" });
    await panel.getByRole("button", { name: "計画書を確認" }).first().click();
    const review = win.getByRole("dialog", { name: "計画書の確認" });
    const web = review.getByRole("group", { name: / に「WebSearch・WebFetch」の許し方/ });
    const mcp = review.getByRole("group", { name: / に MCP「Playwright」の許し方/ });
    const push = review.getByRole("group", { name: "コマンド git push *の許し方" });
    await expect(web.getByRole("radio", { name: "このプロジェクトの間だけ" })).toBeChecked();
    await expect(push.getByRole("radio", { name: "毎回確認" })).toBeChecked();
    await expect(review.getByText("会社全体でもまだ許可していないため")).toBeVisible();
    await expect(review.getByRole("heading", { name: "あなたの準備が要るもの" })).toBeVisible();
    await expect(review.getByText("GitHub へのログインと送信先の指定")).toBeVisible();
    await web.scrollIntoViewIfNeeded();
    await shot("plan-needs-1.png");
    await review.getByText("あなたの準備が要るもの").scrollIntoViewIfNeeded();
    await shot("plan-needs-2.png");

    // ステップの詳細にも、要る権限と足りないものを示す
    await review.getByRole("button", { name: "詳細をすべて開く" }).click();
    await expect(review.getByText("MCP「Playwright」（足りない）")).toBeVisible();

    // スマホ：コマンドの「許可」と、会社全体の許可が要る MCP は選べず、承認は PC で行う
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
    await phone.getByRole("button", { name: "計画書を確認" }).click({ timeout: 30_000 });
    await expect(phone.getByRole("radio", { name: "許可（PC で選べます）" }).first()).toBeDisabled();
    await expect(
      phone
        .getByRole("group", { name: / に MCP「Playwright」の許し方/ })
        .getByRole("radio", { name: "この社員に常に（PC で選べます）" }),
    ).toBeDisabled();
    await expect(phone.getByText("会社全体の許可が要る権限があるため、承認は PC で行います。")).toBeVisible();
    await expect(phone.getByRole("button", { name: "承認", exact: true })).toBeDisabled();
    expect(await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    await phone.getByRole("heading", { name: "足りない権限" }).scrollIntoViewIfNeeded();
    await shot("plan-needs-phone.png", phone);

    // 許可しないものがあると、承認できない
    const ok = review.getByRole("button", { name: "承認", exact: true });
    await mcp.getByRole("radio", { name: "許可しない" }).check();
    await expect(ok).toBeDisabled();
    await expect(review.getByText("許可しない権限があるため、承認できません。")).toBeVisible();
    await mcp.getByRole("radio", { name: "この社員に常に" }).check();
    await ok.click();
    await expect(review).toBeHidden();

    const rules = await api<{ rules: unknown[] }>(win, "GET", `/api/permission-rules/project?id=${p.id}`);
    expect(rules.rules).toContainEqual({ pattern: "git push *", action: "ask", outside: true });
    const tools = await api<{ allowed: string[] }>(win, "GET", "/api/claude-tools");
    expect(tools.allowed).toContain("mcp:Playwright");

    // 準備の依頼は、受信箱で「済ませた」を押す
    const prepare = panel.getByRole("article", { name: /CEOの準備/ });
    await expect(prepare.getByText("gh auth login")).toBeVisible();
    await shot("plan-needs-3.png");
    await prepare.getByRole("button", { name: "済ませた" }).click();
    await expect
      .poll(async () =>
        (await api<{ kind: string; status: string }[]>(win, "GET", "/api/inbox")).filter((r) => r.status === "open"),
      )
      .toEqual([]);
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

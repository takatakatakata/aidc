import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, type Page, test } from "@playwright/test";
import { openInbox } from "./ui.ts";

// 決裁依頼と利用申請のカードを、受信箱から操作する（手で作った試験用の応答 fixtures/m3-decision を再生する）

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

type Req = { id: string; kind: string; status: string; title: string; version: number; choice: number | null };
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

test("決裁依頼で選択肢を選び、無料の利用申請は承認範囲を決めて承認し、有料の利用申請は代案を採用する", async () => {
  test.setTimeout(60_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-decision-"));
  const app = await electron.launch({
    args: [appDir],
    env: {
      ...process.env,
      AIDC_DATA_DIR: dataDir,
      AIDC_AGENT: "replay",
      AIDC_SEED: "sample",
      AIDC_REPLAY_SCENARIO: "m3-decision",
    },
  });
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible();
    const org = await api<{ departments: { id: string }[] }>(win, "GET", "/api/org");
    const p = await api<{ id: string; version: number }>(win, "POST", "/api/projects", {
      title: "競合の料金比較",
      body: "競合の料金表を比較する",
      goal: "3社以上を出典つきで比べる",
      completionApproval: false,
    });
    await api(win, "POST", `/api/projects/${p.id}/request`, {
      departmentId: org.departments[0]?.id,
      version: p.version,
    });
    const inbox = () => api<Req[]>(win, "GET", "/api/inbox");
    await expect
      .poll(async () => (await inbox()).filter((r) => r.status === "open").length, { timeout: 20_000 })
      .toBe(4);

    await openInbox(win);
    const card = (title: RegExp) => win.getByRole("article", { name: title }).first();

    // 決裁依頼：選択肢と影響を見て選ぶ
    const decision = card(/比較する競合の数/);
    await expect(decision.getByText("1日かかるが網羅的")).toBeVisible();
    await expect(decision.getByRole("button", { name: "決定する" })).toBeDisabled();
    await decision.getByRole("radio", { name: /5社にする/ }).check();
    await decision.getByRole("button", { name: "決定する" }).click();
    await expect
      .poll(async () => (await inbox()).find((r) => r.kind === "decision"))
      .toMatchObject({
        status: "decided",
        choice: 1,
      });

    // 無料の利用申請：承認範囲を書いて承認する。承認すると利用申請書が資料室に残る
    const free = card(/SimilarWeb/);
    await expect(free.getByText("www.similarweb.com")).toBeVisible();
    await free.getByRole("textbox").fill("ステップ1の調査に限り、10回まで");
    await free.getByRole("button", { name: "この範囲で承認する" }).click();
    await expect.poll(async () => (await inbox()).find((r) => r.title.includes("SimilarWeb"))?.status).toBe("approved");

    // 有料の利用申請：初版では使わず、無料の代案を採用する
    const paid = card(/Crunchbase/);
    await expect(paid.getByText("各社の公式サイトとプレスリリースで調べる")).toBeVisible();
    await paid.getByRole("button", { name: "代案を採用する" }).click();
    await expect.poll(async () => (await inbox()).find((r) => r.title.includes("Crunchbase"))?.status).toBe("decided");

    const detail = await api<{ run: { documents: { title: string; kind: string }[] } }>(
      win,
      "GET",
      `/api/projects/${p.id}`,
    );
    expect(detail.run.documents).toContainEqual(
      expect.objectContaining({ kind: "application", title: "利用申請書：SimilarWeb 無料版" }),
    );
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("この Mac への導入は「入れた」で確かめ、置き場の追加は承認すると設定に並び、外せる", async () => {
  test.setTimeout(60_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-applications-"));
  const app = await electron.launch({
    args: [appDir],
    env: {
      ...process.env,
      AIDC_DATA_DIR: dataDir,
      AIDC_AGENT: "replay",
      AIDC_SEED: "sample",
      AIDC_VAULT: "memory",
      AIDC_REPLAY_SCENARIO: "m15-applications",
    },
  });
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible();
    const settings = await api<{ version: number }>(win, "GET", "/api/settings");
    await api(win, "POST", "/api/settings", {
      values: { "access.capabilities": "web,command,browser,packages" },
      version: settings.version,
    });
    const org = await api<{ departments: { id: string }[] }>(win, "GET", "/api/org");
    const p = await api<{ id: string; version: number }>(win, "POST", "/api/projects", {
      title: "集計の道具",
      body: "集計の道具を作る",
      goal: "動く",
      completionApproval: false,
    });
    await api(win, "POST", `/api/projects/${p.id}/request`, {
      departmentId: org.departments[0]?.id,
      version: p.version,
    });
    const inbox = () => api<Req[]>(win, "GET", "/api/inbox");
    const status = async (title: string) => (await inbox()).find((r) => r.title.includes(title))?.status;
    await expect
      .poll(async () => (await inbox()).filter((r) => r.status === "open").length, { timeout: 20_000 })
      .toBe(4);
    await openInbox(win);
    const card = (title: RegExp) => win.getByRole("article", { name: title }).first();

    // まだ入っていないものは、理由を示して申請を開いたままにする
    const missing = card(/集計用の道具/);
    await expect(missing.getByText("公式サイトの手順で入れる")).toBeVisible();
    await missing.getByRole("button", { name: "入れた" }).click();
    await expect(missing.getByText(/「aidc-missing-tool」が見つかりません/)).toBeVisible({ timeout: 15_000 });
    expect(await status("集計用の道具")).toBe("open");

    // 入っていれば、AIDC が確かめて承認済みになる
    await card(/新しい版の sh/)
      .getByRole("button", { name: "入れた" })
      .click();
    await expect.poll(() => status("新しい版の sh"), { timeout: 15_000 }).toBe("approved");

    // 置き場の追加：だれでもファイルを置ける場所であることを示す。承認すると設定に足される
    const host = card(/storage\.googleapis\.com/);
    await expect(host.getByText(/だれでもファイルを置ける場所です/)).toBeVisible();
    await host.getByRole("button", { name: "置き場に足す" }).click();
    await expect.poll(() => status("storage.googleapis.com")).toBe("approved");

    await win.getByRole("button", { name: "使い方", exact: true }).click();
    const sheet = win.getByRole("dialog", { name: "使い方" });
    const row = sheet
      .getByRole("row")
      .filter({ has: win.getByRole("cell", { name: "道具や置き場が足りないとき", exact: true }) });
    await expect(row).toContainText("足した置き場 1か所");
    await sheet.getByRole("button", { name: "設定 › アクセス権限を開く" }).click();
    const langs = win.getByRole("group", { name: "通す言語" });
    await expect(langs).toContainText("storage.googleapis.com");
    await langs.getByRole("button", { name: "storage.googleapis.com を外す" }).click();
    await expect(langs).not.toContainText("storage.googleapis.com");
    await win.getByRole("button", { name: "保存する" }).click();
    await expect(win.getByText(/保存しました/)).toBeVisible();
    const after = await api<{ values: Record<string, string> }>(win, "GET", "/api/settings");
    expect(after.values["access.packageHosts"]).toBe("");
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

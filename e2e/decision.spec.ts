import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, type Page, test } from "@playwright/test";
import { openInbox } from "./ui.ts";

// 決裁依頼と、この Mac への導入の依頼のカードを、受信箱から操作する（手で作った試験用の応答 fixtures/m3-decision・m15-applications を再生する）。
// 外部サービスの閲覧と置き場の追加の申請は v0.108 で除いたため、記録の中の申請は道具が断る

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

test("決裁依頼で選択肢を選ぶ。外部サービスの閲覧の申請は受信箱に届かない", async () => {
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
      .poll(async () => (await inbox()).some((r) => r.kind === "decision" && r.status === "open"), { timeout: 20_000 })
      .toBe(true);
    expect((await inbox()).filter((r) => r.kind === "application")).toEqual([]);

    await openInbox(win);
    const card = (title: RegExp) => win.getByRole("article", { name: title }).first();

    // 決裁依頼：選択肢と影響を見て選ぶ
    const decision = card(/比較する競合の数/);
    await expect(decision.getByText("1日かかるが網羅的")).toBeVisible();
    await expect(decision.getByRole("button", { name: "決定", exact: true })).toBeDisabled();
    await decision.getByRole("radio", { name: /5社にする/ }).check();
    await decision.getByRole("button", { name: "決定", exact: true }).click();
    await expect
      .poll(async () => (await inbox()).find((r) => r.kind === "decision"))
      .toMatchObject({
        status: "decided",
        choice: 1,
      });
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("この Mac への導入は「入れた」で確認する。置き場の追加の申請は受信箱に届かない", async () => {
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
      .toBe(3);
    expect((await inbox()).some((r) => r.title.includes("storage.googleapis.com"))).toBe(false);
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

    // 使い方：ツールが足りないときの流れを示す
    await win.getByRole("button", { name: "使い方", exact: true }).click();
    const sheet = win.getByRole("dialog", { name: "使い方" });
    await sheet.getByRole("tab", { name: "操作", exact: true }).click();
    await sheet.getByRole("button", { name: /^不足しているツールの追加/ }).click();
    await expect(sheet.getByText(/この Mac への導入/)).toBeVisible();
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

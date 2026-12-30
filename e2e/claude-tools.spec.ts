import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, type Page, test } from "@playwright/test";
import { toolbar } from "./ui.ts";

// スキル・プラグイン・MCP（Q125）：CEOが入れたスキルを設定で「使わせてよい」にし、役割に付け、社員の詳細で外す。
// CEOの Claude Code の置き場は試験用に作る（AIDC_CLAUDE_HOME）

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

test("CEOのスキルを使わせてよいものに選び、役割に付け、社員ごとに外す", async () => {
  test.setTimeout(60_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-tools-"));
  const home = mkdtempSync(join(tmpdir(), "aidc-e2e-cchome-"));
  for (const [name, desc] of [
    ["slides", "資料の作り方"],
    ["review", "レビューの手順"],
  ] as const) {
    mkdirSync(join(home, ".claude", "skills", name), { recursive: true });
    writeFileSync(join(home, ".claude", "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: ${desc}\n---\n`);
  }
  const app = await electron.launch({
    args: [appDir],
    env: {
      ...process.env,
      AIDC_DATA_DIR: dataDir,
      AIDC_AGENT: "replay",
      AIDC_SEED: "sample",
      AIDC_VAULT: "memory",
      AIDC_CLAUDE_HOME: home,
    },
  });
  const shot = async (page: Page, name: string) => {
    if (process.env.AIDC_SHOTS) await page.screenshot({ path: join(process.env.AIDC_SHOTS, name), fullPage: true });
  };
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible();

    // 設定 › ツール：見つけたスキルが「新規」と出て、選ぶまで誰にも使わせない
    await win.getByRole("button", { name: "設定", exact: true }).click();
    await win.getByRole("tab", { name: "ツール", exact: true }).click();
    await expect(win.getByText("2件中0件を許可")).toBeVisible();
    await expect(win.getByText("新規2件")).toBeVisible();
    await win.getByRole("button", { name: "スキルを開く" }).click();
    const sec = win.getByRole("region", { name: "スキル・プラグイン・MCP" });
    await expect(sec.getByText("新規が2件あります")).toBeVisible();
    await expect(sec.getByText("資料の作り方")).toBeVisible();
    await sec.getByRole("checkbox", { name: /^slides/ }).check();
    await shot(win, "tools-1-company.png");
    await win.getByRole("button", { name: "保存", exact: true }).click();
    await expect(sec.getByText(/^新規が/)).toBeHidden();
    // 「すべて許可」は、リスクを示してから選ぶ
    await sec.getByRole("checkbox", { name: /^すべて許可/ }).click();
    await expect(sec.getByRole("region", { name: "スキルをすべて許可する前の確認" })).toBeVisible();
    await sec.getByRole("button", { name: "キャンセル", exact: true }).click();
    await win.getByRole("button", { name: "ツールに戻る" }).click();
    await expect(win.getByText("2件中1件を許可")).toBeVisible();
    const view = await api<{ allowed: string[] }>(win, "GET", "/api/claude-tools");
    expect(view.allowed).toEqual(["skill:slides"]);
    await win.getByRole("button", { name: "閉じる" }).click();

    // 人事 › 役割：メンバーの役割に、使わせてよいスキルを付ける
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
    await win.getByRole("checkbox", { name: "slides" }).check();
    await expect(win.getByRole("checkbox", { name: "review" })).toHaveCount(0);
    await shot(win, "tools-2-role.png");
    await win.getByRole("button", { name: "保存", exact: true }).click();
    await expect(win.getByText("スキル「slides」")).toBeVisible();

    // 社員の詳細：役割から付いたスキルを、この社員だけ外す
    const detail = async () =>
      api<{ toolsOff: string[]; effective: { capability: string; from: string[] }[] }>(
        win,
        "GET",
        `/api/employees/${ren.id}`,
      );
    expect((await detail()).effective).toContainEqual({ capability: "skill:slides", from: ["role"] });
    await win.getByRole("button", { name: "閉じる" }).click();
    await toolbar(win).getByRole("button", { name: "人事", exact: true }).click();
    await win.getByRole("row", { name: new RegExp(`@${ren.handle}`) }).click();
    await win.getByRole("tab", { name: "権限", exact: true }).click();
    const box = win.getByRole("checkbox", { name: "スキル「slides」" });
    await expect(box).toBeChecked();
    await box.uncheck();
    await shot(win, "tools-3-person.png");
    await win.getByRole("button", { name: "保存", exact: true }).click();
    await expect.poll(async () => (await detail()).toolsOff).toEqual(["skill:slides"]);
    expect((await detail()).effective.some((c) => c.capability === "skill:slides")).toBe(false);
  } finally {
    await app.close();
  }
});

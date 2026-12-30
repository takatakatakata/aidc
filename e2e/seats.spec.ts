import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, type Page, test } from "@playwright/test";
import { generateLook } from "../packages/shared/src/index.ts";

// 部署の人数と席の配置（M14、要件定義書 v0.92）：メンバーが10人・13人を超えると、その部署の部屋だけが横に広がり、
// 全員が席に座る。15人の部署にはメンバーを追加できない

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

type Org = {
  departments: { id: string; name: string; managerId: string | null; memberIds: string[] }[];
  employees: { id: string; departmentId: string | null; dismissed: boolean }[];
};

const call = (win: Page, method: string, path: string, body?: unknown) =>
  win.evaluate(
    async ([m, p, b]) => {
      const w = window as unknown as {
        aidc: { request(m: string, p: string, b?: unknown): Promise<{ status: number; body: unknown }> };
      };
      return w.aidc.request(m as string, p as string, b);
    },
    [method, path, body] as const,
  );

test("メンバーの人数に合わせて部屋が横に広がり、全員が席に座る。15人の部署には追加できない", async () => {
  test.setTimeout(90_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-seats-"));
  const app = await electron.launch({
    args: [appDir],
    env: { ...process.env, AIDC_DATA_DIR: dataDir, AIDC_AGENT: "replay", AIDC_SEED: "sample" },
  });
  try {
    const win = await app.firstWindow();
    await win.setViewportSize({ width: 1440, height: 900 });
    await expect(win.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible();
    const org = (await call(win, "GET", "/api/org")).body as Org;
    const dept = org.departments.find((d) => d.name === "企画部");
    if (!dept) throw new Error("企画部がありません");
    let members = dept.memberIds.filter((id) => id !== dept.managerId).length;
    let n = 0;
    const hireUpTo = async (count: number) => {
      for (; members < count; members++, n++) {
        const r = await call(win, "POST", "/api/employees", {
          departmentId: dept.id,
          name: `試験 ${n}`,
          handle: `seat${n}`,
          position: "member",
          roleId: "role_research",
          model: null,
          effort: null,
          skill: "",
          appearance: generateLook({ gender: n % 2 ? "男性" : "女性" }, n + 1),
        });
        expect(r.status, JSON.stringify(r.body)).toBeLessThan(400);
      }
    };
    // 企画部の右隣の空き部屋の札の位置で、企画部の部屋の幅を見る
    const nextRoom = win.locator(".of-plaque.static", { hasText: "空き部屋" }).first();
    const nextX = async () => (await nextRoom.boundingBox())?.x ?? 0;
    /** オフィスで座っている（名前の札が出ている）社員の数 */
    const seated = () => win.locator(".of-name").evaluateAll((els) => els.filter((e) => e.textContent).length);

    await hireUpTo(9);
    await expect.poll(seated).toBe(org.employees.filter((e) => !e.dismissed).length + n);
    const x3 = await nextX();
    await hireUpTo(10);
    await expect.poll(nextX).toBeGreaterThan(x3 + 10);
    const x4 = await nextX();
    await hireUpTo(13);
    await expect.poll(nextX).toBeGreaterThan(x4 + 10);
    await hireUpTo(15);
    await expect.poll(seated).toBe(org.employees.filter((e) => !e.dismissed).length + n);
    await win.screenshot({ path: test.info().outputPath("office-15.png") });
    // タブレットの幅（横向きの iPad 程度）でも、全体を表示すると広がった部屋を含めて端まで見える
    await win.setViewportSize({ width: 1024, height: 768 });
    await win.getByRole("button", { name: "全体を表示" }).click();
    const plaques = win.locator(".of-plaque");
    for (const box of await plaques.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON())))
      expect(box.x >= 0 && box.x + box.width <= 1024 && box.y >= 0).toBe(true);
    await win.screenshot({ path: test.info().outputPath("office-15-tablet.png") });
    await win.setViewportSize({ width: 1440, height: 900 });

    // 16人目は断る。人事 › 部署では理由を示す
    const r = await call(win, "POST", "/api/employees", {
      departmentId: dept.id,
      name: "試験 上限",
      handle: "seatover",
      position: "member",
      roleId: "role_research",
      model: null,
      effort: null,
      skill: "",
      appearance: generateLook({ gender: "女性" }, 99),
    });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(r.body)).toContain("メンバーは15人までです");
    await win
      .getByRole("navigation", { name: "ツールバー" })
      .getByRole("button", { name: "人事", exact: true })
      .click();
    await win.getByRole("tab", { name: "部署", exact: true }).click();
    await win
      .getByRole("navigation", { name: "部署" })
      .getByRole("button", { name: /企画部/ })
      .click();
    const add = win.getByRole("button", { name: "メンバーを追加" });
    await expect(add).toBeDisabled();
    await expect(add).toHaveAttribute("title", "メンバーは15人までです");
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

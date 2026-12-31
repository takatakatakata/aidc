import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, type Page, test } from "@playwright/test";
import { generateLook, type Org } from "../packages/shared/src/index.ts";
import { officeRoom, officeSeat, officeState, toolbar } from "./ui.ts";

// オフィスのレイアウトの変更（要件 Q133）：マウスとキーボードで部署の部屋と社員の席を入れ替え、保存する。
// 指での操作は tablet.spec.ts で確かめる

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

type Bridge = { aidc: { request(m: string, p: string, b?: unknown): Promise<{ status: number; body: unknown }> } };
const call = async <T>(win: Page, method: string, path: string, body?: unknown) => {
  const r = await win.evaluate(([m, p, b]) => (window as unknown as Bridge).aidc.request(m as string, p as string, b), [
    method,
    path,
    body,
  ] as const);
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(400);
  return r.body as T;
};

async function launch() {
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-layout-"));
  const open = async () => {
    const app = await electron.launch({
      args: [appDir],
      env: { ...process.env, AIDC_DATA_DIR: dataDir, AIDC_AGENT: "replay", AIDC_SEED: "sample" },
    });
    const win = await app.firstWindow();
    await win.setViewportSize({ width: 1440, height: 900 });
    await expect(win.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible();
    return { app, win };
  };
  return { ...(await open()), open, clean: () => rmSync(dataDir, { recursive: true, force: true }) };
}

const hire = (win: Page, departmentId: string, name: string, handle: string) =>
  call<{ id: string }>(win, "POST", "/api/employees", {
    departmentId,
    name,
    handle,
    position: "member",
    roleId: "role_research",
    model: null,
    effort: null,
    skill: "",
    appearance: generateLook({}, handle.length + 3),
  });

const bar = (win: Page) => win.getByRole("region", { name: "レイアウトの変更" });
const button = (win: Page) => win.getByRole("button", { name: "レイアウトを変更" });

/** マウスでつかんで置く */
async function drag(win: Page, from: [number, number], to: [number, number], middle?: () => Promise<void>) {
  await win.mouse.move(...from);
  await win.mouse.down();
  await win.mouse.move(from[0] + 10, from[1] + 5);
  await win.mouse.move(...to, { steps: 8 });
  await middle?.();
  await win.mouse.up();
}
/** 部署の札の、つかむ位置 */
const plaque = async (win: Page, name: string): Promise<[number, number]> => {
  const b = await win.locator("button.of-plaque", { hasText: name }).boundingBox();
  if (!b) throw new Error(`${name}の札がありません`);
  return [b.x + 20, b.y + b.height / 2];
};
/** 席の上のどこか（つかんだ社員の体が乗る位置に、つまむ点をずらす） */
const above = async (win: Page, person: string): Promise<[number, number]> => {
  const [x, y, scale] = await officeSeat(win, person);
  const k = Math.max(1.8, scale * 1.25);
  return [x + 6 * k, y - 10 * k];
};

test("部署の部屋と社員の席を、マウスで入れ替えて保存する。再起動しても残り、ほかの画面の並びも変わる", async () => {
  test.setTimeout(120_000);
  const t = await launch();
  let { app, win } = t;
  try {
    const dept = await call<{ id: string }>(win, "POST", "/api/departments", { name: "開発部", domain: "試験" });
    await hire(win, dept.id, "佐藤 結衣", "yui");
    await expect(win.locator("button.of-plaque", { hasText: "開発部" })).toBeVisible();
    const before = await officeState(win);
    expect(before.rooms).toEqual({ 企画部: 0, 開発部: 1 });

    // 左下のボタンは縦に並び、足した区切り線で横に広がらない
    const zoom = await win.getByRole("group", { name: "オフィスの表示" }).boundingBox();
    expect(zoom?.width).toBeLessThan(56);

    // 始めると、ツールバーの代わりに変更中のバーが出る
    await button(win).click();
    await expect(bar(win)).toBeVisible();
    await expect(toolbar(win)).toBeHidden();
    await expect(bar(win).getByText("動かす部署の札か社員を選びます")).toBeVisible();
    await expect(bar(win).getByRole("button", { name: "元に戻す" })).toBeDisabled();

    // 社員をつかむと、ぶら下がった絵と行き先が出る。置くと入れ替わる
    await drag(win, await officeSeat(win, "小林 蓮").then(two), await above(win, "山本 大和"), async () => {
      await expect(win.locator(".of-ghost canvas")).toBeVisible();
      await expect(win.locator(".of-tip")).toHaveText("山本 大和と入れ替え");
    });
    await expect(bar(win).getByText("小林 蓮と山本 大和を入れ替えました")).toBeVisible();
    await expect(win.locator(".of-ghost")).toBeHidden();
    let now = await officeState(win);
    expect(now.seats["小林 蓮"]).toBe(before.seats["山本 大和"]);
    expect(now.seats["山本 大和"]).toBe(before.seats["小林 蓮"]);

    // ほかの部署には移せず、元の席に戻る
    await drag(win, await officeSeat(win, "小林 蓮").then(two), await officeRoom(win, 1), async () => {
      await expect(win.locator(".of-tip")).toHaveText("ほかの部署には移せません");
    });
    await expect(bar(win).getByText("ほかの部署には移せません")).toBeVisible();
    expect(await officeState(win)).toEqual(now);

    // 部長は動かせない。部署の札を押しても Message は開かない
    await win.mouse.click(...two(await officeSeat(win, "高橋 美咲")));
    await expect(bar(win).getByText("部長の席は動かせません")).toBeVisible();

    // 部署を空き部屋へ
    await drag(win, await plaque(win, "企画部"), await officeRoom(win, 2));
    await expect(bar(win).getByText("企画部を空き部屋へ移しました")).toBeVisible();
    // 押して、行き先を押しても動かせる
    await win.mouse.click(...(await plaque(win, "企画部")));
    await expect(bar(win).getByText("企画部の移動先を選びます")).toBeVisible();
    await win.mouse.click(...(await officeRoom(win, 0)));
    expect((await officeState(win)).rooms).toEqual({ 企画部: 0, 開発部: 1 });
    await bar(win).getByRole("button", { name: "元に戻す" }).click();
    now = await officeState(win);
    expect(now.rooms).toEqual({ 企画部: 2, 開発部: 1 });
    await expect(win.getByRole("region", { name: "Message" })).toHaveCount(0);

    await bar(win).getByRole("button", { name: "保存" }).click();
    await expect(win.getByText("レイアウトを保存しました")).toBeVisible();
    await expect(toolbar(win)).toBeVisible();
    await expect(button(win)).toBeFocused();
    expect(await officeState(win)).toEqual(now);
    const org = await call<Org>(win, "GET", "/api/org");
    expect(org.departments.map((d) => [d.name, d.room])).toEqual([
      ["開発部", 1],
      ["企画部", 2],
    ]);
    // 終えると、ふだんの操作に戻る
    await win.locator("button.of-plaque", { hasText: "開発部" }).click();
    const rooms = win.getByRole("region", { name: "Message" }).getByRole("navigation", { name: "部屋" });
    await expect(rooms).toBeVisible();
    const names = (await rooms.getByRole("button").allTextContents()).filter((x) => /開発部|企画部/.test(x));
    expect(names.map((x) => (x.includes("開発部") ? "開発部" : "企画部"))).toEqual(["開発部", "企画部"]);

    // 再起動しても同じ
    await app.close();
    ({ app, win } = await t.open());
    expect(await officeState(win)).toEqual(now);
  } finally {
    await app.close();
    t.clean();
  }
});

test("キーボードだけで入れ替えられる。保存せずに終えるときは確かめ、変更の途中で人が増えても動かした分を保つ", async () => {
  test.setTimeout(120_000);
  const t = await launch();
  const { app, win } = t;
  try {
    const start = await officeState(win);
    await button(win).focus();
    await win.keyboard.press("Enter");
    await expect(bar(win)).toBeFocused();

    // 社員：Enter でつかみ、矢印で選び、Enter で置く
    const ren = win.getByRole("button", { name: /^小林 蓮/ });
    await ren.focus();
    await win.keyboard.press("Enter");
    await expect(bar(win).getByText("小林 蓮の移動先を選びます")).toBeVisible();
    await win.keyboard.press("ArrowDown");
    await expect(bar(win).getByText("小林 蓮：空席へ移す")).toBeVisible();
    // Esc は、つかむのをやめるだけ
    await win.keyboard.press("Escape");
    await expect(bar(win).getByText("動かす部署の札か社員を選びます")).toBeVisible();
    await win.keyboard.press("Enter");
    await win.keyboard.press("ArrowDown");
    await win.keyboard.press("Enter");
    const seat = (start.seats["小林 蓮"] as number) + 1;
    expect((await officeState(win)).seats["小林 蓮"]).toBe(seat);

    // 部署：動かした後も、同じ札にキーボードの位置が残る
    const kikaku = win.getByRole("button", { name: "企画部の部屋" });
    await kikaku.focus();
    await win.keyboard.press("Enter");
    await win.keyboard.press("ArrowRight");
    await win.keyboard.press("Enter");
    await expect(kikaku).toBeFocused();
    expect((await officeState(win)).rooms).toEqual({ 企画部: 1 });

    // 途中で人が増えても、動かした分は残る
    const org = await call<Org>(win, "GET", "/api/org");
    await hire(win, org.departments[0]?.id as string, "佐藤 結衣", "yui");
    await expect(win.getByRole("button", { name: /^佐藤 結衣/ })).toBeVisible();
    const mid = await officeState(win);
    expect(mid.rooms).toEqual({ 企画部: 1 });
    expect(mid.seats["小林 蓮"]).toBe(seat);
    expect(new Set(Object.values(mid.seats)).size).toBe(4);

    // 保存せずに終えようとすると確かめる
    await win.keyboard.press("Escape");
    await expect(bar(win).getByText("保存せずに終えますか")).toBeVisible();
    await expect(bar(win).getByRole("button", { name: "変更を続ける" })).toBeFocused();
    await win.keyboard.press("Enter");
    await expect(bar(win).getByRole("button", { name: "保存" })).toBeVisible();

    // ほかの端末で先に変えられていたら、保存を断る
    const cur = await call<Org>(win, "GET", "/api/org");
    await call(win, "PUT", "/api/office/layout", {
      version: cur.officeVersion,
      rooms: cur.departments.map((d) => ({ departmentId: d.id, room: 2 })),
      seats: cur.employees.filter((e) => e.seat !== null).map((e) => ({ employeeId: e.id, seat: e.seat })),
    });
    await bar(win).getByRole("button", { name: "保存" }).click();
    await expect(bar(win).getByRole("alert")).toContainText("ほかの端末でレイアウトが変更された");
    await bar(win).getByRole("button", { name: "キャンセル" }).click();
    await bar(win).getByRole("button", { name: "保存しない" }).click();
    await expect(bar(win)).toHaveCount(0);
    const after = await officeState(win);
    expect(after.rooms).toEqual({ 企画部: 2 });
    expect(after.seats["小林 蓮"]).toBe(start.seats["小林 蓮"]);

    // 何も変えていなければ、確かめずに終える
    await button(win).click();
    await win.keyboard.press("Escape");
    await expect(bar(win)).toHaveCount(0);
    await expect(toolbar(win)).toBeVisible();
  } finally {
    await app.close();
    t.clean();
  }
});

/** 位置だけを取り出す */
function two([x, y]: [number, number, number]): [number, number] {
  return [x, y];
}

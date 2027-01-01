import type { Page } from "@playwright/test";

/** 下のツールバー */
export const toolbar = (win: Page) => win.getByRole("navigation", { name: "ツールバー" });

/** Message の受信箱を開く（Message をしまっていれば出してから、部屋の一覧の受信箱を選ぶ） */
export async function openInbox(win: Page) {
  const panel = win.getByRole("region", { name: "Message" });
  if (!(await panel.isVisible()))
    await toolbar(win)
      .getByRole("button", { name: /^Message/ })
      .click();
  await panel
    .getByRole("navigation", { name: "部屋" })
    .getByRole("button", { name: /受信箱/ })
    .click();
}

type OfficeView = {
  scale: number;
  panX: number;
  panY: number;
  L: { OX: number; OY: number; deptRooms: { deptId: string | null; x0: number; w: number }[] };
  depts: { id: string; name: string; room: number }[];
  people: { name: string; seat: number | null }[];
  actors: Map<string, { p: { name: string }; screen: { hit: { x: number; y: number; w: number; h: number } } | null }>;
};

/** オフィスに出ている部屋と席の番号（部署名と社員名ごと） */
export const officeState = (win: Page) =>
  win.evaluate(() => {
    const e = (window as unknown as { __aidcOffice: OfficeView }).__aidcOffice;
    return {
      rooms: Object.fromEntries(e.depts.map((d) => [d.name, d.room])),
      seats: Object.fromEntries(e.people.filter((p) => p.seat !== null).map((p) => [p.name, p.seat])),
    } as { rooms: Record<string, number>; seats: Record<string, number> };
  });

/**
 * オフィスの表示が止まるのを待つ。name を渡すと、その社員が描かれた位置も止まるのを待ち、その位置を返す。
 * 表示位置も社員の位置も1コマごとに動くため、続く2コマで同じになったことで見分ける。Mac が混んでいるとコマの間が
 * 空くので、決まった時間だけ待つと、動いている途中や描き直す前の古い位置を読むことがある
 */
export const officeStill = (win: Page, name?: string) =>
  win.evaluate(async (name) => {
    const e = (window as unknown as { __aidcOffice: OfficeView }).__aidcOffice;
    // オフィスは先に次のコマを頼んでいるので、ここに来たときには、そのコマを描き終えている
    const frame = () => new Promise((r) => requestAnimationFrame(r));
    const read = () => {
      const hit = name ? [...e.actors.values()].find((a) => a.p.name === name)?.screen?.hit : undefined;
      return { scale: e.scale, panX: e.panX, panY: e.panY, hit: hit ?? null };
    };
    const end = performance.now() + 20_000;
    await frame();
    let last = read();
    while (performance.now() < end) {
      await frame();
      const now = read();
      if (JSON.stringify(now) === JSON.stringify(last)) return now;
      last = now;
    }
    throw new Error(`オフィスの表示が止まりません：${JSON.stringify(last)}`);
  }, name);

/** 席にいる社員の、画面の位置と、オフィスの拡大率（社員を座らせて止める、レイアウトの変更中に使う） */
export const officeSeat = async (win: Page, name: string): Promise<[number, number, number]> => {
  const { scale, panX, panY, hit } = await officeStill(win, name);
  if (!hit) throw new Error(`${name}がオフィスにいません`);
  return [(hit.x + hit.w / 2) * scale + panX, (hit.y + hit.h / 2) * scale + panY, scale];
};

/** 部屋（左から0）の中ほどの、画面の位置 */
export const officeRoom = async (win: Page, index: number) => {
  await officeStill(win);
  return win.evaluate((i) => {
    const e = (window as unknown as { __aidcOffice: OfficeView }).__aidcOffice;
    const r = e.L.deptRooms[i];
    if (!r) throw new Error("部屋がありません");
    const x = r.x0 + r.w / 2;
    const y = 6;
    return [(e.L.OX + (x - y) * 20) * e.scale + e.panX, (e.L.OY + (x + y) * 10) * e.scale + e.panY] as [number, number];
  }, index);
};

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

/** 席にいる社員の、画面の位置と、オフィスの拡大率 */
export const officeSeat = (win: Page, name: string) =>
  win.evaluate((name) => {
    const e = (window as unknown as { __aidcOffice: OfficeView }).__aidcOffice;
    const h = [...e.actors.values()].find((a) => a.p.name === name)?.screen?.hit;
    if (!h) throw new Error(`${name}がオフィスにいません`);
    return [(h.x + h.w / 2) * e.scale + e.panX, (h.y + h.h / 2) * e.scale + e.panY, e.scale] as [
      number,
      number,
      number,
    ];
  }, name);

/** 部屋（左から0）の中ほどの、画面の位置 */
export const officeRoom = (win: Page, index: number) =>
  win.evaluate((i) => {
    const e = (window as unknown as { __aidcOffice: OfficeView }).__aidcOffice;
    const r = e.L.deptRooms[i];
    if (!r) throw new Error("部屋がありません");
    const x = r.x0 + r.w / 2;
    const y = 6;
    return [(e.L.OX + (x - y) * 20) * e.scale + e.panX, (e.L.OY + (x + y) * 10) * e.scale + e.panY] as [number, number];
  }, index);

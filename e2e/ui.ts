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

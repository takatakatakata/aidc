import type { DeviceKind } from "@aidc/shared";

// PC以外（スマホ・タブレット）から開いた画面の見分けと、画面の構成（要件「スマホ・タブレットからの操作」「タブレットからの操作」）。
// 通信の種類（PCの中継か、登録した端末か）と、画面の構成（PCと同じか、スマホか）は別に決める。

/** PC以外から開いているか（Electron の橋渡しがなく、実行サービスから配った画面）。PCでだけ行う操作を隠すのに使う */
export const isPhone = () => window.aidc?.kind === "phone";

/** PCと同じ構成にする画面の幅の下限（iPad mini の縦向きの幅） */
export const TABLET_MIN_WIDTH = 744;

export type Layout = "pc" | "tablet" | "phone";
let layout: Layout = "pc";

/** 画面の構成を決める。PC以外の端末で、画面の幅が744pt以上ならPCと同じ構成、狭いときはスマホの構成 */
export function chooseLayout(): Layout {
  layout = !isPhone() ? "pc" : window.innerWidth >= TABLET_MIN_WIDTH ? "tablet" : "phone";
  const root = document.documentElement.classList;
  root.toggle("tablet", layout === "tablet");
  root.toggle("phone", layout === "phone");
  return layout;
}

/** いまの画面の構成 */
export const currentLayout = () => layout;

/** iPad か。iPadOS の Safari は Mac と名乗るため、タッチできる点の数で見分ける */
export const isIPad = () =>
  /iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

/** iPhone か iPad（ホーム画面に追加すると通知を受けられる端末） */
export const isIOS = () => /iPhone/.test(navigator.userAgent) || isIPad();

/** 端末の種類。登録するときの画面の短い辺が744pt以上ならタブレット */
export const deviceKind = (): DeviceKind =>
  Math.min(window.screen.width, window.screen.height) >= TABLET_MIN_WIDTH ? "tablet" : "phone";

/** 端末名の初期値 */
export function defaultDeviceName(): string {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return "iPhone";
  if (isIPad()) return "iPad";
  if (/Android/.test(ua)) return "Android";
  return deviceKind() === "tablet" ? "タブレット" : "スマホ";
}

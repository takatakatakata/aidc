import type { DeviceKind } from "@aidc/shared";

// PC以外（スマホ・タブレット）から開いた画面の見分けと、画面の構成（要件「スマホ・タブレットからの操作」「タブレットからの操作」）。
// 通信の種類（PCの中継か、登録した端末か）と、画面の構成（PCと同じか、スマホか）は別に決める。

/** PC以外から開いているか（Electron の橋渡しがなく、実行サービスから配った画面）。PCでだけ行う操作を隠すのに使う */
export const isPhone = () => window.aidc?.kind === "phone";

/** PCと同じ構成にする画面の幅の下限（iPad mini の縦向きの幅） */
export const TABLET_MIN_WIDTH = 744;

export type Layout = "pc" | "tablet" | "phone";
let layout: Layout = "pc";

/** いまの幅に合う構成。PC以外の端末で、画面の幅が744pt以上ならPCと同じ構成、狭いときはスマホの構成 */
export const layoutForWidth = (): Layout =>
  !isPhone() ? "pc" : window.innerWidth >= TABLET_MIN_WIDTH ? "tablet" : "phone";

/** スマホの表示サイズ。端末ごとに見やすさが違うので、この端末にだけ残す */
export type PhoneSize = "normal" | "large";
const SIZE_KEY = "aidc.phone.size";
let chosen: PhoneSize | undefined;
export function phoneSize(): PhoneSize {
  if (chosen) return chosen;
  try {
    return localStorage.getItem(SIZE_KEY) === "large" ? "large" : "normal";
  } catch {
    return "normal";
  }
}
export function setPhoneSize(size: PhoneSize) {
  chosen = size;
  try {
    localStorage.setItem(SIZE_KEY, size);
  } catch {
    // 残せない端末でも、開いている間は変える
  }
  applyPhoneSize();
}

/**
 * 表示サイズを画面に反映する。
 * iPhone の Safari は、文字が16px未満の入力欄に触れると画面全体を拡大するため、標準のときだけ自動の拡大を止める
 * （指で広げる拡大は、この指定があっても iOS では使える）
 */
function applyPhoneSize() {
  const large = layout === "phone" && phoneSize() === "large";
  document.documentElement.classList.toggle("large", large);
  const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (meta && isIOS()) meta.content = viewportContent(meta.content, layout === "phone" && !large);
}

/** viewport の指定に、自動の拡大を止める指定を足す・外す */
export function viewportContent(content: string, fixed: boolean): string {
  const parts = content.split(",").map((x) => x.trim());
  const rest = parts.filter((x) => x && !x.startsWith("maximum-scale"));
  return [...rest, ...(fixed ? ["maximum-scale=1"] : [])].join(", ");
}

/** 画面の構成を変える（画面全体の印も付け替える） */
export function applyLayout(next: Layout): Layout {
  layout = next;
  const root = document.documentElement.classList;
  root.toggle("tablet", layout === "tablet");
  root.toggle("phone", layout === "phone");
  applyPhoneSize();
  return layout;
}

/** 開いたときの構成を決める */
export const chooseLayout = () => applyLayout(layoutForWidth());

/**
 * 構成を切り替える前の守り。作成の途中で入力を変えていたら、下書きに保存するかを尋ねてから go を呼ぶ
 * （やめたときは呼ばない）。いま出している画面（PCと同じ画面・スマホの画面）が置く
 */
type SwitchGuard = (go: () => void) => void;
let switchGuard: SwitchGuard | null = null;
export const setSwitchGuard = (g: SwitchGuard | null) => {
  switchGuard = g;
};
export const beforeSwitch = (go: () => void) => (switchGuard ?? ((f) => f()))(go);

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

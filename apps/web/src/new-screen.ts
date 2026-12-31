import { useSyncExternalStore } from "react";

// スマホ・タブレットの画面は、裏に回しても開いたまま残る。PCの AIDC を新しくしたあとも古い画面が動き続け、
// 新しい操作が出ないため、画面が新しくなったことを知らせる（要件「スマホ・タブレットからの操作」）。
// 版番号ではなく画面のスクリプトの名前（中身の印が付く）で見分けるので、版番号が同じでも分かる

/** 入口の HTML から、画面のスクリプトの名前を取り出す（開発用の画面には印がないので undefined） */
export const scriptOf = (html: string) => /<script[^>]*\ssrc="[^"]*?(assets\/[^"/]+\.js)"/.exec(html)?.[1];

const WAIT_MS = 30_000;
let old = false;
let checked = 0;
const listeners = new Set<() => void>();

/** PCが配る画面が、いま開いている画面と違えば知らせる。短い間に続けては確かめない */
export async function checkScreen(now = Date.now()) {
  if (old || now - checked < WAIT_MS) return;
  checked = now;
  const mine = scriptOf(document.querySelector('script[type="module"][src]')?.outerHTML ?? "");
  if (!mine) return;
  try {
    // 「/」は、届かないときに Service Worker が覚えている古い入口を返すことがあるため使わない
    const res = await fetch("/index.html", { cache: "no-store", credentials: "same-origin" });
    const latest = res.ok ? scriptOf(await res.text()) : undefined;
    if (!latest || latest === mine) return;
    old = true;
    for (const l of listeners) l();
  } catch {
    // 届かない間は「PCに接続できません」を出している
  }
}

export const useOldScreen = () =>
  useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => old,
  );

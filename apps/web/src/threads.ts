import type { AdvisorThread } from "@aidc/shared";

// 相談役のスレッドの一覧（要件 Q134）。PC・タブレットの左のナビと、スマホの部屋の一覧で同じ決まりを使う

/** はじめに出す件数。続きは「さらに表示」で開く */
export const THREADS_SHOWN = 5;

/**
 * 一覧に出すスレッド（新しいやり取りの順のまま）。5件の外でも、開いているものと、
 * 確認待ちの操作の案があるものは隠さない
 */
export function shownThreads(list: AdvisorThread[], openId?: string): AdvisorThread[] {
  return list.filter((t, i) => i < THREADS_SHOWN || t.id === openId || t.openProposals > 0);
}

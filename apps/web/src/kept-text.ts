import { useCallback, useSyncExternalStore } from "react";

// 書きかけのコメントや選んだものを、画面を離れても残す（要件 Q078 (3)）。依頼ごとの印（key）で分け、
// 同じ依頼を受信箱とプロジェクトの詳細の両方に出しているときは、同じ内容を示す。
// 送る前のCEOの書きかけなので、この端末のこの起動の間だけ持ち、実行サービスには送らない

const PREFIX = "aidc.kept.";
const texts = new Map<string, string>();
const listeners = new Set<() => void>();

const box = (): Storage | undefined => {
  try {
    return globalThis.sessionStorage;
  } catch {
    return undefined;
  }
};

export function readKept(key: string): string {
  const v = texts.get(key);
  if (v !== undefined) return v;
  try {
    return box()?.getItem(PREFIX + key) ?? "";
  } catch {
    return "";
  }
}

/** 空にすると消す */
export function keepText(key: string, value: string) {
  texts.set(key, value);
  try {
    if (value) box()?.setItem(PREFIX + key, value);
    else box()?.removeItem(PREFIX + key);
  } catch {
    // 保存場所がいっぱい。画面を閉じるまでは texts に残る
  }
  for (const f of listeners) f();
}

const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
};

/** useState の代わりに使う。画面を離れて戻っても、同じ key の値が残る */
export function useKept(key: string): [string, (v: string) => void] {
  const value = useSyncExternalStore(subscribe, () => readKept(key));
  const set = useCallback((v: string) => keepText(key, v), [key]);
  return [value, set];
}

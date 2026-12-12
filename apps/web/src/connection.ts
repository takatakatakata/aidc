import { useSyncExternalStore } from "react";

// スマホ・タブレットとPCのつながり（要件「スマホ・タブレットからの操作」の「PCが止まっていると届かない」）。
// 届かない間は画面に「PCに接続できません」と最後に接続した時刻を出し、操作を受け付けない。
// 最後に接続した時刻は、PCが止まっていて画面を開き直したときにも出せるよう、この端末に残す（時刻だけ）。

const KEY = "aidc.lastConnected";

export interface Connection {
  online: boolean;
  /** 最後にPCから返事があった時刻（ISO） */
  lastConnected: string | null;
}

let state: Connection = { online: true, lastConnected: localStorage.getItem(KEY) };
const listeners = new Set<() => void>();
let lastSaved = 0;

const update = (next: Connection) => {
  if (next.online === state.online && next.lastConnected === state.lastConnected) return;
  state = next;
  for (const l of listeners) l();
};

/** PCから返事があった */
export function markOnline() {
  const at = new Date().toISOString();
  // 書き込みは30秒に1回まで
  if (state.online && Date.now() - lastSaved < 30_000) return;
  lastSaved = Date.now();
  localStorage.setItem(KEY, at);
  update({ online: true, lastConnected: at });
}

/** PCに届かなかった */
export function markOffline() {
  update({ ...state, online: false });
}

export const connection = () => state;

export function onConnection(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useConnection(): Connection {
  return useSyncExternalStore(onConnection, connection);
}

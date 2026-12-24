/**
 * PCの Tailscale が止まっている・PCが眠っているときは、要求が失敗せずに返事を待ち続けることがある。
 * 返事（ヘッダー）が決まった時間で届かなければ、届かなかったものとして扱う（中身の受け取りは待ち続ける）。
 * 操作（読み出し以外）は、PCで時間がかかっていることがあるので見切らない
 */
export const REPLY_WAIT_MS = 10_000;
export async function fetchWithin(input: string, init: RequestInit = {}, ms = REPLY_WAIT_MS): Promise<Response> {
  const ctrl = new AbortController();
  // 0 は待ち続ける（時間のかかる操作を、届かなかったと誤って示さないため）
  const t = ms > 0 ? setTimeout(() => ctrl.abort(), ms) : undefined;
  try {
    return await fetch(input, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

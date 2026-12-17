// 動かしてみるのアプリが保存したもの（スコアなど）を、この端末で預かる（Q122 の (7)）。
// アプリからは AIDC の保存場所に触れないので、AIDC の画面が受け取って、次に開くときに渡す

const PREFIX = "aidc.try.";
/** 1つのアプリが預けられる大きさと、残すアプリの数。AIDC の画面の保存場所を使い切らせない */
const LIMIT = 500_000;
const KEEP = 8;

/** 次に開くときに枠の名前として渡す（JSON） */
export function readStore(projectId: string, box: Storage = localStorage): string {
  try {
    return JSON.stringify((JSON.parse(box.getItem(PREFIX + projectId) ?? "{}") as { all?: object }).all ?? {});
  } catch {
    return "{}";
  }
}

/** アプリから届いたものを残す。文字だけを受け取り、大きすぎるものは残さない */
export function keepStore(projectId: string, all: unknown, box: Storage = localStorage, at = Date.now()) {
  if (!all || typeof all !== "object") return;
  const clean = Object.fromEntries(Object.entries(all).filter(([, v]) => typeof v === "string"));
  const text = JSON.stringify({ at, all: clean });
  if (text.length > LIMIT) return;
  try {
    box.setItem(PREFIX + projectId, text);
    const kept = Object.keys(box)
      .filter((k) => k.startsWith(PREFIX))
      .map((k) => ({ k, at: Number(/^\{"at":(\d+)/.exec(box.getItem(k) ?? "")?.[1] ?? 0) }))
      .sort((a, b) => b.at - a.at);
    for (const { k } of kept.slice(KEEP)) box.removeItem(k);
  } catch {
    // 保存場所がいっぱい。アプリは動かし続ける
  }
}

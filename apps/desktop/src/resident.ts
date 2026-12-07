// 常駐（メニューバー・タスクトレイ）とスリープの抑止の判断。Electron に頼らない部分をここに置き、単体で試験する。

/** 実行管理のいまの動き（Engine.activity） */
export interface Activity {
  running: number;
  waiting: number;
  limitedUntil?: string;
}

const hm = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/** メニューに出す一行の状態 */
export function statusLine(a: Activity): string {
  if (a.limitedUntil) return `利用枠待ち（${hm(a.limitedUntil)}ごろのリセット後に再開）`;
  if (a.running > 0) return `作業中 ${a.running}件${a.waiting > 0 ? `・順番待ち ${a.waiting}件` : ""}`;
  if (a.waiting > 0) return `順番待ち ${a.waiting}件`;
  return "動いている作業はありません";
}

/** 作業中で、設定で抑止を選んでいるときだけスリープを防ぐ */
export const shouldBlockSleep = (a: Activity, preventSleep: boolean) => preventSleep && a.running > 0;

/**
 * メニューバーのアイコン（テンプレート画像。OSが明暗に合わせて色を付ける）。
 * 18×18 の点で建物（窓4つと入口）を描き、作業中は右上に点を足す。scale 倍に拡大した BGRA の画素を返す
 */
export function trayBitmap(busy: boolean, scale = 2): { buffer: Buffer; size: number } {
  const n = 18;
  const on = new Set<number>();
  const fill = (x0: number, y0: number, x1: number, y1: number) => {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) on.add(y * n + x);
  };
  // 外枠
  fill(1, 3, 12, 3);
  fill(1, 16, 12, 16);
  fill(1, 3, 1, 16);
  fill(12, 3, 12, 16);
  // 窓と入口
  fill(4, 6, 5, 7);
  fill(8, 6, 9, 7);
  fill(4, 10, 5, 11);
  fill(8, 10, 9, 11);
  fill(6, 13, 7, 15);
  if (busy) fill(14, 1, 16, 3);
  const size = n * scale;
  const buffer = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!on.has(Math.floor(y / scale) * n + Math.floor(x / scale))) continue;
      // 黒で不透明（B, G, R, A）
      buffer[(y * size + x) * 4 + 3] = 255;
    }
  }
  return { buffer, size };
}

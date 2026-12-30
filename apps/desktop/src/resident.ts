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
  if (a.limitedUntil) return `使用制限の解除待ち（${hm(a.limitedUntil)}ごろのリセット後に再開）`;
  if (a.running > 0) return `作業中 ${a.running}件${a.waiting > 0 ? `・順番待ち ${a.waiting}件` : ""}`;
  if (a.waiting > 0) return `順番待ち ${a.waiting}件`;
  return "動いている作業はありません";
}

/** 作業中で、設定で抑止を選んでいるときだけスリープを防ぐ */
export const shouldBlockSleep = (a: Activity, preventSleep: boolean) => preventSleep && a.running > 0;

/** メニューバーのアイコンの形（18×18）。アプリのアイコンと同じつみ木で、作業中は右上に点を足す */
function inTrayShape(x: number, y: number, busy: boolean): boolean {
  const within = (cx: number, cy: number, r: number) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
  const cell = (x0: number, y0: number) => x >= x0 && x <= x0 + 6 && y >= y0 && y <= y0 + 6;
  return (
    // 左上の扇形、右上の丸、左下の四角、右下の扇形
    (cell(1, 4) && within(7, 10, 6)) ||
    within(11, 7, 3) ||
    cell(1, 11) ||
    (cell(8, 11) && within(8, 11, 6)) ||
    (busy && within(15.5, 2.5, 2))
  );
}

/**
 * メニューバーのアイコン（テンプレート画像。OSが明暗に合わせて色を付ける）。
 * 曲線がなめらかに見えるよう、1つの画素を 4×4 に分けて濃さを決める。scale 倍の BGRA の画素を返す
 */
export function trayBitmap(busy: boolean, scale = 2): { buffer: Buffer; size: number } {
  const size = 18 * scale;
  const fine = 4;
  const buffer = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let hit = 0;
      for (let j = 0; j < fine; j++)
        for (let i = 0; i < fine; i++)
          if (inTrayShape((x + (i + 0.5) / fine) / scale, (y + (j + 0.5) / fine) / scale, busy)) hit++;
      // 黒（B, G, R は 0）で、濃さを不透明度にする
      buffer[(y * size + x) * 4 + 3] = Math.round((hit / fine ** 2) * 255);
    }
  }
  return { buffer, size };
}

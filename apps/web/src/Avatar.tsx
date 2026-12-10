import { type Appearance, headroom, POSITION_BG, type Position, SPRITE_H, SPRITE_W, spritePixels } from "@aidc/shared";
import { useEffect, useRef } from "react";

// 社員の見た目（ドット絵）。オフィス・Message・社員台帳・詳細が同じパーツと色から描く（要件「見た目の描き方（決定）」）

/** 見た目を Canvas に描く。icon は頭の周り（24×24）、full は全身（24×40） */
function draw(canvas: HTMLCanvasElement, look: Appearance | null, bg: string, full: boolean) {
  const x = canvas.getContext("2d");
  if (!x) return;
  // 長い耳のある見た目は、絵が頭の上に伸びる
  const top = look ? headroom(look.parts) : 0;
  const h = full ? SPRITE_H + top : SPRITE_W;
  canvas.width = SPRITE_W;
  canvas.height = h;
  x.clearRect(0, 0, SPRITE_W, h);
  if (!full) {
    x.fillStyle = bg;
    x.fillRect(0, 0, SPRITE_W, h);
  }
  if (!look) return;
  const g = spritePixels(look.parts, full);
  // アイコンは1ドット下げて頭の上に余白を作る（モックと同じ）
  const dy = full || top ? 0 : 1;
  for (let y = 0; y < h; y++) {
    const row = g[y - dy];
    if (!row) continue;
    for (let i = 0; i < SPRITE_W; i++) {
      const c = row[i];
      if (!c) continue;
      x.fillStyle = c;
      x.fillRect(i, y, 1, 1);
    }
  }
}

/** 名前の横に置くアイコン。背景は役職の色 */
export function Avatar({
  look,
  position,
  size = 24,
  dimmed,
}: {
  look: Appearance | null;
  position: Position;
  size?: number;
  dimmed?: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const bg = POSITION_BG[position];
  const key = JSON.stringify(look);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 見た目は中身（key）で比べる
  useEffect(() => {
    if (ref.current) draw(ref.current, look, bg, false);
  }, [key, bg]);
  return <canvas ref={ref} className={dimmed ? "avatar dimmed" : "avatar"} style={{ width: size, height: size }} />;
}

/** 全身の見た目。役職の色の枠の中に描く */
export function Figure({
  look,
  position,
  big,
  dimmed,
  label,
}: {
  look: Appearance | null;
  position: Position;
  big?: boolean;
  dimmed?: boolean;
  label?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const key = JSON.stringify(look);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 見た目は中身（key）で比べる
  useEffect(() => {
    if (ref.current) draw(ref.current, look, "", true);
  }, [key]);
  const cls = ["figure", big && "big", dimmed && "dimmed"].filter(Boolean).join(" ");
  return (
    <div className={cls} style={{ background: POSITION_BG[position] }}>
      {look ? (
        <canvas ref={ref} role="img" aria-label={label ?? "社員の見た目"} />
      ) : (
        <span>{label ?? "まだ作っていません"}</span>
      )}
    </div>
  );
}

import type { LaunchDevice } from "@aidc/shared";

// プレビューのウィンドウ（Q122）の配置と、通信を通すかの決まり（Electron に触れない部分）

/** 上の操作の帯の高さ（画面側の .tryw-bar と合わせる） */
export const BAR = 56;
/** 気づいたことを送る欄の幅（画面側の .tryw-panel と合わせる） */
export const PANEL = 360;
/** 端末の表示のまわりの余白 */
export const MARGIN = 24;

/** アプリに見せる大きさ（縦向き） */
export const SIZES: Record<LaunchDevice, { width: number; height: number }> = {
  iphone: { width: 393, height: 852 },
  ipad: { width: 820, height: 1180 },
  pc: { width: 1200, height: 800 },
};

/** 窓の幅の下限（上の操作の帯が収まる幅） */
export const MIN_WIDTH = 560;
/** 帯に「もう1人の画面を開く」も並ぶときの下限 */
export const MIN_WIDTH_WIDE = 720;

interface Size {
  width: number;
  height: number;
}

/** 窓の大きさと、アプリを重ねる場所。端末の大きさは変えず、画面に入らないときは縮めて示す */
export function layoutOf(o: {
  device: LaunchDevice;
  landscape: boolean;
  panel: boolean;
  /** 窓の幅の下限（なければ MIN_WIDTH） */
  min?: number;
  /** 画面の使える広さ */
  area: Size;
  /** いまの窓の中の広さ（なければ、ちょうどよい広さで考える） */
  content?: Size;
}): { window: Size; view: { x: number; y: number } & Size; scale: number; screen?: Size } {
  const side = o.panel ? PANEL : 0;
  // 窓の題の高さの分を引く
  const max = { width: o.area.width, height: o.area.height - 32 };
  const base = SIZES[o.device];
  if (o.device === "pc") {
    const window = {
      width: Math.min(max.width, base.width + side),
      height: Math.min(max.height, base.height + BAR),
    };
    const c = o.content ?? window;
    return {
      window,
      view: { x: 0, y: BAR, width: Math.max(1, c.width - side), height: Math.max(1, c.height - BAR) },
      scale: 1,
    };
  }
  const screen = o.landscape ? { width: base.height, height: base.width } : base;
  const fit = (c: Size) =>
    Math.max(
      0.1,
      Math.min(1, (c.width - side - MARGIN * 2) / screen.width, (c.height - BAR - MARGIN * 2) / screen.height),
    );
  const ideal = fit(max);
  const window = {
    width: Math.max(o.min ?? MIN_WIDTH, Math.round(screen.width * ideal) + MARGIN * 2) + side,
    height: Math.round(screen.height * ideal) + BAR + MARGIN * 2,
  };
  const c = o.content ?? window;
  const scale = fit(c);
  // 端数で、アプリの右と下に地の色の線が出ないよう切り捨てる
  const width = Math.floor(screen.width * scale);
  const height = Math.floor(screen.height * scale);
  return {
    window,
    view: {
      x: Math.max(0, Math.round((c.width - side - width) / 2)),
      y: BAR + Math.max(0, Math.round((c.height - BAR - height) / 2)),
      width,
      height,
    },
    scale,
    screen,
  };
}

type Box = { x: number; y: number } & Size;

/** もう1人の窓を置く場所。2つとも入る幅があれば左右に並べ、なければ少しずらして重ねる（どちらの窓も見えるように） */
export function beside(first: Box, second: Size, area: Box): { first: Box; second: Box } {
  const gap = 8;
  const clamp = (v: number, min: number, size: number, room: number) =>
    Math.round(Math.max(min, Math.min(v, min + room - size)));
  const total = first.width + gap + second.width;
  if (total <= area.width) {
    // 1人目は、要るときだけ左へ動かす
    const x = clamp(first.x, area.x, total, area.width);
    const y = clamp(first.y, area.y, Math.max(first.height, second.height), area.height);
    return { first: { ...first, x, y }, second: { ...second, x: x + first.width + gap, y } };
  }
  const to = (v: number, min: number, size: number, room: number) => clamp(v + 40, min, size, room);
  return {
    first,
    second: {
      ...second,
      x: to(first.x, area.x, second.width, area.width),
      y: to(first.y, area.y, second.height, area.height),
    },
  };
}

/** アプリから通してよい通信か。自分の住所と、ページの中だけのもの（data:・blob:・about:blank）だけ */
export function requestAllowedIn(url: string, origin: string | undefined): boolean {
  if (url.startsWith("data:") || url.startsWith("blob:") || url === "about:blank" || url === "about:srcdoc")
    return true;
  if (!origin) return false;
  try {
    const u = new URL(url);
    const own = new URL(origin);
    return (u.protocol === "http:" || u.protocol === "ws:") && u.host === own.host && !u.username && !u.password;
  } catch {
    return false;
  }
}

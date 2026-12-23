import { deflateSync, inflateSync } from "node:zlib";

// ゲームの画面の写しを小さく並べた「一覧の絵」を作る（要件 Q122 (12)、v0.121）。
// 社員が写しを1枚ずつ Read すると、絵が会話に残り、そのあとの返事のたびに読み直されて利用枠を使う。
// 一覧なら、何枚でも絵1枚分で見られる。部品を足さないよう、PNG の読み書きは node:zlib だけで行う

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** 一覧の1枚の幅の上限（元の絵を整数分の1に縮めて、これ以下にする） */
export const SHEET_TILE_WIDTH = 640;
const GAP = 4;
const GAP_RGB = [24, 24, 24] as const;
const MAX_PIXELS = 4096 * 4096;

export interface Rgb {
  width: number;
  height: number;
  /** 1画素3バイト（赤・緑・青）で、上の行から */
  data: Uint8Array;
}

/** 8ビットの RGB か RGBA で、飛び越し（interlace）なしの PNG を読む。それ以外の形は null */
export function decodePng(buf: Buffer): Rgb | null {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(SIGNATURE)) return null;
  let at = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  const idat: Buffer[] = [];
  while (at + 8 <= buf.length) {
    const len = buf.readUInt32BE(at);
    const type = buf.toString("latin1", at + 4, at + 8);
    const body = buf.subarray(at + 8, at + 8 + len);
    if (body.length !== len) return null;
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      const [depth, color, , , interlace] = body.subarray(8, 13);
      if (depth !== 8 || interlace !== 0) return null;
      channels = color === 2 ? 3 : color === 6 ? 4 : 0;
      if (!channels || !width || !height || width * height > MAX_PIXELS) return null;
    } else if (type === "IDAT") idat.push(body);
    else if (type === "IEND") break;
    at += 12 + len;
  }
  if (!channels || !idat.length) return null;
  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.concat(idat));
  } catch {
    return null;
  }
  const stride = width * channels;
  if (raw.length < (stride + 1) * height) return null;
  const px = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)] ?? 0;
    const line = y * (stride + 1) + 1;
    const out = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? (px[out + x - channels] ?? 0) : 0;
      const b = y ? (px[out - stride + x] ?? 0) : 0;
      const c = x >= channels && y ? (px[out - stride + x - channels] ?? 0) : 0;
      const v = raw[line + x] ?? 0;
      let p: number;
      if (filter === 0) p = v;
      else if (filter === 1) p = v + a;
      else if (filter === 2) p = v + b;
      else if (filter === 3) p = v + ((a + b) >> 1);
      else if (filter === 4) {
        const e = a + b - c;
        const ea = Math.abs(e - a);
        const eb = Math.abs(e - b);
        const ec = Math.abs(e - c);
        p = v + (ea <= eb && ea <= ec ? a : eb <= ec ? b : c);
      } else return null;
      px[out + x] = p & 0xff;
    }
  }
  if (channels === 3) return { width, height, data: px };
  // 透けは黒の上に重ねた色にする（写しはふつう透けない）
  const data = new Uint8Array(width * height * 3);
  for (let i = 0, j = 0; i < px.length; i += 4, j += 3) {
    const alpha = px[i + 3] ?? 0;
    for (let ch = 0; ch < 3; ch++) data[j + ch] = ((px[i + ch] ?? 0) * alpha + 127) / 255;
  }
  return { width, height, data };
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(b: Buffer): number {
  let c = 0xffffffff;
  for (const x of b) c = (CRC_TABLE[(c ^ x) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
  return Buffer.concat([head, body, crc]);
}

/** 8ビットの RGB の PNG を書く（行ごとの前処理は「左との差」） */
export function encodePng(img: Rgb): Buffer {
  const { width, height, data } = img;
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const line = y * (stride + 1);
    raw[line] = 1;
    for (let x = 0; x < stride; x++) {
      const v = data[y * stride + x] ?? 0;
      raw[line + 1 + x] = (v - (x >= 3 ? (data[y * stride + x - 3] ?? 0) : 0)) & 0xff;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 6 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** 整数分の1に縮める（f×f の画素の平均） */
function shrink(img: Rgb, f: number): Rgb {
  if (f === 1) return img;
  const width = Math.floor(img.width / f);
  const height = Math.floor(img.height / f);
  const data = new Uint8Array(width * height * 3);
  const n = f * f;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      for (let ch = 0; ch < 3; ch++) {
        let sum = 0;
        for (let dy = 0; dy < f; dy++) {
          const row = ((y * f + dy) * img.width + x * f) * 3 + ch;
          for (let dx = 0; dx < f; dx++) sum += img.data[row + dx * 3] ?? 0;
        }
        data[(y * width + x) * 3 + ch] = Math.round(sum / n);
      }
  return { width, height, data };
}

/**
 * 写しを、左上から時刻の順に2列で並べた一覧の絵にする。2枚より少ない、または読めない絵があれば null。
 * 1枚は幅が SHEET_TILE_WIDTH 以下になるよう整数分の1に縮め、間に細い線を入れる
 */
export function makeSheet(pngs: Buffer[]): Buffer | null {
  if (pngs.length < 2) return null;
  const imgs: Rgb[] = [];
  for (const p of pngs) {
    const img = decodePng(p);
    if (!img) return null;
    imgs.push(img);
  }
  const f = Math.max(1, Math.ceil(Math.max(...imgs.map((i) => i.width)) / SHEET_TILE_WIDTH));
  const tiles = imgs.map((i) => shrink(i, f));
  const tw = Math.max(...tiles.map((t) => t.width));
  const th = Math.max(...tiles.map((t) => t.height));
  const cols = 2;
  const rows = Math.ceil(tiles.length / cols);
  const width = cols * tw + (cols - 1) * GAP;
  const height = rows * th + (rows - 1) * GAP;
  const data = new Uint8Array(width * height * 3);
  for (let i = 0; i < data.length; i += 3) data.set(GAP_RGB, i);
  tiles.forEach((t, i) => {
    const ox = (i % cols) * (tw + GAP);
    const oy = Math.floor(i / cols) * (th + GAP);
    for (let y = 0; y < t.height; y++)
      data.set(t.data.subarray(y * t.width * 3, (y + 1) * t.width * 3), ((oy + y) * width + ox) * 3);
  });
  return encodePng({ width, height, data });
}

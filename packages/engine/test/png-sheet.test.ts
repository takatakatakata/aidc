import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { type CaptureResult, captureResultText } from "../src/app-capture.ts";
import { decodePng, encodePng, makeSheet, type Rgb } from "../src/png-sheet.ts";

// 写しの一覧の絵（要件 Q122 (12)、v0.121）：社員が写しを1枚ずつ読まずに済むよう、小さく並べた絵を1枚作る

const solid = (width: number, height: number, rgb: [number, number, number]): Rgb => {
  const data = new Uint8Array(width * height * 3);
  for (let i = 0; i < data.length; i += 3) data.set(rgb, i);
  return { width, height, data };
};
const at = (img: Rgb, x: number, y: number) => [
  ...img.data.subarray((y * img.width + x) * 3, (y * img.width + x) * 3 + 3),
];

/** 行ごとに決めた前処理（0〜4）で PNG を作る（試験用。encodePng は 1 だけを使う） */
function pngWithFilters(width: number, height: number, channels: 3 | 4, px: Uint8Array, filters: number[]): Buffer {
  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const f = filters[y % filters.length] ?? 0;
    raw[y * (stride + 1)] = f;
    for (let x = 0; x < stride; x++) {
      const v = px[y * stride + x] ?? 0;
      const a = x >= channels ? (px[y * stride + x - channels] ?? 0) : 0;
      const b = y ? (px[(y - 1) * stride + x] ?? 0) : 0;
      const c = x >= channels && y ? (px[(y - 1) * stride + x - channels] ?? 0) : 0;
      const e = a + b - c;
      const paeth =
        Math.abs(e - a) <= Math.abs(e - b) && Math.abs(e - a) <= Math.abs(e - c)
          ? a
          : Math.abs(e - b) <= Math.abs(e - c)
            ? b
            : c;
      const pred = [0, a, b, (a + b) >> 1, paeth][f] ?? 0;
      raw[y * (stride + 1) + 1 + x] = (v - pred) & 0xff;
    }
  }
  const ok = encodePng(solid(1, 1, [0, 0, 0]));
  // IHDR を差し替え、IDAT を入れ直す（CRC は decodePng が見ないため 0 でよい）
  const chunk = (type: string, body: Buffer) => {
    const h = Buffer.alloc(8);
    h.writeUInt32BE(body.length, 0);
    h.write(type, 4, "latin1");
    return Buffer.concat([h, body, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = channels === 3 ? 2 : 6;
  return Buffer.concat([
    ok.subarray(0, 8),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

describe("PNG の読み書き", () => {
  it("書いた絵をそのまま読める", () => {
    const img = { width: 5, height: 3, data: Uint8Array.from({ length: 45 }, (_, i) => (i * 37) % 256) };
    const back = decodePng(encodePng(img));
    expect(back).toEqual(img);
  });

  it("前処理 0〜4 と、透けのある絵（RGBA）を読める", () => {
    const rgb = Uint8Array.from({ length: 6 * 5 * 3 }, (_, i) => (i * 53 + 11) % 256);
    expect(decodePng(pngWithFilters(6, 5, 3, rgb, [0, 1, 2, 3, 4]))?.data).toEqual(rgb);
    const rgba = Uint8Array.from({ length: 4 * 2 * 4 }, (_, i) => (i % 4 === 3 ? 255 : (i * 29) % 256));
    const got = decodePng(pngWithFilters(4, 2, 4, rgba, [4, 3]));
    expect(got?.data).toEqual(Uint8Array.from(rgba.filter((_, i) => i % 4 !== 3)));
  });

  it("読めない形は null（PNG でない、16ビット、壊れている）", () => {
    expect(decodePng(Buffer.from("not a png"))).toBeNull();
    const wide = encodePng(solid(2, 2, [1, 2, 3]));
    const deep = Buffer.from(wide);
    deep[8 + 8 + 8] = 16; // IHDR の bit depth
    expect(decodePng(deep)).toBeNull();
    expect(decodePng(wide.subarray(0, 40))).toBeNull();
  });
});

describe("写しの一覧の絵", () => {
  it("左上から時刻の順に2列で、幅640以下に縮めて並べる", () => {
    const colors: [number, number, number][] = [
      [200, 0, 0],
      [0, 200, 0],
      [0, 0, 200],
    ];
    const sheet = makeSheet(colors.map((c) => encodePng(solid(1280, 720, c))));
    const img = sheet && decodePng(sheet);
    if (!img) throw new Error("一覧ができていません");
    // 1280×720 は半分に縮めて 640×360。2列・2行、間は4画素
    expect([img.width, img.height]).toEqual([640 * 2 + 4, 360 * 2 + 4]);
    expect(at(img, 320, 180)).toEqual(colors[0]);
    expect(at(img, 644 + 320, 180)).toEqual(colors[1]);
    expect(at(img, 320, 364 + 180)).toEqual(colors[2]);
    // 空いた所と間は暗い灰色
    expect(at(img, 644 + 320, 364 + 180)).toEqual([24, 24, 24]);
    expect(at(img, 641, 10)).toEqual([24, 24, 24]);
  });

  it("小さい絵は縮めず、1枚か読めない絵があれば作らない", () => {
    const small = encodePng(solid(320, 180, [9, 9, 9]));
    const img = decodePng(makeSheet([small, small]) ?? Buffer.alloc(0));
    expect([img?.width, img?.height]).toEqual([644, 180]);
    expect(makeSheet([small])).toBeNull();
    expect(makeSheet([small, Buffer.from("x")])).toBeNull();
  });
});

describe("写しの結果の文", () => {
  let dir = "";
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("一覧があれば、時刻の順と、まず一覧を見ることを返す", () => {
    dir = mkdtempSync(join(tmpdir(), "aidc-sheet-"));
    const o = { app: join(dir, "Build/mac/Game.app"), at: [2, 6], width: 1280, height: 720, args: [] };
    const r: CaptureResult = {
      shots: [".aidc-cache/app-shots/Game-2s.png", ".aidc-cache/app-shots/Game-6s.png"],
      times: [2, 6],
      sheet: ".aidc-cache/app-shots/Game-sheet-2s-6s.png",
      ok: true,
      timedOut: false,
      seconds: 9,
      notable: [],
    };
    const text = captureResultText(dir, o, r);
    expect(text).toContain(
      "一覧の絵：.aidc-cache/app-shots/Game-sheet-2s-6s.png（2枚を左上から右へ、時刻の順：2秒・6秒）",
    );
    expect(text).toContain("まず一覧の絵を Read で見て");
    const one = captureResultText(
      dir,
      { ...o, at: [2] },
      { ...r, shots: r.shots.slice(0, 1), times: [2], sheet: undefined },
    );
    expect(one).toContain("Read で絵を見て確かめてください。");
    expect(one).not.toContain("一覧");
  });
});

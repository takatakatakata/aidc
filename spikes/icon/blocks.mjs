// アイコンの案 G（つみ木）の、形の違いと色の違いを並べた見本（out/icon-blocks.png）を作る：node spikes/icon/blocks.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { _electron as electron } from "@playwright/test";

const out = join(import.meta.dirname, "out");
mkdirSync(out, { recursive: true });
// back を付けると背景の案（out/icon-backs.png）、grad を付けるとグラデーションの案（out/icon-grads.png）、
// soft を付けると控えめなグラデーションの案（out/icon-soft.png）を作る
const MODE = process.argv[2];

// 形の部品。角の名前（tl など）は丸くなる角
const quarter = (corner, x, y, a) =>
  ({
    tl: `M${x} ${y + a}A${a} ${a} 0 0 1 ${x + a} ${y}V${y + a}Z`,
    tr: `M${x} ${y}A${a} ${a} 0 0 1 ${x + a} ${y + a}H${x}Z`,
    br: `M${x + a} ${y}A${a} ${a} 0 0 1 ${x} ${y + a}V${y}Z`,
    bl: `M${x} ${y}A${a} ${a} 0 0 0 ${x + a} ${y + a}V${y}Z`,
  })[corner];
const square = (x, y, w, h = w) => `M${x} ${y}h${w}v${h}h${-w}z`;
const circle = (cx, cy, r) => `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;
const leaf = (x, y, a) => `M${x} ${y + a}A${a} ${a} 0 0 1 ${x + a} ${y}A${a} ${a} 0 0 1 ${x} ${y + a}Z`;
const arch = (x, y, w, h) => `M${x} ${y + w / 2}a${w / 2} ${w / 2} 0 0 1 ${w} 0V${y + h}H${x}Z`;

// 形：[部品, 色の番号（3 が差し色）]。824 の正方形に描く
const L = 176;
const R = 424;
const A = 224;
const SHAPES = {
  1: {
    name: "G のまま",
    parts: [
      [quarter("tl", L, L, A), 0],
      [circle(536, 288, 112), 3],
      [square(L, R, A), 1],
      [quarter("br", R, R, A), 2],
    ],
  },
  2: {
    name: "門と点（「A」に近い）",
    parts: [
      [quarter("tl", L, L, A), 0],
      [quarter("tr", R, L, A), 1],
      [square(L, R, A), 2],
      [circle(536, 536, 112), 3],
    ],
  },
  3: {
    name: "3つだけ",
    parts: [
      [arch(L, L, A, 472), 0],
      [circle(536, 288, 112), 3],
      [quarter("br", R, R, A), 2],
    ],
  },
  4: {
    name: "葉",
    parts: [
      [leaf(L, L, A), 0],
      [circle(536, 288, 112), 3],
      [square(L, R, A), 1],
      [leaf(R, R, A), 2],
    ],
  },
  5: {
    name: "大きさをばらばらに",
    parts: [
      [quarter("tl", 168, 168, 304), 0],
      [circle(576, 392, 80), 3],
      [square(168, 496, 304, 160), 1],
      [quarter("br", 496, 496, 160), 2],
    ],
  },
  6: {
    name: "段違いで、角を丸く",
    round: 40,
    parts: [
      [quarter("tl", 188, 168, 188), 0],
      [circle(538, 322, 112), 3],
      [square(188, 420, 188, 188), 1],
      [quarter("br", 448, 496, 160), 2],
    ],
  },
};

const solid = (c) => ({ c });
const grad = (from, to) => ({ from, to });
const BASE = { bg: solid("#1f6f5c"), fills: [solid("#fffdf8"), solid("#fffdf8"), solid("#fffdf8"), solid("#f2c66d")] };
const COLORS = {
  1: {
    name: "淡い緑地",
    bg: solid("#dcebe3"),
    fills: [solid("#1f6f5c"), solid("#5d9c89"), solid("#8fbfae"), solid("#f0c66a")],
  },
  2: {
    name: "淡い4色",
    bg: solid("#faf6ee"),
    fills: [solid("#9cc5b5"), solid("#e9c9a8"), solid("#b3cbe0"), solid("#f0cf80")],
  },
  3: {
    name: "薄い緑と白",
    bg: solid("#a9cfc0"),
    fills: [solid("#ffffff"), solid("#eaf5f0"), solid("#d6ebe2"), solid("#fdf0c8")],
  },
  4: {
    name: "背景をグラデーション",
    bg: grad("#86c9ae", "#1f6f5c"),
    fills: [solid("#fffdf8"), solid("#fffdf8"), solid("#fffdf8"), solid("#f6d182")],
  },
  5: {
    name: "形をグラデーション",
    bg: solid("#f4f9f6"),
    fills: [
      grad("#93d4bd", "#2f8a70"),
      grad("#4da58a", "#1f6f5c"),
      grad("#cfe9bf", "#6fb48f"),
      grad("#fce6a8", "#f0b55f"),
    ],
  },
  6: {
    name: "淡いグラデーション",
    bg: grad("#cdebdf", "#fbe6c8"),
    fills: [solid("#2f7f6a"), solid("#2f7f6a"), solid("#2f7f6a"), solid("#f3b562")],
  },
};

// 背景：色5の形のまま、地の色だけを変える。edge は淡い背景で外枠がなじまないようにする細い縁
const FIVE = COLORS[5].fills;
const BACKS = {
  1: { name: "いまの案（ごく薄い緑の白）", bg: solid("#f4f9f6"), fills: FIVE },
  2: { name: "真っ白＋細い縁", bg: solid("#ffffff"), fills: FIVE, edge: "#d5dfda" },
  3: { name: "生成り", bg: solid("#faf3e3"), fills: FIVE },
  4: { name: "薄い緑", bg: solid("#deeee6"), fills: FIVE },
  5: { name: "薄い黄", bg: solid("#fdeec9"), fills: FIVE },
  6: { name: "薄い水色", bg: solid("#e2eef3"), fills: FIVE },
  7: { name: "白から緑へ", bg: grad("#ffffff", "#c9e6d8"), fills: FIVE },
  8: { name: "緑から黄へ", bg: grad("#d8f0e5", "#fdeccb"), fills: FIVE },
  9: {
    name: "濃い緑（形は明るめ）",
    bg: grad("#1d5446", "#123a30"),
    fills: [grad("#c3ecdc", "#62b99b"), grad("#8ad0b6", "#3f9a7c"), grad("#e2f3d0", "#93cba9"), FIVE[3]],
  },
};

// グラデーションのかけ方：背景2（真っ白＋細い縁）のまま、形の塗り方だけを変える。部品の番号は 0 左上、1 左下、2 右下、3 丸
const line = (x1, y1, x2, y2, ...stops) => ({
  stops,
  at: `gradientUnits="userSpaceOnUse" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"`,
});
const glow = (cx, cy, r, ...stops) => ({
  stops,
  radial: true,
  at: `gradientUnits="userSpaceOnUse" cx="${cx}" cy="${cy}" r="${r}"`,
});
const same = (g, n = 4) => Array(n).fill(g);
const SUN = FIVE[3];
const white = (name, fills) => ({ name, bg: solid("#ffffff"), edge: "#d5dfda", fills });
const GRADS = {
  1: white("いまの案（形ごとに左上から）", FIVE),
  2: white("全体で1つ（黄から緑へ）", same(line(648, 176, 176, 648, "#f7c765", "#a9cf93", "#4fa98c", "#1f6f5c"))),
  3: white("上から下へ", [...same(line(0, 176, 0, 648, "#b9e2cf", "#4da58a", "#1f6f5c"), 3), SUN]),
  4: white("丸の光が当たる", [
    ...same(glow(536, 288, 560, "#fbe7ad", "#b5dba4", "#4fa489", "#1c6653"), 3),
    solid("#f2bc5c"),
  ]),
  5: white("真ん中から外へ", [
    ...same(glow(412, 412, 300, "#e0f3e3", "#86c9ae", "#25795f"), 3),
    glow(412, 412, 320, "#fdeebb", "#f3bd63", "#ee9f45"),
  ]),
  6: white("はっきり", [
    grad("#a6ecd2", "#0f6b52"),
    grad("#3fb08c", "#0c4a3a"),
    grad("#e4f6b4", "#3f9f70"),
    grad("#ffe88f", "#f0953a"),
  ]),
  7: white("ひかえめ", [
    grad("#6cb59b", "#4a9a80"),
    grad("#3d8f76", "#2a7863"),
    grad("#b3dab2", "#93c7a3"),
    grad("#f8d385", "#f2c066"),
  ]),
  8: white("青緑から黄緑へ", [
    grad("#7fd6d3", "#2c8f9b"),
    grad("#3aa39a", "#1d6a6b"),
    grad("#d9ec9f", "#74bd74"),
    grad("#ffe08a", "#f7a565"),
  ]),
  9: white("ぐるりと回る", [
    line(176, 400, 400, 176, "#2f8a70", "#a5dcc6"),
    line(400, 648, 176, 424, "#4da58a", "#1b6351"),
    line(648, 424, 424, 648, "#d4ecc0", "#5fae86"),
    line(448, 200, 624, 376, "#fce6a8", "#efa94f"),
  ]),
};

// グラデ8の色合いのまま、明るい所と暗い所の差を小さくする
const four = (...pairs) => pairs.map(([from, to]) => grad(from, to));
const SOFT = {
  8: { ...GRADS[8], name: "青緑から黄緑へ（もと）" },
  7: { ...GRADS[7], name: "ひかえめ（もと）" },
  10: white(
    "8の色で、7くらい控えめ",
    four(["#67bfc1", "#469fa6"], ["#35938c", "#257576"], ["#b8dc93", "#97c983"], ["#fdce80", "#f9b670"]),
  ),
  11: white(
    "10をさらに控えめ",
    four(["#5eb9bc", "#4fabb0"], ["#318d87", "#297f7e"], ["#aed98d", "#a0d083"], ["#fcc97c", "#fabd74"]),
  ),
  12: white(
    "10を淡く",
    four(["#a3d8d8", "#82c3c6"], ["#74bdb6", "#57a5a2"], ["#d3eab8", "#b9dda6"], ["#fde2b0", "#fbcf9b"]),
  ),
  13: white(
    "10をくすませる",
    four(["#77b3b6", "#57959b"], ["#45877f", "#346d6c"], ["#b7d3a0", "#99bd8b"], ["#f3cf94", "#e9b87f"]),
  ),
};

const art = (shape, color) => {
  const defs = [];
  const paint = (p, id) => {
    if (p.c) return p.c;
    const stops = p.stops ?? [p.from, p.to];
    const tag = p.radial ? "radialGradient" : "linearGradient";
    const at = p.at ?? 'x1="0" y1="0" x2="1" y2="1"';
    const inner = stops.map((c, n) => `<stop offset="${n / (stops.length - 1)}" stop-color="${c}"/>`).join("");
    defs.push(`<${tag} id="${id}" ${at}>${inner}</${tag}>`);
    return `url(#${id})`;
  };
  const bg = paint(color.bg, "bg");
  const body = shape.parts
    .map(([d, n], i) => {
      const f = paint(color.fills[n], `f${i}`);
      const soft = shape.round && n !== 3 ? ` stroke="${f}" stroke-width="${shape.round}" stroke-linejoin="round"` : "";
      return `<path d="${d}" fill="${f}"${soft}/>`;
    })
    .join("");
  const edge = color.edge
    ? `<rect x="4" y="4" width="816" height="816" rx="181" fill="none" stroke="${color.edge}" stroke-width="8"/>`
    : "";
  return `<defs>${defs.join("")}</defs><rect width="824" height="824" fill="${bg}"/>${body}${edge}`;
};
const mac = (a) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><clipPath id="c"><rect width="824" height="824" rx="185"/></clipPath><g transform="translate(100 100)" clip-path="url(#c)">${a}</g></svg>`;
const full = (a) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 824 824">${a}</svg>`;
const img = (svg) => `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;

const card = (label, a) => `<section><h3>${label}</h3><img class="big" src="${img(mac(a))}">
  <div class="row"><div class="strip" style="background:#e8e6e1"><img src="${img(mac(a))}" width="56"><img src="${img(mac(a))}" width="28"><img src="${img(mac(a))}" width="16"></div>
  <div class="strip" style="background:#26282b"><img src="${img(mac(a))}" width="56"><img src="${img(mac(a))}" width="28"></div>
  <div class="strip" style="background:#9fb3c8"><img src="${img(full(a))}" width="52" style="border-radius:12px"></div></div></section>`;
// 数字の鍵は小さい順に並ぶため、並べたい順に名前を付け直す
const SOFT_ORDER = Object.fromEntries([8, 7, 10, 11, 12, 13].map((k) => [`${k} `, SOFT[k]]));
const NOTE = "下の小さい絵は、左から Mac（明るい背景・暗い背景）、スマホでの見え方です";
const sheet = (title, note, label, set) => `<h2>${title}</h2><p>${note}。${NOTE}</p>
 <main style="margin-bottom:0">${Object.entries(set)
   .map(([k, c]) => card(`${label}${k}　${c.name}`, art(SHAPES[1], c)))
   .join("")}</main>`;
const page =
  MODE === "soft"
    ? sheet("控えめなグラデーションの案", "上の左2つは、もとにしたグラデ8とグラデ7です", "グラデ", SOFT_ORDER)
    : MODE === "back"
      ? sheet("背景の案", "形は G、形の色は色5のままで、背景だけを変えています", "背景", BACKS)
      : MODE === "grad"
        ? sheet(
            "グラデーションの案",
            "背景2（真っ白＋細い縁）のままで、グラデーションのかけ方だけを変えています",
            "グラデ",
            GRADS,
          )
        : `<h2>形の案</h2><p>色は同じで、形だけを変えています。下の小さい絵は、左から Mac（明るい背景・暗い背景）、スマホでの見え方です</p>
 <main>${Object.entries(SHAPES)
   .map(([k, s]) => card(`形${k}　${s.name}`, art(s, BASE)))
   .join("")}</main>
 <h2>色の案</h2><p>形は G のままで、色だけを変えています</p>
 <main style="margin-bottom:0">${Object.entries(COLORS)
   .map(([k, c]) => card(`色${k}　${c.name}`, art(SHAPES[1], c)))
   .join("")}</main>`;
const html = `<!doctype html><meta charset="utf-8"><style>
 body{margin:0;padding:40px;background:#fff;font-family:"Hiragino Sans",sans-serif;color:#222;width:1240px}
 main{display:grid;grid-template-columns:repeat(3,1fr);gap:24px;margin-bottom:40px}
 section{border:1px solid #ddd;border-radius:12px;padding:20px}
 h2{margin:0 0 4px;font-size:26px;font-weight:600}p{margin:0 0 16px;font-size:15px;color:#666}
 h3{margin:0;font-size:19px;font-weight:600}.big{width:240px;display:block;margin:0 auto}
 .row{display:grid;grid-template-columns:150px 110px 1fr;gap:8px;margin-top:8px}
 .strip{height:76px;border-radius:8px;display:flex;align-items:center;justify-content:center;gap:8px}</style>
 ${page}`;
writeFileSync(join(out, "blocks.html"), html);
writeFileSync(
  join(out, "blocks.cjs"),
  `const{app,BrowserWindow}=require("electron");app.setPath("userData",require("path").join(__dirname,"profile"));app.whenReady().then(()=>new BrowserWindow({show:false,width:1320,height:1900,useContentSize:true}).loadFile("blocks.html"));`,
);
const exe = join(
  import.meta.dirname,
  "../../apps/desktop/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron",
);
const app = await electron.launch({ executablePath: exe, args: [join(out, "blocks.cjs")] });
const win = await app.firstWindow();
await win.waitForLoadState("load");
await win
  .locator("body")
  .screenshot({ path: join(out, `icon-${{ back: "backs", grad: "grads", soft: "soft" }[MODE] ?? "blocks"}.png`) });
await app.close();

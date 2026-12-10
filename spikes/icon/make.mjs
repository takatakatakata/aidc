// アイコンの案を描き、使う大きさで並べた見本（out/icon-drafts.png）を作る：node spikes/icon/make.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { _electron as electron } from "@playwright/test";

const out = join(import.meta.dirname, "out");
// 見本に並べる案（引数で選ぶ。例：node spikes/icon/make.mjs e f g）と、見本の名前
const SHOW = process.argv.length > 2 ? process.argv.slice(2) : ["a", "b", "c", "d"];
mkdirSync(out, { recursive: true });

const GREEN = "#1f6f5c";
const PALE = "#a9cfc0";
const CREAM = "#fffdf8";
const AMBER = "#f2c66d";
const rect = (x, y, w, h, fill, r = 0) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}"/>`;
const poly = (pts, fill) => `<polygon points="${pts.map((p) => p.join(",")).join(" ")}" fill="${fill}"/>`;

// ── A：オフィスビル ──
function building() {
  const s = [rect(312, 118, 200, 60, CREAM), rect(232, 170, 360, 510, CREAM), rect(152, 676, 520, 36, CREAM)];
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 3; c++) {
      if (r === 2 && c === 1) continue;
      s.push(rect(274 + c * 102, 218 + r * 152, 72, 100, r === 0 && c === 2 ? AMBER : GREEN));
    }
  s.push(rect(364, 522, 96, 156, GREEN));
  return s.join("");
}

// ── B：斜め見下ろしのオフィス ──
function room() {
  const iso = (u, v, z = 0) => [412 + (u - v) * 310, 342 + (u + v) * 155 - z];
  const box = (u0, u1, v0, v1, z0, z1, top, left, right) =>
    poly([iso(u0, v1, z0), iso(u1, v1, z0), iso(u1, v1, z1), iso(u0, v1, z1)], left) +
    poly([iso(u1, v0, z0), iso(u1, v1, z0), iso(u1, v1, z1), iso(u1, v0, z1)], right) +
    poly([iso(u0, v0, z1), iso(u1, v0, z1), iso(u1, v1, z1), iso(u0, v1, z1)], top);
  return [
    // 床の厚みと床
    box(0, 1, 0, 1, -44, 0, "#dcb27c", "#9c7245", "#b98a57"),
    // 左の壁（u=0）と右の壁（v=0）
    poly([iso(0, 0), iso(0, 1), iso(0, 1, 215), iso(0, 0, 215)], "#ece5d6"),
    poly([iso(0, 0), iso(1, 0), iso(1, 0, 215), iso(0, 0, 215)], CREAM),
    // 窓
    poly([iso(0, 0.3, 80), iso(0, 0.72, 80), iso(0, 0.72, 170), iso(0, 0.3, 170)], "#8fc7d8"),
    poly([iso(0.3, 0, 80), iso(0.72, 0, 80), iso(0.72, 0, 170), iso(0.3, 0, 170)], "#a9d8e6"),
    // 机と画面
    box(0.22, 0.88, 0.32, 0.74, 0, 92, "#c48d52", "#85592f", "#9d6c3c"),
    box(0.36, 0.76, 0.42, 0.5, 92, 262, "#2b4b45", "#173f36", "#0f2b25"),
    poly([iso(0.4, 0.5, 116), iso(0.72, 0.5, 116), iso(0.72, 0.5, 240), iso(0.4, 0.5, 240)], "#7fd1b4"),
  ].join("");
}

// ── C：組織図でつくる「A」 ──
function orgA(line = CREAM, top = AMBER) {
  const l = (x1, y1, x2, y2) =>
    `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${line}" stroke-width="58" stroke-linecap="butt"/>`;
  return [
    l(412, 216, 218, 618),
    l(412, 216, 606, 618),
    l(300, 462, 524, 462),
    rect(334, 138, 156, 156, top, 36),
    rect(140, 540, 156, 156, line, 36),
    rect(528, 540, 156, 156, line, 36),
  ].join("");
}

// ── D：ドット絵の社員 ──
const PERSON = [
  "................",
  "................",
  "....HHHHHHHH....",
  "...HHHHHHHHHH...",
  "...HHHHHHHHHH...",
  "...HHHHSSSHHH...",
  "...HSSSSSSSSH...",
  "...HSESSSSESH...",
  "...SSESSSSESS...",
  "....SSSSSSSS....",
  "....SSSMMSSS....",
  ".....SSSSSS.....",
  "....WWDSSDWW....",
  "..GGGWWTTWWGGG..",
  ".GGGGGWTTWGGGGG.",
  ".GGGGGGTTGGGGGG.",
];
function person() {
  const color = { H: "#3a2c26", S: "#f1c9a3", E: "#2a211d", M: "#c9805f", W: CREAM, D: "#d9a983", T: AMBER, G: GREEN };
  const px = 46;
  const x0 = 412 - 8 * px;
  const y0 = 824 - 16 * px;
  // 同じ色が続くところは1つの四角にまとめる（1つずつ描くと継ぎ目が見える）
  return Object.entries(color)
    .map(([key, fill]) => {
      let d = "";
      PERSON.forEach((row, y) => {
        for (const m of row.matchAll(new RegExp(`${key}+`, "g"))) {
          const below = [...m[0]].every((_, n) => PERSON[y + 1]?.[m.index + n] === key);
          d += `M${x0 + m.index * px} ${y0 + y * px}h${m[0].length * px}v${px + (below ? 2 : 0)}h${-m[0].length * px}z`;
        }
      });
      return `<path d="${d}" fill="${fill}"/>`;
    })
    .join("");
}

// ── 2回目：抽象的で、単純で、少し不規則な形 ──
const stroke = (d, w, color) =>
  `<path d="${d}" fill="none" stroke="${color}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
const dot = (x, y, r, color) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${color}"/>`;
const ABSTRACT = {
  // 長い線と短い線と点。「A」にも「人」にも見える
  e: stroke("M246 612 L404 226", 116, CREAM) + stroke("M478 424 L566 612", 116, CREAM) + dot(566, 246, 64, AMBER),
  // 大きな丸と、少しはみ出した小さな丸
  f: dot(380, 444, 226, CREAM) + dot(586, 250, 122, GREEN) + dot(586, 250, 90, AMBER),
  // 四角と丸と四分円のつみ木
  g:
    `<path d="M176 400 A224 224 0 0 1 400 176 V400 Z" fill="${CREAM}"/>` +
    dot(536, 288, 112, AMBER) +
    rect(176, 424, 224, 224, CREAM) +
    `<path d="M424 424 H648 A224 224 0 0 1 424 648 Z" fill="${CREAM}"/>`,
  // 開いた輪と、輪から外れた点
  h: stroke("M452 206 A222 222 0 1 0 622 386", 112, CREAM) + dot(600, 232, 70, AMBER),
};

const NOW = [103, 216, 328]
  .flatMap((x) => [154, 277].map((y) => rect((x * 824) / 512, (y * 824) / 512, 132, 132, CREAM)))
  .join("");
export const ICONS = {
  now: { name: "いま", bg: GREEN, art: NOW },
  a: { name: "A　オフィスビル", bg: GREEN, art: building() },
  b: { name: "B　斜め見下ろしのオフィス", bg: GREEN, art: room() },
  c: { name: "C　組織図でつくる「A」", bg: GREEN, art: orgA() },
  d: { name: "D　ドット絵の社員", bg: PALE, art: person() },
  e: { name: "E　線と点", bg: GREEN, art: ABSTRACT.e },
  f: { name: "F　丸と丸", bg: GREEN, art: ABSTRACT.f },
  g: { name: "G　つみ木", bg: GREEN, art: ABSTRACT.g },
  h: { name: "H　開いた輪", bg: GREEN, art: ABSTRACT.h },
};
/** 角丸の Mac 用（周りに余白）と、四角いスマホ用 */
const mac = (i) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><clipPath id="c"><rect width="824" height="824" rx="185"/></clipPath><g transform="translate(100 100)" clip-path="url(#c)"><rect width="824" height="824" fill="${i.bg}"/>${i.art}</g></svg>`;
const full = (i) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 824 824"><rect width="824" height="824" fill="${i.bg}"/>${i.art}</svg>`;

/** メニューバーの1色の形 */
const K = "#000";
const MENU = {
  a: building().replaceAll(CREAM, K).replaceAll(GREEN, "#fff").replaceAll(AMBER, "#fff"),
  b: `<g fill="none" stroke="#000" stroke-width="60" stroke-linejoin="round"><polygon points="412,110 702,255 702,580 412,725 122,580 122,255"/><polyline points="122,255 412,400 702,255"/><line x1="412" y1="400" x2="412" y2="725"/></g>`,
  c: orgA(K, K),
  d: `<rect x="262" y="110" width="300" height="300" fill="#000"/><polygon points="122,724 122,560 222,480 602,480 702,560 702,724" fill="#000"/>`,
};

for (const [k, art] of Object.entries(ABSTRACT))
  MENU[k] = art.replaceAll(CREAM, K).replaceAll(AMBER, K).replaceAll(GREEN, "#fff");

const img = (svg) => `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
for (const [k, i] of Object.entries(ICONS)) {
  writeFileSync(join(out, `${k}-mac.svg`), mac(i));
  writeFileSync(join(out, `${k}-full.svg`), full(i));
}
const card = (k) => {
  const i = ICONS[k];
  const dock = (bg, label) =>
    `<div class="strip" style="background:${bg}"><img src="${img(mac(i))}" width="64"><img src="${img(mac(i))}" width="32"><img src="${img(mac(i))}" width="16"></div><span class="cap">${label}</span>`;
  return `<section><h2>${i.name}</h2><img class="big" src="${img(mac(i))}">
    <div class="row"><div>${dock("#e8e6e1", "Mac（明るい背景）")}</div><div>${dock("#26282b", "Mac（暗い背景）")}</div></div>
    <div class="row"><div><div class="strip" style="background:#9fb3c8"><img src="${img(full(i))}" width="60" style="border-radius:14px"></div><span class="cap">スマホのホーム画面</span></div>
    <div><div class="strip" style="background:#f4f3f1">${MENU[k] ? `<img src="${img(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="60 60 704 704">${MENU[k]}</svg>`)}" width="18">` : ""}</div><span class="cap">メニューバー</span></div></div></section>`;
};
const html = `<!doctype html><meta charset="utf-8"><style>
 body{margin:0;padding:40px;background:#fff;font-family:"Hiragino Sans",sans-serif;color:#222}
 main{display:grid;grid-template-columns:repeat(${SHOW.length > 4 ? 3 : 2},520px);gap:40px}
 section{border:1px solid #ddd;border-radius:12px;padding:24px}
 h2{margin:0 0 8px;font-size:22px;font-weight:600}.big{width:300px;display:block;margin:0 auto}
 .row{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-top:16px}
 .strip{height:88px;border-radius:8px;display:flex;align-items:center;justify-content:center;gap:16px}
 .cap{display:block;margin-top:4px;font-size:13px;color:#666;text-align:center}</style><p style="display:flex;align-items:center;gap:16px;margin:0 0 24px;font-size:16px"><img src="${img(full(ICONS.now))}" width="64">いまのアイコン</p><main>${SHOW.map(card).join("")}</main>`;
writeFileSync(join(out, "sheet.html"), html);
writeFileSync(
  join(out, "main.cjs"),
  `const{app,BrowserWindow}=require("electron");app.setPath("userData",require("path").join(__dirname,"profile"));app.whenReady().then(()=>new BrowserWindow({show:false,width:${SHOW.length > 4 ? 1720 : 1160},height:1500,useContentSize:true}).loadFile("sheet.html"));`,
);
const exe = join(
  import.meta.dirname,
  "../../apps/desktop/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron",
);
const app = await electron.launch({ executablePath: exe, args: [join(out, "main.cjs")] });
const win = await app.firstWindow();
await win.waitForLoadState("load");
await win.locator("body").screenshot({ path: join(out, `icon-drafts-${SHOW.join("")}.png`) });
await app.close();

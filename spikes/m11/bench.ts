// M11①の技術検証：タブレット（iPad の Safari）で、本物のオフィスの描画（OfficeEngine）を動かし、
//   1. 部署3つ・社員31人／部署6つ・社員61人で、1秒あたりの描画回数と1回の描画の処理時間
//   2. 社員を1回のタップで選べるか（マウスを当てたときに名前の札が出る作りのままと、対策したとき）
//   3. 2本指での拡大・縮小（試作。ページ全体が拡大されないか）
//   4. 画面のキーボードを出したとき、画面に固定したパネルの入力欄が隠れるか（そのままと、合わせたとき）
// を確かめる。結果は serve.mjs に送り、spikes/m11/out/results.jsonl に残す。
import { type Appearance, type EmployeeState, generateLook, hashSeed, type Position } from "@aidc/shared";
import {
  type OfficeDept,
  OfficeEngine,
  type OfficeMessage,
  type OfficePerson,
} from "../../apps/web/src/office/engine.ts";
import "../../apps/web/src/styles.css";

// 試作のため、エンジンの内部（拡大率・移動・社員）にも触る
type Inner = {
  scale: number;
  panX: number;
  panY: number;
  drag: unknown;
  moved: boolean;
  viewTouched: boolean;
  selected: string | null;
  actors: Map<string, { hit: HTMLElement }>;
  people: OfficePerson[];
  zoomAt(s: number, x: number, y: number): void;
  applyView(): void;
  stopFollow(): void;
  update(dt: number): void;
  render(): void;
  placeOverlays(): void;
};

const send = (kind: string, detail: Record<string, unknown>) => {
  const body = JSON.stringify({ kind, at: new Date().toISOString(), view: view(), ...detail });
  void fetch("/result", { method: "POST", headers: { "content-type": "application/json" }, body }).catch(() => {});
};
const view = () => ({
  w: window.innerWidth,
  h: window.innerHeight,
  orient: window.innerWidth >= window.innerHeight ? "横" : "縦",
  people: state.people,
  condition: state.condition,
});

const state = {
  people: 31,
  messages: false,
  pinch: true,
  hoverFix: false,
  kbdFit: false,
  condition: "通常",
};

// ---------- 画面 ----------
const style = document.createElement("style");
style.textContent = `
  html, body { height: 100%; }
  #stage { position: fixed; inset: 0; }
  .bb { position: fixed; left: 8px; top: calc(8px + env(safe-area-inset-top)); z-index: 20; width: min(360px, calc(100vw - 16px));
    background: var(--surface); border: 1px solid var(--line-strong); border-radius: 8px; padding: 8px; font-size: 14px; }
  .bb.min > :not(.bb-head) { display: none; }
  .bb-head { display: flex; align-items: center; gap: 8px; }
  .bb-head b { font-weight: 600; flex: 1; }
  .bb-row { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
  .bb .btn { min-height: 44px; min-width: 44px; }
  .bb .btn.on { background: var(--accent-weak); border-color: var(--accent); color: var(--accent); }
  .bb-out { margin-top: 8px; color: var(--text-2); white-space: pre-wrap; font-size: 13px; line-height: 20px; }
  .bb select { min-height: 44px; border: 1px solid var(--line-strong); border-radius: 8px; background: var(--surface); padding: 0 8px; }
  .kb { position: fixed; right: 16px; bottom: 96px; width: min(360px, calc(100vw - 32px)); height: 50vh; z-index: 19;
    display: flex; flex-direction: column; background: var(--surface); border: 1px solid var(--line-strong); border-radius: 8px; }
  .kb[hidden] { display: none; }
  .kb-head { height: 44px; display: flex; align-items: center; padding: 0 12px; border-bottom: 1px solid var(--line); font-weight: 600; }
  .kb-body { flex: 1; padding: 12px; color: var(--text-2); font-size: 13px; overflow: auto; }
  .kb-foot { display: flex; gap: 8px; padding: 8px; border-top: 1px solid var(--line); }
  .kb-foot textarea { flex: 1; min-height: 44px; border: 1px solid var(--line-strong); border-radius: 8px; padding: 8px; font-size: 16px; resize: none; }
  html.fix-hover .of-hit:hover .of-tag { display: none; }
  @media (hover: hover) { html.fix-hover .of-hit:hover .of-tag { display: block; } }
`;
document.head.append(style);

const stage = document.createElement("div");
stage.id = "stage";
const vp = document.createElement("div");
vp.className = "of-viewport";
stage.append(vp);
document.body.append(stage);

const bar = document.createElement("div");
bar.className = "bb";
bar.innerHTML = `
  <div class="bb-head"><b>M11 オフィスの試験</b><span data-k="fps"></span><button type="button" class="btn" data-a="min">たたむ</button></div>
  <div class="bb-row">
    <button type="button" class="btn" data-a="p31">31人</button>
    <button type="button" class="btn" data-a="p61">61人</button>
    <button type="button" class="btn" data-a="fit">全体</button>
    <select data-k="cond" aria-label="条件"><option>通常</option><option>低電力モード</option></select>
  </div>
  <div class="bb-row">
    <button type="button" class="btn primary" data-a="rec">10秒の記録</button>
    <button type="button" class="btn" data-a="rec5">5分の記録</button>
  </div>
  <div class="bb-row">
    <button type="button" class="btn" data-a="msg">Messageを流す</button>
    <button type="button" class="btn" data-a="pinch">2本指の試作</button>
    <button type="button" class="btn" data-a="hover">タップの対策</button>
    <button type="button" class="btn" data-a="kbd">入力欄の試験</button>
  </div>
  <div class="bb-out" data-k="out"></div>`;
document.body.append(bar);
const $ = <T extends HTMLElement>(sel: string) => bar.querySelector(sel) as T;
const out = $<HTMLDivElement>('[data-k="out"]');
const lines: string[] = [];
const say = (s: string) => {
  lines.unshift(s);
  lines.length = Math.min(lines.length, 6);
  out.textContent = lines.join("\n");
};

// ---------- オフィス ----------
let onSelect: (id: string | null) => void = () => {};
const engine = new OfficeEngine(vp, {
  onSelect: (id) => onSelect(id),
  onRoom: () => say("部署の札を押した（本体では Message の部屋を開く）"),
  onArea: (k) => say(`${k === "hr" ? "人事の窓口" : "資料室"}を押した`),
  visible: () => ({ w: stage.clientWidth, h: stage.clientHeight }),
});
const inner = engine as unknown as Inner;
engine.start();

const STATES: EmployeeState[] = ["作業中", "レビュー中", "担当なし", "作業待ち", "作業中", "レビュー待ち"];
const look = (id: string): Appearance => generateLook({}, hashSeed(id));
let rooms = new Map<string, OfficeMessage[]>();
function setPeople(total: number) {
  const nDept = total > 40 ? 6 : 3;
  const per = Math.floor((total - 1) / nDept);
  const depts: OfficeDept[] = Array.from({ length: nDept }, (_, i) => ({
    id: `d${i}`,
    name: `${["企画", "開発", "営業", "広報", "経理", "総務"][i]}部`,
    status: "ステップ2/4・作業中",
  }));
  const people: OfficePerson[] = [];
  let k = 0;
  for (const d of depts)
    for (let j = 0; j < per; j++, k++) {
      const position: Position = j === 0 ? "manager" : "member";
      people.push({
        id: `p${k}`,
        name: `社員${k + 1}`,
        handle: `u${k + 1}`,
        position,
        role: position === "manager" ? "部長" : "メンバー",
        departmentId: d.id,
        state: STATES[k % STATES.length] as EmployeeState,
        look: look(`p${k}`),
      });
    }
  people.push({
    id: "ceo",
    name: "CEO",
    handle: "ceo",
    position: "ceo",
    role: "CEO",
    departmentId: null,
    state: "担当なし",
    look: look("ceo"),
  });
  engine.setData(depts, people);
  rooms = new Map(depts.map((d) => [d.id, []]));
  for (const d of depts) engine.setMessages(d.id, []);
  state.people = people.length;
  inner.viewTouched = false;
  engine.fit();
  mark();
  say(`部署${nDept}つ・社員${people.length}人にした`);
}

// Message を毎秒流す（部長→メンバーの依頼、メンバー→部長の報告）
let msgN = 0;
setInterval(() => {
  if (!state.messages) return;
  const ids = [...rooms.keys()];
  const d = ids[msgN % ids.length] as string;
  const team = inner.people.filter((p) => p.departmentId === d);
  const boss = team.find((p) => p.position === "manager");
  const mem = team.filter((p) => p.position === "member")[msgN % Math.max(1, team.length - 1)];
  if (!boss || !mem) return;
  const report = msgN % 2 === 1;
  const m: OfficeMessage = {
    id: `m${msgN++}`,
    senderId: report ? mem.id : boss.id,
    kind: report ? "report" : "request",
    body: report ? `@${boss.handle} できました。確認をお願いします` : `@${mem.handle} 次のステップをお願いします`,
    mentions: [report ? boss.id : mem.id],
  };
  const list = rooms.get(d) ?? [];
  list.push(m);
  engine.setMessages(d, list);
}, 1000);

// ---------- 表示の速さ ----------
// 1回の描画の処理時間（update・render・placeOverlays）を測る
const cost = { update: 0, render: 0, placeOverlays: 0, frames: 0 };
for (const m of ["update", "render", "placeOverlays"] as const) {
  const orig = inner[m].bind(engine) as (...a: unknown[]) => void;
  (inner as unknown as Record<string, unknown>)[m] = (...a: unknown[]) => {
    const t = performance.now();
    orig(...a);
    cost[m] += performance.now() - t;
    if (m === "render") cost.frames++;
  };
}
const gaps: number[] = [];
let lastT = performance.now();
const tick = (now: number) => {
  gaps.push(now - lastT);
  if (gaps.length > 20000) gaps.splice(0, 10000);
  lastT = now;
  requestAnimationFrame(tick);
};
requestAnimationFrame(tick);
let markAt = 0;
const mark = () => {
  markAt = gaps.length;
  cost.update = cost.render = cost.placeOverlays = cost.frames = 0;
};
const summary = () => {
  const g = gaps.slice(markAt).sort((a, b) => a - b);
  const n = g.length || 1;
  const f = cost.frames || 1;
  return {
    fps: Math.round((g.length * 1000) / (g.reduce((a, b) => a + b, 0) || 1)),
    p95: Math.round((g[Math.floor(n * 0.95)] ?? 0) * 10) / 10,
    max: Math.round((g.at(-1) ?? 0) * 10) / 10,
    ms: {
      update: Math.round((cost.update / f) * 100) / 100,
      render: Math.round((cost.render / f) * 100) / 100,
      overlays: Math.round((cost.placeOverlays / f) * 100) / 100,
    },
    scale: Math.round(inner.scale * 100) / 100,
    messages: state.messages,
  };
};
const fpsEl = $<HTMLSpanElement>('[data-k="fps"]');
setInterval(() => {
  fpsEl.textContent = `${engine.fps} 回/秒`;
}, 500);

let recording = false;
async function record(seconds: number) {
  if (recording) return;
  recording = true;
  const series: { s: number; fps: number }[] = [];
  mark();
  const t0 = Date.now();
  say(`${seconds}秒の記録を始めた（画面に触らずに待ってください）`);
  if (seconds > 10) {
    await new Promise<void>((ok) => {
      const t = setInterval(() => {
        const s = Math.round((Date.now() - t0) / 1000);
        series.push({ s, fps: engine.fps });
        say(`5分の記録：${s}秒 ${engine.fps}回/秒`);
        if (s >= seconds) {
          clearInterval(t);
          ok();
        }
      }, 10_000);
    });
  } else await new Promise((ok) => setTimeout(ok, seconds * 1000));
  const r = summary();
  send(seconds > 10 ? "heat" : "fps", { seconds, ...r, series });
  say(`記録した：${r.fps}回/秒（95%点 ${r.p95}ms）処理 描画${r.ms.render}ms・札${r.ms.overlays}ms 拡大率${r.scale}`);
  recording = false;
}

// ---------- 1回のタップで選べるか ----------
const taps = { ok: 0, ng: 0 };
let pendingTap: { id: string; t: number } | null = null;
onSelect = (id) => {
  if (id && pendingTap && pendingTap.id === id) {
    taps.ok++;
    send("tap", { ok: true, hoverFix: state.hoverFix, ms: Math.round(performance.now() - pendingTap.t) });
    pendingTap = null;
    say(`1回で選べた（選べた${taps.ok}・選べなかった${taps.ng}）`);
  }
};
document.addEventListener(
  "pointerup",
  (e) => {
    if (e.pointerType === "mouse") return;
    const hit = (e.target as HTMLElement).closest(".of-hit:not(.of-area)");
    if (!hit) return;
    const id = [...inner.actors].find(([, a]) => a.hit === hit)?.[0];
    if (!id || inner.selected === id) return;
    const tap = { id, t: performance.now() };
    pendingTap = tap;
    setTimeout(() => {
      if (pendingTap !== tap) return;
      pendingTap = null;
      taps.ng++;
      send("tap", { ok: false, hoverFix: state.hoverFix });
      say(`選べなかった（選べた${taps.ok}・選べなかった${taps.ng}）。もう一度押してみてください`);
    }, 800);
  },
  true,
);

// ---------- 2本指の拡大・縮小（試作） ----------
const fingers = new Map<number, { x: number; y: number }>();
let pinch: { d: number; s: number; mx: number; my: number; s0: number } | null = null;
const dist = () => {
  const [a, b] = [...fingers.values()];
  return a && b ? { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 } : null;
};
stage.addEventListener(
  "pointerdown",
  (e) => {
    if (e.pointerType !== "touch" || !state.pinch) return;
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.size === 2) {
      e.stopPropagation();
      inner.drag = null;
      vp.classList.remove("panning");
      const m = dist();
      if (m) pinch = { d: m.d, s: inner.scale, mx: m.mx, my: m.my, s0: inner.scale };
    }
  },
  true,
);
stage.addEventListener(
  "pointermove",
  (e) => {
    if (!fingers.has(e.pointerId)) return;
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!pinch) return;
    e.stopPropagation();
    const m = dist();
    if (!m || pinch.d < 1) return;
    const r = vp.getBoundingClientRect();
    inner.zoomAt(pinch.s * (m.d / pinch.d), m.mx - r.left, m.my - r.top);
    inner.panX += m.mx - pinch.mx;
    inner.panY += m.my - pinch.my;
    inner.applyView();
    pinch.mx = m.mx;
    pinch.my = m.my;
    pinch.s = inner.scale;
    pinch.d = m.d;
  },
  true,
);
const lift = (e: PointerEvent) => {
  if (!fingers.delete(e.pointerId)) return;
  if (pinch && fingers.size < 2) {
    e.stopPropagation();
    inner.moved = true;
    send("pinch", {
      from: Math.round(pinch.s0 * 100) / 100,
      to: Math.round(inner.scale * 100) / 100,
      pageScale: window.visualViewport?.scale ?? 1,
    });
    say(
      `2本指で拡大率 ${pinch.s0.toFixed(2)} → ${inner.scale.toFixed(2)}（ページの拡大 ${window.visualViewport?.scale ?? 1}）`,
    );
    pinch = null;
  }
};
stage.addEventListener("pointerup", lift, true);
stage.addEventListener("pointercancel", lift, true);
// ページ全体が拡大されたら記録する（本来は touch-action: none で起きないはず）
window.visualViewport?.addEventListener("resize", () => {
  const s = window.visualViewport?.scale ?? 1;
  if (Math.abs(s - 1) > 0.01) {
    send("page-zoom", { scale: s });
    say(`ページ全体が拡大された（${s.toFixed(2)}倍）`);
  }
});

// ---------- 画面のキーボードと、画面に固定したパネル ----------
const kb = document.createElement("div");
kb.className = "kb";
kb.hidden = true;
kb.innerHTML = `
  <div class="kb-head">Message に見立てたパネル</div>
  <div class="kb-body" data-k="kbout">下の入力欄を押して、画面のキーボードを出してください。入力欄が見えているかを自動で判定して記録します。</div>
  <div class="kb-foot"><textarea rows="1" aria-label="入力欄"></textarea><button type="button" class="btn primary">送信</button></div>`;
document.body.append(kb);
const ta = kb.querySelector("textarea") as HTMLTextAreaElement;
const kbOut = kb.querySelector('[data-k="kbout"]') as HTMLDivElement;
const fitPanel = () => {
  const vv = window.visualViewport;
  if (!state.kbdFit || !vv) {
    kb.style.top = kb.style.height = "";
    kb.style.bottom = "";
    return;
  }
  const h = Math.min(window.innerHeight * 0.5, vv.height - 16);
  kb.style.height = `${h}px`;
  kb.style.bottom = "auto";
  kb.style.top = `${vv.offsetTop + vv.height - h - 8}px`;
};
let measureT: ReturnType<typeof setTimeout> | undefined;
const measure = (why: string) => {
  clearTimeout(measureT);
  measureT = setTimeout(() => {
    if (document.activeElement !== ta) return;
    const vv = window.visualViewport;
    const r = ta.getBoundingClientRect();
    const top = vv?.offsetTop ?? 0;
    const bottom = top + (vv?.height ?? window.innerHeight);
    const hidden = r.bottom > bottom + 1 || r.top < top - 1;
    const d = {
      fit: state.kbdFit,
      why,
      innerH: window.innerHeight,
      vvH: Math.round(vv?.height ?? 0),
      vvTop: Math.round(top),
      inputTop: Math.round(r.top),
      inputBottom: Math.round(r.bottom),
      scrollY: Math.round(window.scrollY),
      hidden,
    };
    send("keyboard", d);
    kbOut.textContent = `${hidden ? "入力欄が隠れている" : "入力欄は見えている"}（自動の判定）。見えている高さ ${d.vvH}px、入力欄の下端 ${d.inputBottom}px、合わせる：${state.kbdFit ? "入" : "切"}`;
  }, 700);
};
ta.addEventListener("focus", () => measure("focus"));
window.visualViewport?.addEventListener("resize", () => {
  fitPanel();
  measure("resize");
});
window.visualViewport?.addEventListener("scroll", () => {
  fitPanel();
  measure("scroll");
});

// ---------- 操作 ----------
const toggle = (a: string, on: boolean) => $(`[data-a="${a}"]`).classList.toggle("on", on);
bar.addEventListener("click", (e) => {
  const a = (e.target as HTMLElement).closest<HTMLElement>("[data-a]")?.dataset.a;
  if (a === "min") bar.classList.toggle("min");
  if (a === "p31") setPeople(31);
  if (a === "p61") setPeople(61);
  if (a === "fit") {
    inner.viewTouched = false;
    engine.select(null);
    engine.fit();
  }
  if (a === "rec") void record(10);
  if (a === "rec5") void record(300);
  if (a === "msg") {
    state.messages = !state.messages;
    toggle("msg", state.messages);
  }
  if (a === "pinch") {
    state.pinch = !state.pinch;
    toggle("pinch", state.pinch);
  }
  if (a === "hover") {
    state.hoverFix = !state.hoverFix;
    toggle("hover", state.hoverFix);
    document.documentElement.classList.toggle("fix-hover", state.hoverFix);
    say(`タップの対策：${state.hoverFix ? "入（名前の札はマウスのある端末でだけ出す）" : "切（いまの作り）"}`);
  }
  if (a === "kbd") {
    kb.hidden = !kb.hidden;
    toggle("kbd", !kb.hidden);
    if (!kb.hidden && kb.dataset.fitBtn !== "1") {
      kb.dataset.fitBtn = "1";
      const b = document.createElement("button");
      b.type = "button";
      b.className = "btn";
      b.textContent = "キーボードに合わせる";
      b.addEventListener("click", () => {
        state.kbdFit = !state.kbdFit;
        b.classList.toggle("on", state.kbdFit);
        fitPanel();
      });
      kb.querySelector(".kb-head")?.append(b);
      (kb.querySelector(".kb-head") as HTMLElement).style.justifyContent = "space-between";
    }
  }
});
$<HTMLSelectElement>('[data-k="cond"]').addEventListener("change", (e) => {
  state.condition = (e.target as HTMLSelectElement).value;
});
window.addEventListener("resize", () => {
  if (!inner.selected) {
    inner.viewTouched = false;
    engine.fit();
  }
});

toggle("pinch", state.pinch);
setPeople(31);
send("device", {
  ua: navigator.userAgent,
  maxTouchPoints: navigator.maxTouchPoints,
  dpr: window.devicePixelRatio,
  screen: { w: screen.width, h: screen.height },
  hover: matchMedia("(hover: hover)").matches,
  coarse: matchMedia("(pointer: coarse)").matches,
  standalone: matchMedia("(display-mode: standalone)").matches,
});

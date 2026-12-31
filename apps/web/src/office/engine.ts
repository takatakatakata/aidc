import {
  type Appearance,
  type EmployeeState,
  headroom,
  OFFICE_HEADROOM,
  OFFICE_PAD,
  OFFICE_SPRITE_H,
  OFFICE_SPRITE_W,
  type OfficeAct,
  type OfficePose,
  officeSpritePixels,
  type Position,
  roomCount,
  seatColumns,
} from "@aidc/shared";
import { type Box, placeBubbles, type Shift } from "./bubble.ts";
import {
  areaShape,
  BY,
  buildLayout,
  deskAt,
  findPath,
  isoOf,
  K,
  type Layout,
  type Pt,
  type Slot,
  TH,
  TW,
  WH0,
} from "./layout.ts";
import {
  behaviorOf,
  CELEBRATE_SECONDS,
  CHAT_GAP,
  type ChatKind,
  canChat,
  chatBeats,
  chatKind,
  isVisit,
  type MotionHow,
  messageMotion,
  PASS_CHANCE,
  queueStep,
  showsWorking,
} from "./motion.ts";
import { Painter, type PaintLayer, toRgb } from "./paint.ts";
import { type PickTarget, pickNearest, pinchView } from "./pick.ts";

// オフィスの再生：社員の動き（状態ごとの行動、Messageのやり取り）を決めて Canvas に描き、
// 名前の札・吹き出し・押せる場所を画面部品で重ねる。表示位置（移動・拡大・追いかける）もここで扱う。
// 画面のモック（aidc-ui-mock.html）の動きを移したもの。

export interface OfficePerson {
  id: string;
  name: string;
  handle: string;
  position: Position;
  /** 表示する役割（メンバーは役割、それ以外は役職） */
  role: string;
  departmentId: string | null;
  /** 席の番号（メンバーだけ） */
  seat: number | null;
  state: EmployeeState;
  look: Appearance;
}

export interface OfficeDept {
  id: string;
  name: string;
  /** 部屋の札に添える状況（例：「ステップ2/4」「待機中」） */
  status: string;
  /** メンバーの人数（部長を除く）。席の列の数と部屋の幅を決める（M14） */
  members: number;
  /** 部屋の番号（左から0） */
  room: number;
}

/** オフィスの動きにする Message の投稿 */
export interface OfficeMessage {
  id: string;
  senderId: string;
  kind: string;
  body: string;
  mentions: string[];
  /** celebrate：プロジェクトの完了の労い（メンバーが万歳する） */
  tag?: string;
}

export interface OfficeHooks {
  /** 社員を選んだ・選ぶのをやめた */
  onSelect(id: string | null): void;
  /** 部署の部屋の札を押した */
  onRoom(departmentId: string): void;
  /** オフィス上の物（人事の窓口・資料室）を押した */
  onArea(kind: "hr" | "library"): void;
  /** オフィスを見せる範囲（Messageとツールバーにかからない範囲） */
  visible(): { w: number; h: number };
}

type Face = { back: boolean; side: 1 | -1 };
type Step = {
  go?: Pt;
  act?: OfficeAct;
  back?: boolean;
  side?: 1 | -1;
  dur?: number;
  until?: () => boolean;
  doing?: string;
  say?: string;
  sayDur?: number;
  kind?: BubbleKind;
  sit?: boolean;
  hide?: boolean;
  show?: boolean;
  call?: () => void;
};
type BubbleKind = "face" | "msg" | "st";

export interface Actor {
  p: OfficePerson;
  desk: Slot | null;
  state: EmployeeState;
  pos: Pt;
  sitting: boolean;
  sitAt: Slot | null;
  hidden: boolean;
  face: Face;
  act: OfficeAct;
  plan: Step[];
  cur: Step | null;
  path: Pt[];
  t: number;
  lock: boolean;
  phase: number;
  idleIdx: number;
  walkDist: number;
  bubble: { text: string; kind: BubbleKind; start: number; until: number; wrap?: boolean } | null;
  /** 吹き出しを本来の場所からどれだけずらしたか（出ている間はなるべく動かさない） */
  bubShift: Shift | null;
  /** 手の空いた社員どうしで笑い合っているときの相手 */
  chat: Chat | null;
  doing: string;
  alertUntil: number;
  screen: { x: number; top: number; hit: { x: number; y: number; w: number; h: number } } | null;
  nm: HTMLDivElement;
  bub: HTMLDivElement;
  hit: HTMLButtonElement;
}

/** 笑い合っている二人（a が声をかけた側） */
interface Chat {
  a: Actor;
  b: Actor;
  room: number;
}

const WORK: EmployeeState[] = ["作業中"];
const READ: EmployeeState[] = ["レビュー中"];
const WAITING: EmployeeState[] = ["レビュー待ち", "承認待ち", "確認待ち"];
/** 状態名を吹き出しで示す状態 */
const SHOW_STATE: EmployeeState[] = ["対応待ち", "停止中"];
const ROLE_LINE: Record<Position, string> = {
  ceo: "#b39ddb",
  advisor: "#9cc0e0",
  manager: "#8fbf8c",
  member: "#cdb994",
};
const ROLE_RING: Record<Position, string> = {
  ceo: "#9c84cf",
  advisor: "#6fa3d6",
  manager: "#5fa463",
  member: "#fbf5ea",
};
const ROLE_BG: Record<Position, string> = {
  ceo: "#e9e1f4",
  advisor: "#dde7f4",
  manager: "#dbecdf",
  member: "#ebe6dc",
};
const PLANE = ["X.......", "XXX.....", "XXXXX...", "XXXXXXXX", "..XXXX..", "...XX..."];
const MAIL =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="3.5" width="12" height="9" rx="1.5"/><path d="M2.5 4.5 8 9l5.5-4.5"/></svg>';
const ZOOM_MIN = 0.3;
const ZOOM_MAX = 8;

const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const esc = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);

export class OfficeEngine {
  protected L: Layout;
  private painter: Painter;
  private bg: HTMLCanvasElement;
  private light: PaintLayer | null;
  private propLayers: { k: number; L: PaintLayer | null; slot?: Slot }[] = [];
  private layoutKey = "";
  /** 配置を組み直した直後（社員を新しい席にそのまま置く） */
  protected relaid = false;
  private readonly cv: HTMLCanvasElement;
  protected readonly gx: CanvasRenderingContext2D;
  protected readonly office: HTMLDivElement;
  private readonly lyName: HTMLDivElement;
  private readonly lyBub: HTMLDivElement;
  protected plaqueEls = new Map<string, HTMLElement>();
  private areaEls: { el: HTMLButtonElement; r: { x: number; y: number; w: number; h: number } }[] = [];
  protected depts: OfficeDept[] = [];
  protected people: OfficePerson[] = [];
  protected readonly actors = new Map<string, Actor>();
  private readonly spriteCache = new Map<string, HTMLCanvasElement>();
  private T = 0;
  private raf = 0;
  private last = 0;
  protected hovered: string | null = null;
  protected selected: string | null = null;
  private popEl: HTMLElement | null = null;
  private names: "always" | "hover" = "always";
  protected motion = true;
  /** OSで動きを減らす設定をしているか（していれば、設定によらず止める） */
  protected readonly reduced: boolean;
  /** 対応待ち・停止中を吹き出しで示すか（設定 › 表示） */
  private bubbles = true;
  /** 部署の札に進み具合を添えるか */
  private plate: "status" | "name" = "status";
  /** 最初に開くエリア（部署の id。なければ全体） */
  private startArea: string | null = null;
  // 表示位置と拡大率
  protected scale = 1;
  protected panX = 0;
  protected panY = 0;
  protected viewTouched = false;
  private cam: { s: number; x: number; y: number } | null = null;
  private savedView: { s: number; x: number; y: number } | null = null;
  private drag: { x: number; y: number; px: number; py: number; moved: boolean } | null = null;
  // Messageのやり取り
  private readonly seen = new Map<string, Set<string>>();
  private readonly given = new Set<string>();
  protected readonly queue: {
    from: string;
    to: string;
    how: MotionHow;
    text: string;
    cheer: boolean;
    crowd: string[];
    at: number;
  }[] = [];
  protected readonly planes: { to: Actor; t0: number; dur: number; start: Pt; cb?: () => void }[] = [];
  protected readonly busySpots = new Map<string, Actor>();
  /** 部屋ごとに、次に笑い合う組を始めてよい時刻 */
  private readonly chatNext = new Map<number, number>();
  /** 笑い合う組を探す間隔の計り */
  private chatClock = 0;
  /** 近くにいて、立ち止まるかをすでに決めた二人（離れたら消す） */
  private readonly passed = new Set<string>();
  /** 1秒あたりの描画回数（表示速度の測定に使う） */
  fps = 0;
  private fpsAcc = { n: 0, t: 0 };

  constructor(
    protected readonly vp: HTMLElement,
    protected readonly hooks: OfficeHooks,
  ) {
    this.office = document.createElement("div");
    this.office.className = "of-office";
    this.cv = document.createElement("canvas");
    this.cv.className = "of-canvas";
    this.cv.setAttribute("role", "img");
    this.cv.setAttribute("aria-label", "オフィス。部署ごとの部屋と社員の配置");
    const gx = this.cv.getContext("2d");
    if (!gx) throw new Error("Canvasを使えません");
    this.gx = gx;
    this.lyName = document.createElement("div");
    this.lyName.className = "of-ly of-ly-name";
    this.lyBub = document.createElement("div");
    this.lyBub.className = "of-ly of-ly-bub";
    this.office.append(this.cv, this.lyName, this.lyBub);
    vp.prepend(this.office);
    this.L = buildLayout([]);
    this.painter = new Painter(this.L);
    this.bg = this.painter.background();
    this.light = this.painter.light();
    this.rebuild([]);
    this.reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.motion = !this.reduced;
    vp.addEventListener("wheel", this.onWheel, { passive: false });
    vp.addEventListener("pointerdown", this.onDown);
    vp.addEventListener("pointermove", this.onMove);
    vp.addEventListener("pointerup", this.onUp);
    vp.addEventListener("pointercancel", this.onUp);
    vp.addEventListener("click", this.onClickCapture, true);
    vp.addEventListener("click", this.onBlankClick);
    window.addEventListener("resize", this.onResize);
  }

  start() {
    this.last = performance.now();
    this.fit();
    const frame = (now: number) => {
      this.raf = requestAnimationFrame(frame);
      const raw = now - this.last;
      const dt = Math.min(0.05, raw / 1000);
      this.last = now;
      this.fpsAcc.n++;
      this.fpsAcc.t += raw;
      if (this.fpsAcc.t >= 1000) {
        this.fps = Math.round((this.fpsAcc.n * 1000) / this.fpsAcc.t);
        this.fpsAcc = { n: 0, t: 0 };
      }
      this.update(dt);
      this.camTick(dt);
      this.render();
      this.placeOverlays();
    };
    this.raf = requestAnimationFrame(frame);
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.vp.removeEventListener("wheel", this.onWheel);
    this.vp.removeEventListener("pointerdown", this.onDown);
    this.vp.removeEventListener("pointermove", this.onMove);
    this.vp.removeEventListener("pointerup", this.onUp);
    this.vp.removeEventListener("pointercancel", this.onUp);
    this.vp.removeEventListener("click", this.onClickCapture, true);
    this.vp.removeEventListener("click", this.onBlankClick);
    window.removeEventListener("resize", this.onResize);
    this.office.remove();
  }

  // ---------- 外からの入力 ----------

  setOptions(o: {
    names?: "always" | "hover";
    motion?: boolean;
    bubbles?: boolean;
    plate?: "status" | "name";
    start?: string | null;
  }) {
    if (o.names) this.names = o.names;
    if (o.bubbles !== undefined) this.bubbles = o.bubbles;
    if (o.plate && o.plate !== this.plate) {
      this.plate = o.plate;
      this.updatePlaques();
    }
    if (o.start !== undefined && o.start !== this.startArea) {
      this.startArea = o.start;
      if (!this.viewTouched && !this.selected) this.fit();
    }
    const motion = o.motion === undefined ? undefined : o.motion && !this.reduced;
    if (motion !== undefined && motion !== this.motion) {
      this.motion = motion;
      this.planes.length = 0;
      for (const a of this.actors.values()) {
        a.lock = false;
        this.resetPlan(a);
        if (!this.motion) this.settle(a);
      }
    }
  }

  /** 部署と社員を渡す（変わったところだけ動きを組み直す） */
  setData(depts: OfficeDept[], people: OfficePerson[]) {
    // 部屋を入れ替えたら、または席の列の数が変わったら（メンバーが10人・13人を超えた・下回った）部屋の幅が変わるため作り直す
    const key = [
      this.roomTotal(depts),
      ...depts.map((d) => `${d.room}:${d.id}:${d.name}:${seatColumns(d.members)}`),
    ].join("|");
    this.depts = depts;
    if (key !== this.layoutKey) {
      this.layoutKey = key;
      this.rebuild(depts);
    }
    this.people = people;
    this.syncPeople();
    this.updatePlaques();
  }

  /** 部署の部屋の Message を渡す。最初の1回はこれまでの投稿として覚えるだけ。新しい投稿をオフィスの動きにする */
  setMessages(departmentId: string, messages: OfficeMessage[]) {
    let seen = this.seen.get(departmentId);
    const first = !seen;
    if (!seen) {
      seen = new Set();
      this.seen.set(departmentId, seen);
    }
    for (const m of messages) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      const to = m.mentions[0];
      if (first) {
        if (to && (m.kind === "request" || m.kind === "review")) this.given.add(to);
        continue;
      }
      this.queueMessage(m);
    }
  }

  /** 社員を選ぶ（寄って追いかける）。null で全体に戻る */
  select(id: string | null) {
    if (id === this.selected) return;
    if (id) {
      if (!this.selected) this.savedView = { s: this.scale, x: this.panX, y: this.panY };
      this.selected = id;
    } else {
      this.selected = null;
      this.cam = this.savedView ? { ...this.savedView } : null;
      this.savedView = null;
    }
    this.hooks.onSelect(this.selected);
  }

  /** 選んだ社員の詳細を置く要素（位置は毎回ここで決める） */
  setPopElement(el: HTMLElement | null) {
    this.popEl = el;
  }

  /** 選んだ社員のいまの行動 */
  doingOf(id: string): string {
    const a = this.actors.get(id);
    if (!a) return "—";
    return a.hidden ? "席を外している" : a.doing || "—";
  }

  // ---------- 配置 ----------

  protected rebuild(depts: OfficeDept[]) {
    const rooms = Array.from({ length: this.roomTotal(depts) }, (_, r) => {
      const d = depts.find((x) => x.room === r);
      return d ? { id: d.id, name: d.name, cols: seatColumns(d.members) } : null;
    });
    this.L = buildLayout(rooms);
    this.painter = new Painter(this.L);
    this.bg = this.painter.background();
    this.light = this.painter.light();
    this.propLayers = this.L.props.map((p) => ({
      k: p.k,
      L: this.painter.prop(p),
      slot: p.kind === "desk" ? p.slot : undefined,
    }));
    this.cv.width = this.L.W;
    this.cv.height = this.L.H;
    // 部屋の札
    for (const el of this.plaqueEls.values()) el.remove();
    this.plaqueEls.clear();
    for (const pq of this.L.plaques) {
      const el = document.createElement(pq.deptId ? "button" : "div");
      el.className = pq.deptId ? "of-plaque" : "of-plaque static";
      if (pq.deptId) {
        const id = pq.deptId;
        (el as HTMLButtonElement).type = "button";
        el.title = `${pq.label}の部屋をMessageで開く`;
        el.addEventListener("click", (e) => {
          e.stopPropagation();
          this.hooks.onRoom(id);
        });
      }
      this.office.append(el);
      this.plaqueEls.set(pq.key, el);
    }
    // オフィス上の物
    for (const a of this.areaEls) a.el.remove();
    this.areaEls = [];
    for (const area of this.L.areas) {
      const kind = area.kind;
      // 押せる範囲は部屋の形（床と奥の家具の高さ）。範囲を囲む長方形の部品を、その形で切り抜く
      const poly = areaShape(this.L, area);
      const xs = poly.map((p) => p[0]);
      const ys = poly.map((p) => p[1]);
      const r = { x: Math.min(...xs), y: Math.min(...ys), w: 0, h: 0 };
      r.w = Math.max(...xs) - r.x;
      r.h = Math.max(...ys) - r.y;
      const rel = poly.map(([x, y]) => [x - r.x, y - r.y] as const);
      const el = document.createElement("button");
      el.type = "button";
      el.className = "of-hit of-area";
      el.style.clipPath = `polygon(${rel.map(([x, y]) => `${((x / r.w) * 100).toFixed(3)}% ${((y / r.h) * 100).toFixed(3)}%`).join(", ")})`;
      const label = kind === "hr" ? "人事の窓口（人事を開く）" : "資料室を開く";
      el.setAttribute("aria-label", label);
      el.innerHTML =
        `<svg class="of-area-shape" viewBox="0 0 ${r.w} ${r.h}" preserveAspectRatio="none" aria-hidden="true">` +
        `<polygon points="${rel.map(([x, y]) => `${x},${y}`).join(" ")}"/></svg><span class="of-tag">${label}</span>`;
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        this.hooks.onArea(kind);
      });
      this.office.append(el);
      this.areaEls.push({ el, r });
    }
    // 席が変わるので、社員を新しい席にそのまま置き直す（入口から歩かせると全員が重なる）
    for (const a of this.actors.values()) {
      a.desk = null;
      a.sitAt = null;
      a.sitting = false;
      a.lock = false;
      this.resetPlan(a);
    }
    this.queue.length = 0;
    this.planes.length = 0;
    this.relaid = true;
    this.busySpots.clear();
    if (!this.viewTouched) this.fit();
    else this.applyView();
  }

  protected updatePlaques() {
    for (const pq of this.L.plaques) {
      const el = this.plaqueEls.get(pq.key);
      if (!el) continue;
      const d = pq.deptId ? this.depts.find((x) => x.id === pq.deptId) : undefined;
      const html = d
        ? `<b>${esc(d.name)}</b>${d.status && this.plate === "status" ? `<span>${esc(d.status)}</span>` : ""}`
        : `<b>${esc(pq.label)}</b>`;
      if (el.innerHTML !== html) el.innerHTML = html;
    }
  }

  /** 部署の部屋の数（空き部屋を含む） */
  protected roomTotal(depts: OfficeDept[]) {
    return roomCount(depts.map((d) => d.room));
  }

  /** 社員の席（部長は部長の席、メンバーは保存した席の番号の席） */
  private deskOf(p: OfficePerson): Slot | null {
    if (p.position === "ceo") return this.L.ceoSlot;
    if (p.position === "advisor") return this.L.advSlot;
    const room = this.L.deptRooms.find((r) => r.deptId && r.deptId === p.departmentId);
    if (!room) return null;
    if (p.position === "manager") return room.boss;
    return p.seat === null ? null : deskAt(room, p.seat);
  }

  private syncPeople() {
    const ids = new Set(this.people.map((p) => p.id));
    for (const p of this.people) {
      let a = this.actors.get(p.id);
      const desk = this.deskOf(p);
      if (!a) {
        a = this.newActor(p, desk);
        this.actors.set(p.id, a);
        continue;
      }
      const lookChanged = a.p.look !== p.look;
      a.p = p;
      if (lookChanged) a.hit.dataset.l = "";
      if (this.relaid) {
        a.desk = desk;
        a.state = p.state;
        this.settle(a);
      } else if (a.desk !== desk || a.state !== p.state) {
        a.desk = desk;
        a.state = p.state;
        if (!a.lock) this.resetPlan(a);
        if (!this.motion) this.settle(a);
      }
    }
    this.relaid = false;
    for (const [id, a] of this.actors) {
      if (ids.has(id)) continue;
      a.nm.remove();
      a.bub.remove();
      a.hit.remove();
      this.actors.delete(id);
      if (this.hovered === id) this.hovered = null;
      if (this.selected === id) this.select(null);
    }
  }

  private newActor(p: OfficePerson, desk: Slot | null): Actor {
    const i = this.actors.size;
    const nm = document.createElement("div");
    nm.className = "of-name";
    this.lyName.append(nm);
    const bub = document.createElement("div");
    bub.className = "of-bub";
    this.lyBub.append(bub);
    const hit = document.createElement("button");
    hit.type = "button";
    hit.className = "of-hit";
    hit.innerHTML = '<span class="of-tag"></span>';
    hit.addEventListener("click", (e) => {
      e.stopPropagation();
      this.select(p.id);
    });
    // マウスを当てたときの表示は、マウスやトラックパッドがある端末でだけ出す（指で押したときは出さない）
    hit.addEventListener("pointerenter", (e) => {
      if (e.pointerType === "mouse") this.hovered = p.id;
    });
    hit.addEventListener("pointerleave", () => {
      if (this.hovered === p.id) this.hovered = null;
    });
    hit.addEventListener("focus", () => {
      if (hit.matches(":focus-visible")) this.hovered = p.id;
    });
    hit.addEventListener("blur", () => {
      if (this.hovered === p.id) this.hovered = null;
    });
    this.office.append(hit);
    const a: Actor = {
      p,
      desk,
      state: p.state,
      pos: desk ? [...desk.seat] : p.position === "ceo" || p.position === "advisor" ? [...this.L.door] : this.hrSpot(p),
      sitting: Boolean(desk),
      sitAt: desk,
      hidden: false,
      face: { back: false, side: -1 },
      act: desk ? "type" : "stand",
      plan: [],
      cur: null,
      path: [],
      t: 0,
      lock: false,
      phase: i * 1.37,
      idleIdx: i,
      walkDist: 0,
      bubble: null,
      bubShift: null,
      chat: null,
      doing: "",
      alertUntil: 0,
      screen: null,
      nm,
      bub,
      hit,
    };
    if (p.state === "中断中") {
      a.hidden = true;
      a.sitting = false;
      a.sitAt = null;
      a.pos = [...this.L.door];
    }
    if (!this.motion) this.settle(a);
    return a;
  }

  private hrSpot(p: OfficePerson): Pt {
    const waiting = this.people.filter((q) => q.position !== "ceo" && q.position !== "advisor" && !this.roomOf(q));
    const i = Math.max(
      0,
      waiting.findIndex((q) => q.id === p.id),
    );
    return [...(this.L.hrSpots[i % this.L.hrSpots.length] as Pt)];
  }

  private roomOf(p: OfficePerson) {
    return this.L.deptRooms.find((r) => r.deptId && r.deptId === p.departmentId);
  }

  private homeOf(a: Actor): Pt {
    return a.desk ? a.desk.seat : this.hrSpot(a.p);
  }

  // ---------- 状態ごとの行動 ----------

  private placed(a: Actor) {
    return Boolean(a.desk) || (a.p.position !== "ceo" && a.p.position !== "advisor");
  }
  private atHome(a: Actor) {
    return a.sitting && a.desk !== null && a.sitAt === a.desk;
  }
  private toSeat(a: Actor): Step[] {
    if (!a.desk || this.atHome(a)) return [];
    return [{ go: a.desk.seat, doing: "席に戻っている" }, { sit: true }];
  }
  private toSeatAfter(a: Actor): Step[] {
    return a.desk ? [{ go: a.desk.seat, doing: "席に戻っている" }, { sit: true }] : [];
  }
  private spotsOf(a: Actor) {
    const r = a.desk && a.desk.room >= 0 ? this.L.deptRooms[a.desk.room] : undefined;
    return r?.spots;
  }
  private release(a: Actor) {
    for (const [k, v] of this.busySpots) if (v === a) this.busySpots.delete(k);
  }
  protected resetPlan(a: Actor) {
    a.plan = [];
    a.cur = null;
    this.release(a);
    // 笑い合っている途中なら、相手もやめてそれぞれの行動に戻る
    if (a.chat) this.endChat(a.chat, a);
  }
  private say(a: Actor, text: string, dur = 2.6, kind: BubbleKind = "face", wrap = false) {
    a.bubble = { text, kind, start: this.T, until: this.T + dur, ...(wrap ? { wrap } : {}) };
  }
  /** 部長の方を向く（左右） */
  private sideToBoss(a: Actor): 1 | -1 {
    const room = a.desk && a.desk.room >= 0 ? this.L.deptRooms[a.desk.room] : undefined;
    const boss = room ? [...this.actors.values()].find((x) => x.desk === room.boss) : undefined;
    if (!boss || boss === a) return 1;
    return this.iso(boss.pos[0], boss.pos[1])[0] >= this.iso(a.pos[0], a.pos[1])[0] ? 1 : -1;
  }

  private basePlan(a: Actor): Step[] {
    const p = a.p;
    const s = p.state;
    if (!this.placed(a)) return [{ act: "stand", dur: 9999 }];
    const kind = behaviorOf(s, p.position, Boolean(a.desk));
    if (kind === "leave")
      return a.hidden
        ? [{ act: "stand", dur: 9999, doing: "席を外している" }]
        : [{ go: this.L.door, doing: "部屋を出ていく" }, { hide: true }];
    if (a.hidden) return [{ show: true }];
    if (kind === "hr" || !a.desk) {
      // 未配属：人事の窓口で配属を待つ
      const sp = this.hrSpot(p);
      const there = Math.hypot(a.pos[0] - sp[0], a.pos[1] - sp[1]) < 0.05;
      return [
        ...(there ? [] : [{ go: sp, doing: "人事の窓口へ向かっている" }]),
        { act: "stand", back: false, side: -1, dur: rnd(4, 7), doing: "人事の窓口で配属を待っている" },
        { act: "look", back: false, side: 1, dur: 1.6, doing: "人事の窓口で配属を待っている" },
      ];
    }
    if (kind === "work")
      return [
        ...this.toSeat(a),
        { act: "type", side: -1, dur: rnd(6, 11), doing: "PCで作業している" },
        Math.random() < 0.5
          ? { act: "stretch", dur: 1.4, doing: "ひと息ついている" }
          : { act: "think", dur: 2.4, doing: "考えている" },
      ];
    if (kind === "read")
      return [
        ...this.toSeat(a),
        { act: "read", side: -1, dur: rnd(6, 9), doing: "提出物を読んでいる" },
        { act: "think", dur: 2, doing: "提出物について考えている" },
      ];
    if (kind === "wait")
      return [
        ...this.toSeat(a),
        {
          act: "rest",
          side: -1,
          dur: rnd(3, 5),
          doing: s === "承認待ち" ? "CEOの承認を待っている" : "確認を待っている",
        },
        {
          act: "look",
          side: this.sideToBoss(a),
          dur: 1.6,
          doing: p.position === "manager" ? "まわりの様子を見ている" : "部長の様子を見ている",
        },
      ];
    if (kind === "idle") {
      const sp = this.spotsOf(a);
      const kinds = sp ? (["coffee", "books", "window", "desk"] as const) : (["desk"] as const);
      for (let n = 0; n < 4; n++) {
        const k = kinds[a.idleIdx++ % kinds.length] as (typeof kinds)[number];
        const busyKey = `${a.desk.room}:${k}`;
        if (k !== "desk" && this.busySpots.has(busyKey)) continue;
        const back: Step[] = [{ call: () => this.release(a) }, ...this.toSeatAfter(a)];
        if (sp && k === "coffee") {
          this.busySpots.set(busyKey, a);
          return [
            { go: sp.coffee, doing: "コーヒーを淹れに行く" },
            { act: "reach", back: true, side: 1, dur: 2.4, doing: "コーヒーを淹れている" },
            { act: "drink", back: false, side: -1, dur: 3.6, doing: "コーヒーを飲んでいる" },
            ...back,
            { act: "drink", side: -1, dur: 4, doing: "席でコーヒーを飲みながら次の仕事を待っている" },
            { act: "rest", dur: 3, doing: "次の仕事を待っている" },
          ];
        }
        if (sp && k === "books") {
          this.busySpots.set(busyKey, a);
          return [
            { go: sp.books, doing: "本棚へ向かっている" },
            { act: "reach", back: true, side: 1, dur: 2.2, doing: "本を選んでいる" },
            { act: "read", back: false, side: -1, dur: 4, doing: "本を読んでいる" },
            ...back,
            { act: "read", side: -1, dur: 4.5, doing: "席で本を読みながら次の仕事を待っている" },
          ];
        }
        if (sp && k === "window") {
          this.busySpots.set(busyKey, a);
          return [
            { go: sp.window, doing: "窓のほうへ歩いている" },
            { act: "stand", back: true, side: 1, dur: 4.5, doing: "窓の外を眺めている" },
            ...back,
            { act: "rest", side: -1, dur: 3, doing: "次の仕事を待っている" },
          ];
        }
        return [
          ...this.toSeat(a),
          { act: "rest", side: -1, dur: 3, doing: "席で次の仕事を待っている" },
          { act: "stretch", dur: 1.4, doing: "伸びをしている" },
          { act: "rest", dur: 2.5, doing: "次の仕事を待っている" },
        ];
      }
    }
    if (kind === "ceo")
      return [
        ...this.toSeat(a),
        {
          act: "type",
          side: -1,
          dur: rnd(6, 11),
          doing: s === "対応待ち" ? "受信箱を確認している" : "PCで作業している",
        },
        { act: "think", dur: 2.4, doing: "考えている" },
      ];
    // 対応待ち・停止中など：手を止めて席で待ち、状態名を吹き出しで示す
    return [...this.toSeat(a), { act: "rest", side: -1, dur: 5, doing: `${s}のため手を止めている` }];
  }

  private startStep(a: Actor, s: Step) {
    a.t = 0;
    if (s.doing) a.doing = s.doing;
    if (s.go) {
      a.sitting = false;
      a.sitAt = null;
      a.path = findPath(this.L, a.pos, s.go);
      a.act = "walk";
      if (!s.doing) a.doing = "移動している";
    }
    if (s.sit && a.desk) {
      a.pos = [...a.desk.seat];
      a.sitting = true;
      a.sitAt = a.desk;
      a.face = { back: false, side: -1 };
    }
    if (s.hide) {
      a.hidden = true;
      a.sitting = false;
      a.sitAt = null;
    }
    if (s.show) {
      a.hidden = false;
      a.pos = [...this.L.door];
    }
    if (s.act) {
      a.act = s.act;
      a.face = { back: Boolean(s.back), side: s.side ?? a.face.side };
    }
    if (s.act === "type" && !a.sitting) a.act = "talk";
    if (s.say) this.say(a, s.say, s.sayDur ?? s.dur ?? 2.6, s.kind);
    if (s.call) s.call();
  }

  private stepDone(a: Actor, s: Step, dt: number): boolean {
    if (s.go) {
      let left = this.motion ? 1.7 * dt : 999;
      while (left > 0 && a.path.length) {
        const [tx, ty] = a.path[0] as Pt;
        const dx = tx - a.pos[0];
        const dy = ty - a.pos[1];
        const dist = Math.hypot(dx, dy);
        if (dist > 1e-4) {
          if (Math.abs(dx) >= Math.abs(dy)) a.face = dx > 0 ? { back: false, side: 1 } : { back: true, side: -1 };
          else a.face = dy > 0 ? { back: false, side: -1 } : { back: true, side: 1 };
        }
        if (dist <= left) {
          a.pos = [tx, ty];
          left -= dist;
          a.walkDist += dist;
          a.path.shift();
        } else {
          a.pos = [a.pos[0] + (dx / dist) * left, a.pos[1] + (dy / dist) * left];
          a.walkDist += left;
          left = 0;
        }
      }
      return !a.path.length;
    }
    if (s.act) {
      a.t += dt;
      return s.until ? s.until() : a.t >= (s.dur ?? 0);
    }
    return true;
  }

  private tick(a: Actor, dt: number) {
    let d = dt;
    for (let guard = 0; guard < 8; guard++) {
      if (!a.cur) {
        if (!a.plan.length) a.plan = this.basePlan(a);
        const s = a.plan.shift();
        if (!s) return;
        a.cur = s;
        this.startStep(a, s);
        if (a.cur !== s) continue; // 手順の中で予定が入れ替わった
      }
      if (this.stepDone(a, a.cur, d)) {
        a.cur = null;
        d = 0;
        continue;
      }
      break;
    }
  }

  /** 動きを止める設定のとき：席・窓口にそのまま置く */
  protected settle(a: Actor) {
    const s = a.p.state;
    a.plan = [];
    a.cur = null;
    if (!this.placed(a) || s === "中断中") {
      a.hidden = true;
      return;
    }
    a.hidden = false;
    a.face = { back: false, side: -1 };
    if (a.desk) {
      a.pos = [...a.desk.seat];
      a.sitting = true;
      a.sitAt = a.desk;
      const typing = WORK.includes(s) || a.p.position === "ceo";
      a.act = typing ? "type" : READ.includes(s) ? "read" : "rest";
      a.doing = typing ? "PCで作業している" : READ.includes(s) ? "提出物を読んでいる" : "席にいる";
    } else {
      a.pos = this.hrSpot(a.p);
      a.sitting = false;
      a.act = "stand";
      a.doing = "人事の窓口で配属を待っている";
    }
  }

  // ---------- Messageのやり取りを動きで見せる ----------
  // ふだんは席で入力して紙飛行機が飛び、相手に「！」。新しい仕事の依頼と差し戻しだけ直接話しに行く

  protected queueMessage(m: OfficeMessage) {
    const mo = messageMotion(m, this.people, this.given);
    if (!mo) return;
    if (mo.how === "celebrate") {
      // 完了で部屋は整理された。まだ動きにしていないその部署のやり取りは見せず、労いを先に出す
      const room = new Set([mo.from, ...mo.crowd]);
      for (let i = this.queue.length - 1; i >= 0; i--) {
        const e = this.queue[i];
        if (e && (room.has(e.from) || room.has(e.to))) this.queue.splice(i, 1);
      }
    }
    this.queue.push({ ...mo, at: this.T });
  }

  /** 直接話しに行く用が残っているか */
  private hasVisit(a: Actor) {
    return this.queue.some((e) => e.from === a.p.id && isVisit(e.how));
  }

  private runQueue() {
    // 先に待っている動きがある送り手（あとの投稿が追い越さないようにする）
    const waiting = new Set<Actor>();
    for (let i = 0; i < this.queue.length; i++) {
      const e = this.queue[i];
      if (!e) continue;
      const f = this.actors.get(e.from);
      const t = this.actors.get(e.to);
      if (!f || !t || f.hidden || !f.desk || (e.how === "celebrate" && this.T - e.at > 30)) {
        this.queue.splice(i--, 1);
        continue;
      }
      if (e.how === "celebrate") {
        // 部長と、動きの途中のメンバーを少し待つ（待ちきれないメンバーは万歳に加わらない）
        const busy = e.crowd.some((id) => this.actors.get(id)?.lock);
        if (f.lock || (busy && this.T - e.at < 12)) continue;
        this.queue.splice(i--, 1);
        // アニメーションを止めているときは万歳せず、吹き出しだけを出す
        if (!this.motion) this.say(f, e.text, CELEBRATE_SECONDS, "msg", true);
        else this.celebrate(f, e.crowd, e.text);
        continue;
      }
      if (e.how !== "msg" && (t.hidden || !t.desk)) e.how = "msg";
      const step = queueStep(
        e.how,
        this.T - e.at,
        {
          busy: f.lock || (waiting.has(f) && !isVisit(e.how)),
          away: this.motion && !this.atHome(f),
          speaking: this.motion && Boolean(f.bubble && this.T < f.bubble.until),
          visits: this.hasVisit(f),
        },
        { busy: t.lock },
      );
      if (step === "hold") e.at = this.T;
      if (step === "wait") waiting.add(f);
      if (step === "hold" || step === "wait") continue;
      this.queue.splice(i--, 1);
      if (step === "drop") continue;
      if (!this.motion) {
        this.say(f, e.text, 3.2, e.how === "msg" ? "msg" : "face");
        t.alertUntil = this.T + 1.6;
        continue;
      }
      if (e.how === "face") this.faceTalk(f, t, e.text);
      else if (e.how === "board") this.boardTalk(f, t, e.text);
      else this.sendMsg(f, t, e.text, e.cheer);
    }
  }

  private lockAll(...as: Actor[]) {
    for (const a of as) {
      a.lock = true;
      this.resetPlan(a);
    }
  }
  private unlock(a: Actor) {
    a.lock = false;
    a.plan = [];
    a.cur = null;
  }
  /**
   * 直接話し終えたあと：もう次の動きを始めてよいことにして、席に戻る。
   * 次に話す相手がいれば、席に戻らずそのまま向かう（runQueue がこの予定を置き換える）。
   * 相手の手が空くのを待つ間と、まだ作業中で続けて依頼しそうなときは、少しその場にとどまる
   */
  private leaveTalk(a: Actor, act: OfficeAct): Step[] {
    const stay = () => (this.hasVisit(a) ? 6 : a.p.position === "manager" && WORK.includes(a.p.state) ? 3 : 0.3);
    return [
      {
        call: () => {
          a.lock = false;
        },
      },
      { act, back: false, side: -1, until: () => a.t >= stay(), doing: "次の用件を確認している" },
      ...this.toSeatAfter(a),
    ];
  }
  private head(a: Actor): Pt {
    if (a.screen && !a.hidden) return [a.screen.x, a.screen.top + 6];
    const [x, y] = this.iso(...this.homeOf(a));
    return [x, y - 30];
  }

  private sendMsg(from: Actor, to: Actor, text: string, cheer: boolean) {
    this.lockAll(from);
    from.plan = [
      ...this.toSeat(from),
      ...(cheer ? [{ act: "cheer" as const, side: -1 as const, dur: 1.6, doing: "作業を終えた" }] : []),
      {
        act: "type",
        side: -1,
        dur: 1.5,
        say: text,
        kind: "msg",
        sayDur: 3.2,
        doing: `${to.p.name}さんにMessageを送っている`,
      },
      {
        call: () =>
          this.planes.push({
            to,
            t0: this.T,
            dur: 1.4,
            start: this.head(from),
            cb: () => {
              to.alertUntil = this.T + 1.6;
              // 完了の報告を受けた部長は、席で報告を確かめる
              if (cheer && !to.lock && !to.hidden && to.desk) {
                this.resetPlan(to);
                to.plan = [
                  ...this.toSeat(to),
                  { act: "read", side: -1, dur: 2.4, doing: `${from.p.name}さんの報告を確認している` },
                  {
                    act: "look",
                    side: this.iso(...from.pos)[0] >= this.iso(...to.pos)[0] ? 1 : -1,
                    dur: 1.4,
                    doing: `${from.p.name}さんをねぎらっている`,
                  },
                ];
                return;
              }
              // 席を離れている社員は、受け取ると席に戻ってから対応する
              if (!to.lock && !to.hidden && to.desk && !this.atHome(to)) {
                this.resetPlan(to);
                to.plan = [...this.toSeat(to), { act: "look", side: 1, dur: 1.2, doing: "Messageを読んでいる" }];
              }
            },
          }),
      },
      { call: () => this.unlock(from) },
    ];
  }

  /** プロジェクトの完了：部長が席で労いの言葉を入力し、吹き出しが出たらメンバー全員が席で万歳する */
  private celebrate(from: Actor, crowd: string[], text: string) {
    const ev = { posted: false, until: this.T + 20 };
    const members = crowd
      .map((id) => this.actors.get(id))
      .filter((a): a is Actor => Boolean(a && !a.lock && !a.hidden && a.desk));
    this.lockAll(from, ...members);
    for (const m of members)
      m.plan = [
        ...this.toSeat(m),
        { act: "look", side: -1, until: () => ev.posted || this.T > ev.until, doing: "部長の言葉を待っている" },
        { act: "cheer", side: -1, dur: 3.2, doing: "プロジェクトの完了を喜んでいる" },
        { act: "look", side: this.sideToBoss(m), dur: 1.2, doing: "部長の言葉を読んでいる" },
        { call: () => this.unlock(m) },
      ];
    from.plan = [
      ...this.toSeat(from),
      { act: "type", side: -1, dur: 1.5, doing: "メンバーに労いの言葉を送っている" },
      {
        call: () => {
          this.say(from, text, CELEBRATE_SECONDS, "msg", true);
          ev.posted = true;
        },
      },
      { act: "look", side: -1, dur: CELEBRATE_SECONDS - 1, doing: "メンバーをねぎらっている" },
      { call: () => this.unlock(from) },
    ];
  }

  private faceTalk(from: Actor, to: Actor, text: string) {
    const desk = to.desk;
    if (!desk) return this.sendMsg(from, to, text, false);
    const ev = { ready: false, stage: 0 };
    this.lockAll(from, to);
    const hold: OfficeAct = from.p.position === "manager" ? "hold" : "stand";
    to.plan = [
      ...this.toSeat(to),
      { call: () => (ev.ready = true) },
      { act: "rest", side: -1, until: () => ev.stage >= 1, doing: `${from.p.name}さんが来るのを待っている` },
      { act: "look", side: 1, until: () => ev.stage >= 2, doing: "話を聞いている" },
      { act: "look", side: 1, dur: 1, doing: "うなずいている" },
      {
        call: () => {
          ev.stage = 3;
          this.unlock(to);
        },
      },
    ];
    from.plan = [
      { go: [desk.seat[0] + 0.75, desk.seat[1] - 0.85], doing: `${to.p.name}さんの席へ向かっている` },
      { act: hold, back: false, side: -1, until: () => ev.ready, doing: `${to.p.name}さんを待っている` },
      { call: () => (ev.stage = 1) },
      { act: hold, side: -1, dur: 0.5 },
      { act: "talk", side: -1, dur: 3.2, say: text, sayDur: 3.4, doing: `${to.p.name}さんと直接話している` },
      { call: () => (ev.stage = 2) },
      { act: "stand", side: -1, until: () => ev.stage >= 3 },
      ...this.leaveTalk(from, hold),
    ];
  }

  /** 差し戻し：二人でホワイトボードの前に行って話す */
  private boardTalk(from: Actor, to: Actor, text: string) {
    const sp = this.spotsOf(to);
    if (!sp) return this.sendMsg(from, to, text, false);
    const ev = { m: false, stage: 0 };
    this.lockAll(from, to);
    to.plan = [
      { go: sp.wbM, doing: "ホワイトボードへ向かっている" },
      { call: () => (ev.m = true) },
      { act: "stand", back: true, side: 1, until: () => ev.stage >= 1, doing: "成果物を一緒に確認している" },
      { act: "look", back: false, side: 1, until: () => ev.stage >= 2, doing: "指摘を聞いている" },
      { act: "look", back: false, side: 1, dur: 1, doing: "うなずいている" },
      { call: () => (ev.stage = 3) },
      ...this.toSeatAfter(to),
      { call: () => this.unlock(to) },
    ];
    from.plan = [
      { go: sp.wbB, doing: "ホワイトボードへ向かっている" },
      { act: "stand", back: true, side: 1, until: () => ev.m, doing: `${to.p.name}さんを待っている` },
      { act: "stand", back: true, side: 1, dur: 2, doing: "成果物を確認している" },
      { call: () => (ev.stage = 1) },
      { act: "talk", back: false, side: -1, dur: 3.4, say: text, sayDur: 3.6, doing: "差し戻している" },
      { call: () => (ev.stage = 2) },
      { act: "stand", back: false, side: -1, until: () => ev.stage >= 3 },
      ...this.leaveTalk(from, "stand"),
    ];
  }

  // ---------- 再生 ----------

  private update(dt: number) {
    this.T += dt;
    if (!this.motion) {
      for (const a of this.actors.values()) if (!a.cur && !a.plan.length && !a.lock) this.settle(a);
      this.runQueue();
      return;
    }
    for (let i = this.planes.length - 1; i >= 0; i--) {
      const pl = this.planes[i];
      if (pl && this.T >= pl.t0 + pl.dur) {
        this.planes.splice(i, 1);
        pl.cb?.();
      }
    }
    this.runQueue();
    this.chatClock += dt;
    if (this.chatClock >= 1) {
      this.chatClock = 0;
      this.startChats();
    }
    this.checkPasses();
    for (const a of this.actors.values()) this.tick(a, dt);
  }

  // ---------- 手の空いた社員が笑い合う ----------
  // 言葉は出さず、向かい合って笑顔になり、頭の上に笑い声の印を出す。部屋ごとに同時に一組まで。
  // 画面の中の見た目だけで、仕事が入れば（状態が変われば）二人ともすぐやめる

  /** 笑い合える社員（動きの途中・ほかの組の途中でない） */
  private chatReady(a: Actor): a is Actor & { desk: Slot } {
    return (
      Boolean(a.desk) &&
      !a.lock &&
      !a.hidden &&
      !a.chat &&
      canChat(a.p.state, a.p.position, Boolean(a.desk)) &&
      (a.desk?.room ?? -1) >= 0
    );
  }
  private roomChatting(room: number) {
    for (const a of this.actors.values()) if (a.chat && a.chat.room === room) return true;
    return false;
  }
  /** 部屋ごとに、手の空いた二人を選んで笑い合わせる（間を空けて、確率で） */
  private startChats() {
    const byRoom = new Map<number, (Actor & { desk: Slot })[]>();
    for (const a of this.actors.values()) {
      if (!this.chatReady(a)) continue;
      const list = byRoom.get(a.desk.room) ?? [];
      list.push(a);
      byRoom.set(a.desk.room, list);
    }
    for (const [room, list] of byRoom) {
      const next = this.chatNext.get(room);
      if (next === undefined) {
        // 開いてすぐには始めない
        this.chatNext.set(room, this.T + rnd(10, 30));
        continue;
      }
      if (list.length < 2 || this.T < next || this.roomChatting(room) || Math.random() > 0.25) continue;
      const i = Math.floor(Math.random() * list.length);
      const a = list.splice(i, 1)[0];
      const b = list[Math.floor(Math.random() * list.length)];
      if (!a || !b) continue;
      const kind = chatKind({
        window: !this.busySpots.has(`${room}:window`),
        books: !this.busySpots.has(`${room}:books`),
      });
      this.startChat(a, b, kind);
    }
  }

  /** 二人が向き合う向き（左右） */
  private sideTo(from: Pt, to: Pt): 1 | -1 {
    return this.iso(to[0], to[1])[0] >= this.iso(from[0], from[1])[0] ? 1 : -1;
  }
  private beats(kind: ChatKind, sides: [1 | -1, 1 | -1], doing: [string, string]): [Step[], Step[]] {
    const [x, y] = chatBeats(kind);
    const steps = (bs: typeof x, side: 1 | -1, d: string): Step[] =>
      bs.map((s) => ({ act: s.act, back: false, side, dur: s.dur, doing: d }));
    return [steps(x, sides[0], doing[0]), steps(y, sides[1], doing[1])];
  }

  private startChat(a: Actor, b: Actor, kind: ChatKind) {
    const room = a.desk?.room ?? -1;
    const sp = this.spotsOf(a);
    const bd = b.desk;
    if (!bd || (kind !== "visit" && !sp)) return;
    this.resetPlan(a);
    this.resetPlan(b);
    const chat: Chat = { a, b, room };
    a.chat = chat;
    b.chat = chat;
    const ev = { n: 0, until: this.T + 25 };
    const arrived: Step = { call: () => ev.n++ };
    const both = () => ev.n >= 2 || this.T > ev.until;
    const done = (x: Actor): Step => ({ call: () => this.finishChat(x) });
    if (kind === "visit") {
      // a が b の席を訪ねる。b は席に戻って待つ
      const at: Pt = [bd.seat[0] + 0.75, bd.seat[1] - 0.85];
      const [ba, bb] = this.beats(
        kind,
        [this.sideTo(at, bd.seat), this.sideTo(bd.seat, at)],
        [`${b.p.name}さんの席で笑い合っている`, `${a.p.name}さんと笑い合っている`],
      );
      a.plan = [
        { go: at, doing: `${b.p.name}さんの席へ向かっている` },
        arrived,
        {
          act: "stand",
          back: false,
          side: this.sideTo(at, bd.seat),
          until: both,
          doing: `${b.p.name}さんを待っている`,
        },
        ...ba,
        ...this.toSeatAfter(a),
        done(a),
      ];
      b.plan = [
        ...this.toSeat(b),
        arrived,
        { act: "rest", side: -1, until: both, doing: "席で次の仕事を待っている" },
        ...bb,
        done(b),
      ];
      return;
    }
    if (!sp) return;
    const [pa, pb] = kind === "window" ? [sp.window, sp.window2] : [sp.books, sp.books2];
    this.busySpots.set(`${room}:${kind}`, a);
    const place = kind === "window" ? "窓のそばで" : "本棚の前で";
    const [ba, bb] = this.beats(
      kind,
      [this.sideTo(pa, pb), this.sideTo(pb, pa)],
      [`${place}${b.p.name}さんと笑い合っている`, `${place}${a.p.name}さんと笑い合っている`],
    );
    const look: Step =
      kind === "window"
        ? { act: "stand", back: true, side: 1, dur: 2, doing: "窓の外を眺めている" }
        : { act: "reach", back: true, side: 1, dur: 1.6, doing: "本を選んでいる" };
    const go = kind === "window" ? "窓のほうへ歩いている" : "本棚へ向かっている";
    a.plan = [
      { go: pa, doing: go },
      arrived,
      { act: "stand", back: true, side: 1, until: both, doing: `${b.p.name}さんを待っている` },
      look,
      ...ba,
      { call: () => this.release(a) },
      ...this.toSeatAfter(a),
      done(a),
    ];
    b.plan = [
      { go: pb, doing: go },
      arrived,
      { act: "stand", back: true, side: 1, until: both, doing: `${a.p.name}さんを待っている` },
      look,
      ...bb,
      ...this.toSeatAfter(b),
      done(b),
    ];
  }

  /** 歩いている手の空いた二人が近づいたら、たまに立ち止まって笑い合う */
  private checkPasses() {
    const walkers = [...this.actors.values()].filter(
      (a) => this.chatReady(a) && a.cur?.go && a.path.length > 0,
    ) as (Actor & { desk: Slot })[];
    const near = new Set<string>();
    for (let i = 0; i < walkers.length; i++)
      for (let j = i + 1; j < walkers.length; j++) {
        const a = walkers[i];
        const b = walkers[j];
        if (!a || !b || a.desk.room !== b.desk.room) continue;
        if (Math.hypot(a.pos[0] - b.pos[0], a.pos[1] - b.pos[1]) > 0.9) continue;
        const key = a.p.id < b.p.id ? `${a.p.id}|${b.p.id}` : `${b.p.id}|${a.p.id}`;
        near.add(key);
        if (this.passed.has(key)) continue;
        this.passed.add(key);
        const room = a.desk.room;
        if (this.roomChatting(room) || this.T < (this.chatNext.get(room) ?? 0) || Math.random() > PASS_CHANCE) continue;
        this.pass(a, b);
      }
    for (const k of this.passed) if (!near.has(k)) this.passed.delete(k);
  }

  /** すれ違いざまに立ち止まり、少し笑い合ってから、元の行き先へ歩き出す */
  private pass(a: Actor, b: Actor) {
    const chat: Chat = { a, b, room: a.desk?.room ?? -1 };
    const [ba, bb] = this.beats(
      "pass",
      [this.sideTo(a.pos, b.pos), this.sideTo(b.pos, a.pos)],
      [`${b.p.name}さんとすれ違いざまに笑い合っている`, `${a.p.name}さんとすれ違いざまに笑い合っている`],
    );
    for (const [x, beats] of [
      [a, ba],
      [b, bb],
    ] as const) {
      const go = x.cur?.go;
      const rest: Step[] = go ? [{ go, doing: x.cur?.doing ?? "移動している" }, ...x.plan] : x.plan;
      x.chat = chat;
      x.cur = null;
      x.plan = [...beats, { call: () => this.finishChat(x) }, ...rest];
    }
  }

  /** 笑い合い終えた（相手より先なら、相手の分も終えたことにする） */
  private finishChat(a: Actor) {
    const c = a.chat;
    if (!c) return;
    a.chat = null;
    const other = c.a === a ? c.b : c.a;
    if (!other.chat) this.chatNext.set(c.room, this.T + rnd(...CHAT_GAP));
  }

  /** 途中でやめる：相手も予定を捨てて、それぞれの行動に戻る */
  private endChat(c: Chat, by: Actor) {
    const other = c.a === by ? c.b : c.a;
    c.a.chat = null;
    c.b.chat = null;
    this.chatNext.set(c.room, this.T + rnd(...CHAT_GAP));
    if (other.chat === null && !other.lock) this.resetPlan(other);
  }

  // ---------- 描画 ----------

  private iso(x: number, y: number, z = 0): Pt {
    return isoOf(this.L, x, y, z);
  }

  private lookKeys = new WeakMap<Appearance, string>();
  /** 見た目ごとの、絵を覚えておくための名前 */
  private lookKey(look: Appearance): string {
    const hit = this.lookKeys.get(look);
    if (hit) return hit;
    const key = JSON.stringify([look.parts, look.seed]);
    this.lookKeys.set(look, key);
    return key;
  }

  protected sprite(look: Appearance, s: OfficePose & { side: 1 | -1 }): HTMLCanvasElement {
    const key = [
      this.lookKey(look),
      s.back ? 1 : 0,
      s.act,
      s.frame ?? 0,
      s.blink ? 1 : 0,
      s.mouth ?? 0,
      s.seated ? 1 : 0,
      s.side,
    ].join("|");
    const hit = this.spriteCache.get(key);
    if (hit) return hit;
    const G = officeSpritePixels(look, s);
    const c = document.createElement("canvas");
    c.width = OFFICE_SPRITE_W;
    c.height = OFFICE_SPRITE_H;
    const x = c.getContext("2d");
    if (x) {
      const img = x.createImageData(OFFICE_SPRITE_W, OFFICE_SPRITE_H);
      G.forEach((row, y) => {
        row.forEach((col, i) => {
          if (!col) return;
          const v = toRgb(col);
          // 右向きは左右を反転する
          const xi = s.side > 0 ? OFFICE_SPRITE_W - 1 - i : i;
          const q = (y * OFFICE_SPRITE_W + xi) * 4;
          img.data[q] = v[0];
          img.data[q + 1] = v[1];
          img.data[q + 2] = v[2];
          img.data[q + 3] = 255;
        });
      });
      x.putImageData(img, 0, 0);
    }
    if (this.spriteCache.size > 4000) this.spriteCache.clear();
    this.spriteCache.set(key, c);
    return c;
  }

  private drawChair(sl: Slot) {
    const gx = this.gx;
    const [sx, sy] = this.iso(sl.seat[0], sl.seat[1]).map(Math.round) as Pt;
    const [bx, by] = this.iso(sl.seat[0], sl.seat[1] - 0.38).map(Math.round) as Pt;
    const back = sl.boss ? "#5b4a44" : "#4a4f5c";
    const hi = sl.boss ? "#6e5a52" : "#5b6170";
    gx.fillStyle = "#3a3440";
    gx.fillRect(sx - 1, sy - 5, 2, 5);
    gx.fillRect(sx - 6, sy - 1, 12, 1);
    gx.fillRect(sx - 8, sy, 3, 1);
    gx.fillRect(sx + 5, sy, 3, 1);
    gx.fillStyle = back;
    gx.fillRect(bx - 8, by - 26, 16, 18);
    gx.fillStyle = hi;
    gx.fillRect(bx - 7, by - 25, 14, 1);
    gx.fillStyle = "#3a3e4a";
    gx.fillRect(bx - 1, by - 8, 2, 4);
    gx.fillStyle = hi;
    gx.fillRect(sx - 9, sy - 9, 18, 4);
    gx.fillStyle = back;
    gx.fillRect(sx - 9, sy - 5, 18, 1);
  }

  /** 笑い声の印：頭の斜め上に出る、弧に短い線を3本交えた印（顔の向きと反対側）。小さく弾ませる */
  private drawLaugh(left: number, top: number, a: Actor) {
    const gx = this.gx;
    const T = this.T + a.phase;
    const up = Math.floor(T * 5) % 2;
    // 右を向いていれば左上、左を向いていれば右上に出す（顔にかぶらないように）
    const flip = a.face.side < 0;
    const x0 = flip ? left + OFFICE_SPRITE_W - 8 : left - 2;
    const y0 = top - 6 - up;
    const dot = (x: number, y: number) => gx.fillRect(flip ? x0 + 9 - x : x0 + x, y0 + y, 1, 1);
    gx.fillStyle = "#e3a948";
    // 弧（左下から右上へ）
    for (const [x, y] of [
      [0, 6],
      [1, 5],
      [2, 5],
      [3, 4],
      [4, 4],
      [5, 3],
      [6, 3],
      [7, 2],
      [8, 2],
      [9, 1],
    ] as Pt[])
      dot(x, y);
    // 弧に交わる短い線
    // 弧と直角に近い向きで少し傾ける（上が左、下が右）
    for (const [x, y0t] of [
      [2, 3],
      [5, 1],
      [8, 0],
    ] as Pt[])
      for (let k = 0; k <= 4; k++) dot(x + Math.round((k - 2) / 2), y0t + k);
  }

  protected drawPerson(a: Actor) {
    const gx = this.gx;
    const T = this.T;
    const p = a.p;
    const [bx, by] = this.iso(a.pos[0], a.pos[1]).map(Math.round) as Pt;
    const anim = this.motion;
    const s: OfficePose & { side: 1 | -1 } = {
      act: a.act,
      back: a.face.back,
      side: a.face.side,
      seated: a.sitting,
      frame: 0,
    };
    if (anim) {
      if (a.act === "walk") s.frame = Math.floor(a.walkDist * 5.5) % 4;
      if (a.act === "type") s.frame = Math.floor(T * 7 + a.phase) % 2;
      if (a.act === "drink") s.frame = (T + a.phase) % 2.6 < 0.8 ? 1 : 0;
      if (a.act === "cheer" || a.act === "talk") s.frame = Math.floor(T * 5) % 2;
      s.blink = !s.back && (T + a.phase) % 3.7 < 0.13;
    }
    const talking = anim && a.bubble && T < a.bubble.until && T - a.bubble.start < 1.4 && a.bubble.kind !== "msg";
    s.mouth = s.back ? 0 : talking ? (Math.floor(T * 9) % 2 ? 2 : 1) : a.act === "cheer" ? 1 : 0;
    const spr = this.sprite(p.look, s);
    let top = a.sitting ? by - 36 : by - 42;
    if (anim && a.act === "walk" && (s.frame === 1 || s.frame === 3)) top -= 1;
    if (anim && a.act === "cheer") top -= Math.floor(T * 6) % 2;
    if (anim && a.act === "laugh") top -= Math.floor(T * 7 + a.phase) % 2;
    if (a.act === "stretch" && a.sitting) top -= 1;
    const left = bx - OFFICE_SPRITE_W / 2;
    if (!a.sitting) {
      gx.fillStyle = "rgba(70,50,30,.2)";
      gx.fillRect(bx - 7, by - 1, 14, 2);
      if (a.act === "walk") {
        // 足元の輪（役職の色）
        gx.fillStyle = ROLE_RING[p.position];
        for (let i = 0; i < 40; i++) {
          const t = (i / 40) * Math.PI * 2;
          gx.fillRect(Math.round(bx + Math.cos(t) * 11), Math.round(by + Math.sin(t) * 4.5), 1, 1);
        }
      }
    }
    gx.drawImage(spr, left, top - OFFICE_HEADROOM);
    a.screen = {
      x: bx,
      top: top + 3 - headroom(p.look.parts),
      hit: {
        x: left + 3,
        y: top + 1,
        w: OFFICE_SPRITE_W - 6,
        h: a.sitting ? 34 : OFFICE_SPRITE_H - OFFICE_HEADROOM - 2,
      },
    };
    if (a.act === "drink" && !s.back) {
      const mx = a.face.side < 0 ? left + OFFICE_PAD + 2 : left + OFFICE_SPRITE_W - OFFICE_PAD - 3;
      const k = Math.floor(T * 3) % 3;
      gx.fillStyle = "rgba(255,255,255,.8)";
      gx.fillRect(mx + (k % 2), top + 11 - k, 1, 2);
      gx.fillRect(mx + 1 - (k % 2), top + 7 - k, 1, 2);
    }
    if (a.act === "laugh" && anim) this.drawLaugh(left, top, a);
    if (a.act === "cheer") {
      const on = Math.floor(T * 6) % 2;
      gx.fillStyle = "#f2c94c";
      for (const [x, y] of [
        [left - 1, top + 6 + on],
        [left + OFFICE_SPRITE_W, top + 4 - on],
        [left + 4, top - 2 + on],
      ] as Pt[]) {
        gx.fillRect(x - 1, y, 3, 1);
        gx.fillRect(x, y - 1, 1, 3);
      }
    }
    if (a.alertUntil && T < a.alertUntil) {
      // Messageが届いた「！」
      const x = left + OFFICE_SPRITE_W - 6;
      const y = top - 3 - (anim ? Math.floor(T * 6) % 2 : 0);
      gx.fillStyle = "#3a3440";
      gx.fillRect(x, y, 7, 10);
      gx.fillRect(x + 1, y + 10, 2, 1);
      gx.fillStyle = "#f2c94c";
      gx.fillRect(x + 1, y + 1, 5, 8);
      gx.fillStyle = "#3a3440";
      gx.fillRect(x + 3, y + 2, 1, 4);
      gx.fillRect(x + 3, y + 7, 1, 1);
    } else if (WAITING.includes(p.state) && a.sitting && !a.lock) {
      // 待っている「…」
      const x = left + OFFICE_SPRITE_W - 5;
      const y = top + 1;
      gx.fillStyle = "#3a3440";
      gx.fillRect(x, y, 11, 7);
      gx.fillRect(x + 1, y + 7, 2, 1);
      gx.fillStyle = "#ffffff";
      gx.fillRect(x + 1, y + 1, 9, 5);
      const n = anim ? Math.floor(T * 2.5) % 4 : 3;
      gx.fillStyle = "#3a3440";
      for (let i = 0; i < Math.min(n, 3); i++) gx.fillRect(x + 2 + i * 3, y + 3, 1, 1);
    }
  }

  /** 机のモニターの明かりとランプ、中断の札 */
  private drawDeskExtras(sl: Slot, owner: Actor | undefined) {
    const gx = this.gx;
    const T = this.T;
    const s = owner?.p.state;
    const here = owner && !owner.hidden && this.atHome(owner);
    const working = Boolean(here && s && (WORK.includes(s) || owner.p.position === "ceo"));
    const [mx, my] = this.iso(sl.x + 1.8, sl.y + 0.15, 29);
    const phase = owner?.phase ?? 0;
    if (working) {
      const fl = this.motion ? 0.28 + 0.12 * Math.sin(T * 7 + phase) + (Math.floor(T * 3 + phase) % 2) * 0.06 : 0.34;
      gx.fillStyle = `rgba(170, 220, 255, ${fl})`;
      for (let i = 0; i < 10; i++) gx.fillRect(Math.round(mx + i), Math.round(my + i * 0.5) - 2, 1, 2);
    }
    const [lx, ly] = this.iso(sl.x + 2.18, sl.y + 0.29, 16);
    const lamp = working
      ? this.motion && Math.floor(T * 2 + phase) % 2
        ? "#7fe09a"
        : "#5cc77a"
      : s && WAITING.includes(s)
        ? "#f2b84c"
        : "#5a5a66";
    gx.fillStyle = lamp;
    gx.fillRect(Math.round(lx), Math.round(ly), 1, 1);
    if (s === "中断中") {
      const [cx, cy] = this.iso(sl.x + 1.15, sl.y + 0.55, 12).map(Math.round) as Pt;
      gx.fillStyle = "#3a3440";
      gx.fillRect(cx - 5, cy - 9, 11, 9);
      gx.fillStyle = "#fbfaf6";
      gx.fillRect(cx - 4, cy - 8, 9, 7);
      gx.fillStyle = "#c25b5b";
      gx.fillRect(cx - 2, cy - 7, 2, 5);
      gx.fillRect(cx + 1, cy - 7, 2, 5);
    }
  }

  /** 時計の針（実際の時刻） */
  private drawClocks() {
    const gx = this.gx;
    const d = new Date();
    const hr = (((d.getHours() % 12) + d.getMinutes() / 60) / 12) * Math.PI * 2;
    const mn = (d.getMinutes() / 60) * Math.PI * 2;
    const pt = (x: number, z: number): Pt => [Math.round(this.L.OX + x * TW), Math.round(this.L.OY + x * TH - z * K)];
    for (const room of this.L.deptRooms) {
      const xc = room.x0 + 3.3;
      const hand = (ang: number, len: number, col: string) => {
        gx.fillStyle = col;
        for (let q = 0; q <= len; q += 0.5) {
          const [sx, sy] = pt(xc + (Math.sin(ang) * q) / 16, 62 + Math.cos(ang) * q);
          gx.fillRect(sx, sy, 1, 1);
        }
      };
      hand(hr, 3.2, "#3a3440");
      hand(mn, 4.8, "#6b5a4c");
    }
  }

  private drawPlanes() {
    const gx = this.gx;
    for (const pl of this.planes) {
      const t = Math.min(1, (this.T - pl.t0) / pl.dur);
      const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      const [ax, ay] = pl.start;
      const [bx, by] = this.head(pl.to);
      const pos = (k: number): Pt => [ax + (bx - ax) * k, ay + (by - ay) * k - Math.sin(Math.PI * k) * 40];
      gx.fillStyle = "rgba(255,255,255,.7)";
      for (const d of [0.06, 0.12, 0.18])
        if (e - d > 0) {
          const [tx, ty] = pos(e - d);
          gx.fillRect(Math.round(tx), Math.round(ty), 1, 1);
        }
      const [x, y] = pos(e);
      const dir = bx >= ax ? 1 : -1;
      const px = (i: number, j: number, c: string) => {
        gx.fillStyle = c;
        gx.fillRect(Math.round(x + (dir > 0 ? i : 7 - i) - 4), Math.round(y + j - 3), 1, 1);
      };
      const at = (i: number, j: number) => PLANE[j]?.[i] === "X";
      PLANE.forEach((r, j) => {
        [...r].forEach((ch, i) => {
          if (ch !== "X") return;
          for (const [a, b] of [
            [1, 0],
            [-1, 0],
            [0, 1],
            [0, -1],
          ] as Pt[])
            if (!at(i + a, j + b)) px(i + a, j + b, "#3e4a5c");
        });
      });
      PLANE.forEach((r, j) => {
        [...r].forEach((ch, i) => {
          if (ch === "X") px(i, j, j >= 4 ? "#c9d8ea" : "#ffffff");
        });
      });
    }
  }

  private render() {
    const gx = this.gx;
    gx.setTransform(1, 0, 0, 1, 0, 0);
    gx.imageSmoothingEnabled = false;
    gx.fillStyle = "#e9e7e2";
    gx.fillRect(0, 0, this.L.W, this.L.H);
    gx.drawImage(this.bg, 0, 0);
    if (this.light) {
      gx.globalAlpha = this.motion ? 0.16 + 0.05 * Math.sin(this.T * 0.6) : 0.18;
      gx.drawImage(this.light.c, this.light.x, this.light.y);
      gx.globalAlpha = 1;
    }
    this.drawClocks();
    const owners = new Map<Slot, Actor>();
    for (const a of this.actors.values()) if (a.desk) owners.set(a.desk, a);
    const items: { k: number; f: () => void }[] = this.propLayers.map((d) => ({
      k: d.k,
      f: () => {
        if (d.L) gx.drawImage(d.L.c, d.L.x, d.L.y);
        if (d.slot) this.drawDeskExtras(d.slot, owners.get(d.slot));
      },
    }));
    for (const sl of this.L.slots) items.push({ k: sl.seat[0] + sl.seat[1] - 0.06, f: () => this.drawChair(sl) });
    for (const a of this.actors.values()) {
      a.screen = null;
      if (!a.hidden && this.placed(a))
        items.push({ k: a.pos[0] + a.pos[1] + (a.sitting ? 0 : 0.02), f: () => this.drawPerson(a) });
    }
    items.sort((a, b) => a.k - b.k);
    for (const i of items) i.f();
    this.drawPlanes();
  }

  // ---------- 重ねる画面部品（部屋の札・名前の札・吹き出し・押せる場所） ----------

  protected placeOverlays() {
    const s = this.scale;
    const ow = this.L.W * s;
    for (const pq of this.L.plaques) {
      const el = this.plaqueEls.get(pq.key);
      if (!el) continue;
      const [x, y] = this.iso(...pq.at);
      el.style.left = `${x * s}px`;
      el.style.top = `${y * s}px`;
    }
    for (const { el, r } of this.areaEls) {
      el.style.left = `${r.x * s}px`;
      el.style.top = `${r.y * s}px`;
      el.style.width = `${r.w * s}px`;
      el.style.height = `${r.h * s}px`;
    }
    const vis: { a: Actor; start: number; x: number; y: number; w: number; h: number }[] = [];
    // 社員の顔の範囲（吹き出しはなるべくこれを隠さない）
    const faces: (Box & { a: Actor })[] = [];
    // 名前の札の範囲（吹き出しはこれも避ける。x は中央、y は下端）
    const tags: { id: string; x: number; y: number; w: number; h: number; el: HTMLDivElement; keep: number }[] = [];
    for (const a of this.actors.values()) {
      const p = a.p;
      const sel = this.selected === p.id;
      // 押せる場所
      if (a.screen && !a.hidden) {
        const h = a.screen.hit;
        faces.push({ a, x: a.screen.x * s, y: (a.screen.top + 20) * s, w: 22 * s, h: 20 * s });
        a.hit.style.display = "";
        a.hit.style.left = `${h.x * s}px`;
        a.hit.style.top = `${h.y * s}px`;
        a.hit.style.width = `${h.w * s}px`;
        a.hit.style.height = `${h.h * s}px`;
        const label = `${p.name} @${p.handle}・${p.role}`;
        if (a.hit.dataset.l !== label) {
          a.hit.dataset.l = label;
          const tag = a.hit.querySelector(".of-tag");
          if (tag) tag.textContent = label;
          a.hit.setAttribute("aria-label", `${p.name}（${p.role}）`);
        }
      } else a.hit.style.display = "none";
      // 名前の札
      let ax: number;
      let ay: number;
      let label = p.name;
      let off = false;
      if (a.hidden) {
        if (!a.desk || p.state !== "中断中") {
          a.nm.style.display = "none";
          a.bub.style.display = "none";
          continue;
        }
        const [sx, sy] = this.iso(...a.desk.seat);
        ax = sx;
        ay = sy - 30;
        label = `${p.name}・中断中`;
        off = true;
      } else if (a.screen) {
        ax = a.screen.x;
        ay = a.screen.top - 2;
      } else {
        a.nm.style.display = "none";
        a.bub.style.display = "none";
        continue;
      }
      const showName = this.names === "always" || this.hovered === p.id || sel;
      // 対応待ち・停止中は、名前の札を出しているときは札に添える（吹き出しにすると隣の人と紛れる）
      const stateShown = !a.hidden && SHOW_STATE.includes(p.state) && p.position !== "ceo";
      if (showName && stateShown) label = `${p.name}・${p.state}`;
      a.nm.style.display = showName ? "block" : "none";
      if (showName) {
        if (a.nm.textContent !== label) a.nm.textContent = label;
        a.nm.style.background = off ? "" : ROLE_BG[p.position];
        a.nm.style.borderColor = off ? "" : stateShown ? "var(--text-2)" : ROLE_LINE[p.position];
        a.nm.classList.toggle("off", off);
        a.nm.classList.toggle("attn", stateShown);
        // 札の左端の点：作業中は緑、作業していないときはグレー（縮めて見ても誰が作業中か分かるように。CEOには付けない）
        a.nm.classList.toggle("dot", p.position !== "ceo");
        a.nm.classList.toggle("work", !off && showsWorking(p.state, p.position));
        a.nm.classList.toggle("sel", sel);
        a.nm.style.left = `${ax * s}px`;
        a.nm.style.top = `${ay * s}px`;
        // 重なったときに残す順：選択中、指している人、状態を添えた札、作業中の人、手前の人
        const working = !off && showsWorking(p.state, p.position);
        const keep = sel ? 4 : this.hovered === p.id ? 3 : stateShown ? 2 : working ? 1 : 0;
        tags.push({ id: p.id, x: ax * s, y: ay * s, w: a.nm.offsetWidth, h: a.nm.offsetHeight, el: a.nm, keep });
      }
      // 吹き出し（Messageの文面。対応待ち・停止中は状態名）
      let b = a.bubble && this.T < a.bubble.until && !a.hidden ? a.bubble : null;
      if (!b && this.bubbles && !showName && stateShown && a.sitting && !a.lock)
        b = { kind: "st", text: p.state, start: 0, until: 0 };
      a.bub.style.display = b ? "block" : "none";
      if (b) {
        const k = b.kind + b.text + b.start;
        if (a.bub.dataset.k !== k) {
          a.bub.dataset.k = k;
          a.bub.className = `of-bub${b.kind === "msg" ? " mail" : b.kind === "st" ? " st" : ""}${b.wrap ? " wrap" : ""}`;
          a.bub.innerHTML = `<span class="tx">${
            (b.kind === "msg" ? MAIL : "") +
            esc(b.text).replace(/@[A-Za-z0-9._-]+/g, (m) => `<span class="mention">${m}</span>`)
          }</span>`;
          a.bubShift = null;
        }
        vis.push({
          a,
          start: b.start,
          x: ax * s,
          y: ay * s - (showName ? 22 : 6),
          w: a.bub.offsetWidth,
          h: a.bub.offsetHeight,
        });
      } else a.bub.dataset.k = "";
    }
    // 名前の札どうしが重なったら、残す順の低い札を隠す（指すと出る。状態を添えた札は隠さない。作業中の札は何もしていない人の札より先に残す）
    tags.sort((a, c) => c.keep - a.keep || c.y - a.y);
    const shown: typeof tags = [];
    const over = (a: (typeof tags)[number], c: (typeof tags)[number]) =>
      Math.abs(a.x - c.x) < (a.w + c.w) / 2 + 2 && Math.abs(a.y - c.y) < (a.h + c.h) / 2;
    for (const t of tags) {
      if (t.keep <= 1 && shown.some((c) => over(t, c))) t.el.style.display = "none";
      else shown.push(t);
    }
    tags.length = 0;
    tags.push(...shown);
    // 吹き出しは先に出たものから置く。しっぽで話している社員を指したまま、重ならない近い場所を選ぶ
    vis.sort((a, c) => a.start - c.start);
    const places = placeBubbles(
      vis.map((q) => ({ x: q.x, y: q.y, w: q.w, h: q.h, prev: q.a.bubShift })),
      ow,
      (i) => {
        const self = vis[i]?.a;
        return [
          ...faces.filter((f) => f.a !== self).map((f) => ({ ...f, weight: 0.2 })),
          ...tags.filter((t) => t.id !== self?.p.id).map((t) => ({ ...t, weight: 0.05 })),
        ];
      },
    );
    places.forEach((b, i) => {
      const a = vis[i]?.a;
      if (!a) return;
      a.bubShift = { dx: b.dx, lift: b.lift };
      a.bub.style.left = `${b.x}px`;
      a.bub.style.top = `${b.y}px`;
      // 上げた吹き出しは奥に重ねる（伸ばしたしっぽが、ほかの吹き出しの文字にかからないように）
      a.bub.style.zIndex = `${Math.max(0, 100 - b.lift)}`;
      a.bub.style.setProperty("--tail", `${b.tail}px`);
      a.bub.style.setProperty("--lift", `${b.lift}px`);
    });
    this.placePop();
  }

  /** 選んだ社員の詳細の位置（追いかけている間は画面上の同じ場所に置き、歩いても揺れないようにする） */
  private placePop() {
    const el = this.popEl;
    const a = this.selected ? this.actors.get(this.selected) : undefined;
    if (!el || !a) return;
    const v = this.hooks.visible();
    let fx: number;
    let fy: number;
    let s: number;
    if (this.cam) {
      s = this.cam.s;
      [fx, fy] = this.camFocus(v);
    } else {
      s = this.scale;
      const [wx, wy] = this.iso(...(a.hidden ? this.homeOf(a) : a.pos));
      fx = wx * s + this.panX;
      fy = (wy - 24) * s + this.panY;
    }
    const w = el.offsetWidth || 264;
    const ax = fx - 12 * s;
    const aw = 24 * s;
    const ay = fy - 18 * s;
    let left = ax + aw + 12;
    if (left + w > v.w - 8) left = ax - w - 12;
    left = Math.max(8, Math.min(v.w - 8 - w, left));
    const top = Math.max(8, Math.min(v.h - 8 - el.offsetHeight, ay - 8));
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
  }

  // ---------- 表示位置と拡大率 ----------

  protected applyView() {
    this.office.style.transform = `translate(${Math.round(this.panX)}px, ${Math.round(this.panY)}px)`;
    const w = Math.round(this.L.W * this.scale);
    const h = Math.round(this.L.H * this.scale);
    if (this.cv.style.width !== `${w}px` || this.cv.style.height !== `${h}px`) {
      this.cv.style.width = `${w}px`;
      this.cv.style.height = `${h}px`;
      this.office.style.width = `${w}px`;
      this.office.style.height = `${h}px`;
      this.office.classList.toggle("compact", this.scale < 0.75);
      this.cv.classList.toggle("smooth", this.scale < 1);
    }
  }

  private fitView() {
    const a = this.hooks.visible();
    const room = this.startArea ? this.L.deptRooms.find((r) => r.deptId === this.startArea) : undefined;
    if (room) {
      // 部署の部屋に寄せる（部屋の床と奥の壁が入るように）
      const pts = [
        this.iso(room.x0, 0, WH0),
        this.iso(room.x0 + room.w, 0, WH0),
        this.iso(room.x0, BY),
        this.iso(room.x0 + room.w, BY),
      ];
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      const w = Math.max(...xs) - Math.min(...xs);
      const h = Math.max(...ys) - Math.min(...ys);
      const s = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Math.min((a.w - 48) / w, (a.h - 48) / h)));
      const cx = (Math.max(...xs) + Math.min(...xs)) / 2;
      const cy = (Math.max(...ys) + Math.min(...ys)) / 2;
      return { s, x: a.w / 2 - cx * s, y: a.h / 2 - cy * s };
    }
    let s = Math.min((a.w - 48) / this.L.W, (a.h - 48) / this.L.H);
    if (s >= 1) s = Math.floor(s * 4) / 4;
    s = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, s));
    return { s, x: (a.w - this.L.W * s) / 2, y: (a.h - this.L.H * s) / 2 };
  }

  /** 全体が見えるように置く */
  fit() {
    const v = this.fitView();
    this.scale = v.s;
    this.panX = v.x;
    this.panY = v.y;
    if (this.selected) this.savedView = v;
    else this.cam = null;
    this.applyView();
  }

  private stopFollow() {
    if (this.selected) this.select(null);
    this.cam = null;
    this.savedView = null;
  }

  private zoomAt(ns: number, cx: number, cy: number) {
    this.viewTouched = true;
    this.stopFollow();
    const s = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, ns));
    this.panX = cx - ((cx - this.panX) * s) / this.scale;
    this.panY = cy - ((cy - this.panY) * s) / this.scale;
    this.scale = s;
    this.applyView();
  }

  private camFocus(a: { w: number; h: number }): Pt {
    return [a.w * 0.38, a.h * 0.55];
  }

  protected camTick(dt: number) {
    if (this.selected) {
      const a = this.actors.get(this.selected);
      if (!a) {
        this.stopFollow();
        return;
      }
      const [wx, wy] = this.iso(...(a.hidden ? this.homeOf(a) : a.pos));
      const v = this.hooks.visible();
      const s = Math.min(ZOOM_MAX, (this.savedView?.s ?? this.scale) * 2);
      const [fx, fy] = this.camFocus(v);
      this.cam = { s, x: fx - wx * s, y: fy - (wy - 24) * s };
    }
    if (!this.cam) return;
    const k = this.motion ? Math.min(1, dt * 6) : 1;
    this.scale += (this.cam.s - this.scale) * k;
    this.panX += (this.cam.x - this.panX) * k;
    this.panY += (this.cam.y - this.panY) * k;
    if (
      !this.selected &&
      Math.abs(this.scale - this.cam.s) < 0.002 &&
      Math.abs(this.panX - this.cam.x) < 0.5 &&
      Math.abs(this.panY - this.cam.y) < 0.5
    ) {
      this.scale = this.cam.s;
      this.panX = this.cam.x;
      this.panY = this.cam.y;
      this.cam = null;
    }
    this.applyView();
  }

  private readonly onWheel = (e: WheelEvent) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const r = this.vp.getBoundingClientRect();
      this.zoomAt(this.scale * Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
    } else {
      this.stopFollow();
      this.panX -= e.deltaX;
      this.panY -= e.deltaY;
      this.viewTouched = true;
      this.applyView();
    }
  };

  /** 画面に触れている指（タッチ）。2本になったら拡大・縮小する */
  protected readonly touches = new Map<number, Pt>();
  private pinch: { s: number; panX: number; panY: number; mid: [number, number]; dist: number } | null = null;
  /** 最後に押したのが指（タッチ・ペン）か。指なら、押した位置に最も近い社員を選ぶ */
  private touchInput = false;

  protected local(e: { clientX: number; clientY: number }): Pt {
    const r = this.vp.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private pinchStart() {
    const [a, b] = [...this.touches.values()] as [Pt, Pt];
    this.pinch = {
      s: this.scale,
      panX: this.panX,
      panY: this.panY,
      mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2],
      dist: Math.hypot(a[0] - b[0], a[1] - b[1]),
    };
    this.drag = null;
  }

  private readonly onDown = (e: PointerEvent) => {
    this.touchInput = e.pointerType !== "mouse";
    if (e.pointerType === "touch") {
      // 指：社員や物の上から始めても動かせる（押して離しただけなら、その社員や物を押したことになる）
      if ((e.target as HTMLElement).closest(".of-plaque, .of-pop, .of-back, .of-zoom")) return;
      if (e.target !== this.vp && !this.office.contains(e.target as Node)) return;
      this.touches.set(e.pointerId, this.local(e));
      if (this.touches.size === 2) {
        this.pinchStart();
        this.moved = true;
        return;
      }
      if (this.touches.size > 2) return;
      this.moved = false;
      this.drag = { x: e.clientX, y: e.clientY, px: this.panX, py: this.panY, moved: false };
      return;
    }
    if (e.button !== 0 && e.button !== 1) return;
    if ((e.target as HTMLElement).closest(".of-hit, .of-plaque, .of-pop, .of-back, .of-zoom")) return;
    if (e.target !== this.vp && !this.office.contains(e.target as Node)) return;
    this.drag = { x: e.clientX, y: e.clientY, px: this.panX, py: this.panY, moved: false };
    this.vp.setPointerCapture(e.pointerId);
  };

  private readonly onMove = (e: PointerEvent) => {
    if (this.touches.has(e.pointerId)) {
      this.touches.set(e.pointerId, this.local(e));
      if (this.pinch && this.touches.size === 2) {
        const [a, b] = [...this.touches.values()] as [Pt, Pt];
        const v = pinchView(this.pinch, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], Math.hypot(a[0] - b[0], a[1] - b[1]), [
          ZOOM_MIN,
          ZOOM_MAX,
        ]);
        this.stopFollow();
        this.viewTouched = true;
        this.scale = v.s;
        this.panX = v.panX;
        this.panY = v.panY;
        this.applyView();
        return;
      }
    }
    const d = this.drag;
    if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < (e.pointerType === "mouse" ? 4 : 8)) return;
    if (!d.moved) {
      d.moved = true;
      this.stopFollow();
      this.vp.classList.add("panning");
    }
    this.panX = d.px + e.clientX - d.x;
    this.panY = d.py + e.clientY - d.y;
    this.viewTouched = true;
    this.applyView();
  };

  private moved = false;
  private readonly onUp = (e: PointerEvent) => {
    if (this.touches.has(e.pointerId)) {
      this.touches.delete(e.pointerId);
      if (this.pinch) {
        // 2本指を離したあと、残った1本で続けて動かせるようにする
        this.pinch = null;
        const rest = [...this.touches.entries()][0];
        if (rest) {
          const r = this.vp.getBoundingClientRect();
          const [x, y] = rest[1];
          this.drag = { x: x + r.left, y: y + r.top, px: this.panX, py: this.panY, moved: true };
        } else this.drag = null;
        this.moved = true;
        this.vp.classList.remove("panning");
        return;
      }
      if (this.touches.size > 0) return;
    }
    this.moved = e.pointerType === "mouse" ? Boolean(this.drag?.moved) : this.moved || Boolean(this.drag?.moved);
    this.drag = null;
    this.vp.classList.remove("panning");
  };

  /**
   * 押したとき（クリックより先に受け取る）。動かした後のクリックは、社員や物を押したことにしない。
   * 指で押したときは、押した位置から44pt四方の範囲で最も近い社員を選ぶ（絵が小さくても1回で選べるように）
   */
  private readonly onClickCapture = (e: MouseEvent) => {
    const t = e.target as HTMLElement;
    if (t.closest(".of-plaque, .of-pop, .of-back, .of-zoom")) return;
    if (t !== this.vp && !this.office.contains(t)) return;
    if (this.moved) {
      e.stopPropagation();
      e.preventDefault();
      this.moved = false;
      return;
    }
    if (!this.touchInput) return;
    const id = this.personAt(...this.local(e));
    if (!id) return;
    e.stopPropagation();
    e.preventDefault();
    this.select(id);
  };

  /** 画面の位置（ビューポートの座標）から、44pt四方の範囲で最も近い社員 */
  personAt(x: number, y: number): string | undefined {
    const s = this.scale;
    const targets: PickTarget[] = [];
    for (const a of this.actors.values()) {
      if (!a.screen || a.hidden) continue;
      const h = a.screen.hit;
      targets.push({ id: a.p.id, x: h.x * s + this.panX, y: h.y * s + this.panY, w: h.w * s, h: h.h * s });
    }
    return pickNearest(targets, x, y);
  }

  /** 空いている場所を押すと全体に戻る */
  private readonly onBlankClick = (e: MouseEvent) => {
    if (e.defaultPrevented) return;
    if ((e.target as HTMLElement).closest(".of-hit, .of-plaque, .of-pop, .of-back, .of-zoom")) return;
    if (e.target !== this.vp && !this.office.contains(e.target as Node)) return;
    if (this.selected) this.select(null);
  };

  private readonly onResize = () => {
    if (!this.viewTouched && !this.selected) this.fit();
  };

  /** 全体を表示する（選んでいる社員があれば全体に戻る） */
  showAll() {
    this.viewTouched = false;
    if (this.selected) {
      this.savedView = this.fitView();
      this.select(null);
      return;
    }
    this.cam = this.fitView();
  }

  /** 拡大・縮小（ボタンとキーボード操作用） */
  zoomStep(dir: 1 | -1) {
    const a = this.hooks.visible();
    this.zoomAt(this.scale * (dir > 0 ? 1.25 : 0.8), a.w / 2, a.h / 2);
  }
}

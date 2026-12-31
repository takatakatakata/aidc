import { SEAT_ROWS, seatNumber, seatPosition } from "@aidc/shared";
import {
  type Arrangement,
  arrangementOf,
  deptIn,
  layoutInput,
  moveDept,
  moveMember,
  refit,
  sameArrangement,
  sitterOf,
} from "./arrange.ts";
import { type Actor, type OfficeDept, OfficeEngine, type OfficeHooks, type OfficePerson } from "./engine.ts";
import { Hanging, heldScale } from "./hang.ts";
import { BY, deskAt, isoOf, K, type Pt, type RoomInfo, TH, TW, WH0 } from "./layout.ts";

// レイアウトの変更（要件 Q133）：ふだんのオフィスに、部署の部屋と社員の席を入れ替える状態を足す。
// 変更中は全員を席に座らせて止め、社員と部署の札をつかんで動かせるようにする。保存するまで、動かした分はここだけに持つ。

type Held = { t: "person" | "dept"; id: string };
type Target = { room: number } | { seat: number };
type Corner = [number, number, number];

export interface LayoutHooks {
  /** 案内の文を変える（空ならふだんの案内） */
  onSay(text: string): void;
  /** 動かした、または元に戻した */
  onChange(): void;
  /** 何もつかんでいないときに Esc を押した、または「レイアウトを変更」をもう一度押した */
  onLeave(): void;
}

const NS = "http://www.w3.org/2000/svg";
const GRIP =
  '<svg class="i of-grip" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01"/></svg>';
const FIXED = "CEO、相談役、部長の席は動かせません";
const UNASSIGNED = "未配属の社員は、人事で部署に配属すると席が決まります";
const ARROWS: Record<string, Pt> = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] };
/** 画面の端に近づけたときに表示位置を動かす範囲（pt）と速さ（pt/秒） */
const EDGE = 64;
const EDGE_SPEED = 900;

export class LayoutEngine extends OfficeEngine {
  private editing = false;
  /** 保存の返事を待っている間は、動かせなくする */
  private paused = false;
  private listen: LayoutHooks | null = null;
  /** 保存されている部署と社員 */
  private live: { depts: OfficeDept[]; people: OfficePerson[] } = { depts: [], people: [] };
  private draft: Arrangement = { rooms: new Map(), seats: new Map() };
  private history: Arrangement[] = [];
  /** 変更中は、部屋を空けても部屋の数を減らさない */
  private keepRooms = 0;
  /** 変更を終えたときに戻す、動きの設定 */
  private motionAfter = true;

  private held: Held | null = null;
  private dragging = false;
  /** 押した社員・札（動かし始めたらつかむ） */
  private cand: (Held & { x: number; y: number; pid: number; slop: number }) | null = null;
  /** 押した、何もない場所か動かせない社員 */
  private blank: { x: number; y: number; pid: number; note: string } | null = null;
  private ptr: Pt = [0, 0];
  private target: Target | null = null;
  /** 置けない理由 */
  private deny = "";
  private byKeyboard = false;
  /** 指していてつかめるもの */
  private hot: Held | null = null;
  /** 入れ替えた直後に枠で示すもの */
  private done: { ids: string[]; until: number } = { ids: [], until: 0 };
  private swallow = false;
  private hang: Hanging | null = null;

  private readonly svg: SVGSVGElement;
  private readonly ghost: HTMLDivElement;
  private readonly tip: HTMLDivElement;

  constructor(vp: HTMLElement, hooks: OfficeHooks) {
    super(vp, hooks);
    this.svg = document.createElementNS(NS, "svg");
    this.svg.setAttribute("class", "of-edit");
    this.svg.setAttribute("aria-hidden", "true");
    this.office.append(this.svg);
    this.ghost = document.createElement("div");
    this.ghost.className = "of-ghost";
    this.ghost.setAttribute("aria-hidden", "true");
    this.tip = document.createElement("div");
    this.tip.className = "of-tip";
    this.tip.setAttribute("aria-hidden", "true");
    vp.append(this.ghost, this.tip);
  }

  override destroy() {
    this.finish(false);
    this.ghost.remove();
    this.tip.remove();
    super.destroy();
  }

  // ---------- 始める・終える ----------

  begin(hooks: LayoutHooks) {
    if (this.editing) return;
    this.select(null);
    this.listen = hooks;
    this.draft = arrangementOf(this.live.depts, this.live.people);
    this.history = [];
    this.keepRooms = super.roomTotal(this.live.depts);
    this.motionAfter = this.motion;
    this.editing = true;
    this.paused = false;
    this.motion = false;
    this.quiet();
    for (const a of this.actors.values()) {
      a.lock = false;
      a.bubble = null;
      a.alertUntil = 0;
      this.resetPlan(a);
      this.settle(a);
    }
    this.vp.classList.add("editing");
    this.markPlaques();
    window.addEventListener("pointerdown", this.onEditDown, true);
    window.addEventListener("pointermove", this.onEditMove, true);
    window.addEventListener("pointerup", this.onEditUp, true);
    window.addEventListener("pointercancel", this.onEditCancel, true);
    window.addEventListener("click", this.onEditClick, true);
    window.addEventListener("keydown", this.onEditKey, true);
  }

  /** 変更を終える。keep なら動かした分を残し（保存したとき）、そうでなければ元に戻す */
  finish(keep: boolean) {
    if (!this.editing) return;
    this.clearDrag();
    this.held = null;
    this.target = null;
    this.hot = null;
    this.done = { ids: [], until: 0 };
    if (keep) this.live = this.arranged();
    this.editing = false;
    this.listen = null;
    this.history = [];
    this.keepRooms = 0;
    window.removeEventListener("pointerdown", this.onEditDown, true);
    window.removeEventListener("pointermove", this.onEditMove, true);
    window.removeEventListener("pointerup", this.onEditUp, true);
    window.removeEventListener("pointercancel", this.onEditCancel, true);
    window.removeEventListener("click", this.onEditClick, true);
    window.removeEventListener("keydown", this.onEditKey, true);
    this.vp.classList.remove("editing");
    this.svg.replaceChildren();
    this.tip.style.display = "none";
    this.motion = this.motionAfter;
    this.quiet();
    // 歩いて席に戻らせず、そのまま置き直す
    this.relaid = true;
    super.setData(this.live.depts, this.live.people);
  }

  /** 「レイアウトを変更」をもう一度押した */
  leave() {
    this.listen?.onLeave();
  }

  /** 動かした分があるか */
  get dirty() {
    return this.editing && !sameArrangement(this.draft, arrangementOf(this.live.depts, this.live.people));
  }
  get canUndo() {
    return this.history.length > 0;
  }

  undo() {
    const last = this.history.pop();
    if (!last) return;
    this.hold(null);
    this.draft = refit(last, this.live.depts, this.live.people);
    this.done = { ids: [], until: 0 };
    this.redraw();
    this.listen?.onChange();
    this.listen?.onSay("1つ前に戻しました");
  }

  /** 保存する形にし、返事が来るまで動かせないようにする */
  submit(version: number) {
    this.letGo();
    this.paused = true;
    return layoutInput(this.draft, version);
  }
  /** 保存できなかったので、続けて動かせるようにする */
  resume() {
    this.paused = false;
  }

  private quiet() {
    this.planes.length = 0;
    this.queue.length = 0;
    this.busySpots.clear();
  }

  // ---------- 部署と社員 ----------

  override setData(depts: OfficeDept[], people: OfficePerson[]) {
    this.live = { depts, people };
    if (!this.editing) return super.setData(depts, people);
    // 変更中に人や部署が増減しても、動かした分は保つ
    this.draft = refit(this.draft, depts, people);
    this.keepRooms = Math.max(this.keepRooms, super.roomTotal(depts));
    this.redraw();
    const h = this.held ?? this.cand;
    if (h && !(h.t === "dept" ? this.draft.rooms : this.draft.seats).has(h.id)) this.letGo();
    this.listen?.onChange();
  }

  /** 動かした分を当てはめた、部署と社員 */
  private arranged() {
    return {
      depts: this.live.depts.map((d) => ({ ...d, room: this.draft.rooms.get(d.id) ?? d.room })),
      people: this.live.people.map((p) => ({ ...p, seat: this.draft.seats.get(p.id)?.seat ?? null })),
    };
  }
  private redraw() {
    const { depts, people } = this.arranged();
    super.setData(depts, people);
  }

  protected override roomTotal(depts: OfficeDept[]) {
    return Math.max(this.keepRooms ?? 0, super.roomTotal(depts));
  }

  override setOptions(o: Parameters<OfficeEngine["setOptions"]>[0]) {
    if (!this.editing || o.motion === undefined) return super.setOptions(o);
    const { motion, ...rest } = o;
    this.motionAfter = motion && !this.reduced;
    super.setOptions(rest);
  }

  protected override queueMessage(m: Parameters<OfficeEngine["queueMessage"]>[0]) {
    super.queueMessage(m);
    if (this.editing) this.queue.length = 0;
  }

  protected override updatePlaques() {
    super.updatePlaques();
    this.markPlaques();
  }
  /** 変更中は、部署の札につまみを付け、名前を「〇〇の部屋」と読ませる */
  private markPlaques() {
    for (const d of this.depts) {
      const el = this.plaqueEls.get(d.id);
      if (!el) continue;
      const grip = el.querySelector(".of-grip");
      if (this.editing) {
        if (!grip) el.insertAdjacentHTML("afterbegin", GRIP);
        el.title = "";
        el.setAttribute("aria-label", `${d.name}の部屋`);
      } else {
        grip?.remove();
        el.title = `${d.name}の部屋をMessageで開く`;
        el.removeAttribute("aria-label");
      }
    }
  }

  /** 変更中は、中断中の社員も席に出す（淡く描く） */
  protected override settle(a: Actor) {
    super.settle(a);
    if (!this.editing || a.p.state !== "中断中" || !a.desk) return;
    a.hidden = false;
    a.pos = [...a.desk.seat];
    a.sitting = true;
    a.sitAt = a.desk;
    a.act = "rest";
    a.face = { back: false, side: -1 };
  }

  protected override drawPerson(a: Actor) {
    // つかんでいる人の席は空ける（押せる範囲と名前の札は残す）
    if (this.dragging && this.held?.id === a.p.id) this.gx.globalAlpha = 0;
    else if (this.editing && a.p.state === "中断中") this.gx.globalAlpha = 0.45;
    super.drawPerson(a);
    this.gx.globalAlpha = 1;
  }

  private nameOf(h: Held) {
    const list: { id: string; name: string }[] = h.t === "dept" ? this.live.depts : this.live.people;
    return list.find((x) => x.id === h.id)?.name ?? "";
  }

  // ---------- 行き先 ----------

  private roomOfDept(id: string): RoomInfo | undefined {
    return this.L.deptRooms.find((r) => r.deptId === id);
  }
  /** 社員の部署の部屋と、いまの席 */
  private seatOf(id: string): { room: RoomInfo; seat: number } | null {
    const s = this.draft.seats.get(id);
    const room = s && this.roomOfDept(s.dept);
    return s && room ? { room, seat: s.seat } : null;
  }

  private roomAtPoint(wx: number, wy: number): RoomInfo | undefined {
    const L = this.L;
    const a = (wx - L.OX) / TW;
    const b = (wy - L.OY) / TH;
    let fx = (a + b) / 2;
    const fy = (b - a) / 2;
    if (fy < 0) {
      // 奥の壁と、その上の札
      if (wy < L.OY + a * TH - (WH0 + 24) * K) return undefined;
      fx = a;
    } else if (fy > BY) return undefined;
    return L.deptRooms.find((r) => fx >= r.x0 && fx < r.x0 + r.w);
  }

  private seatAtPoint(room: RoomInfo, wx: number, wy: number): number | undefined {
    let best: { d: number; seat: number } | undefined;
    room.desks.forEach((s, i) => {
      const [cx, cy] = isoOf(this.L, s.x + 1.2, s.y, 8);
      const d = Math.hypot(wx - cx, (wy - cy) * 1.4);
      if (d < 46 && (!best || d < best.d)) best = { d, seat: seatNumber(Math.floor(i / room.cols), i % room.cols) };
    });
    return best?.seat;
  }

  /** 画面の位置から行き先を決める */
  private aim(x: number, y: number) {
    this.target = null;
    this.deny = "";
    const h = this.held;
    if (!h) return;
    // ぶら下げた社員は、つまんだ所ではなく体の真ん中の下で決める
    const k = h.t === "person" && this.dragging ? heldScale(this.scale) : 0;
    const wx = (x - 6 * k - this.panX) / this.scale;
    const wy = (y + 10 * k - this.panY) / this.scale;
    const room = this.roomAtPoint(wx, wy);
    if (h.t === "dept") {
      if (room && room.deptId !== h.id) this.target = { room: room.index };
      return;
    }
    const own = this.seatOf(h.id);
    if (!own) return;
    const seat = this.seatAtPoint(own.room, wx, wy);
    if (seat !== undefined) {
      if (seat !== own.seat) this.target = { seat };
    } else if (room && room !== own.room)
      this.deny = room.deptId ? "ほかの部署には移せません" : "空き部屋には移せません";
  }

  /** 行き先にいる部署か社員（空いていれば null） */
  private other(h: Held, t: Target): Held | null {
    if ("room" in t) {
      const id = deptIn(this.draft, t.room);
      return id ? { t: "dept", id } : null;
    }
    const dept = this.draft.seats.get(h.id)?.dept;
    const id = dept ? sitterOf(this.draft, dept, t.seat) : null;
    return id ? { t: "person", id } : null;
  }

  /** 置くとどうなるか、または置けない理由 */
  private aimText(): string {
    const h = this.held;
    if (!h) return "";
    if (!this.target) return this.deny;
    const o = this.other(h, this.target);
    return o ? `${this.nameOf(o)}と入れ替え` : h.t === "dept" ? "空き部屋へ移す" : "空席へ移す";
  }

  private put() {
    const h = this.held;
    const t = this.target;
    if (!h || !t) return;
    const o = this.other(h, t);
    this.history.push(this.draft);
    this.draft = "room" in t ? moveDept(this.draft, h.id, t.room) : moveMember(this.draft, h.id, t.seat);
    const name = this.nameOf(h);
    this.held = null;
    this.target = null;
    this.redraw();
    this.done = { ids: [h.id, ...(o ? [o.id] : [])], until: performance.now() + 1400 };
    this.listen?.onChange();
    this.listen?.onSay(
      o ? `${name}と${this.nameOf(o)}を入れ替えました` : `${name}を${h.t === "dept" ? "空き部屋" : "空席"}へ移しました`,
    );
    // 部屋を動かすと札を作り直すので、キーボードの位置を戻す
    if (h.t === "dept" && this.byKeyboard) this.plaqueEls.get(h.id)?.focus();
  }

  private hold(h: Held | null, note = "") {
    this.held = h;
    this.target = null;
    this.deny = "";
    this.listen?.onSay(h ? `${this.nameOf(h)}の移動先を選びます` : note);
  }

  /** 動かしている途中の表示を片付ける */
  private clearDrag() {
    this.cand = null;
    this.blank = null;
    this.dragging = false;
    this.hang = null;
    this.ghost.replaceChildren();
    this.ghost.style.display = "none";
    this.vp.classList.remove("grabbing");
  }
  /** つかむのをやめて、元の場所に戻す */
  private letGo() {
    this.clearDrag();
    if (this.held) this.hold(null);
  }

  // ---------- マウスと指 ----------
  // ふだんの操作（移動・選択）より先に受け取る。何もない場所の操作は、そのままふだんの処理に渡す

  private inOffice(e: Event) {
    const t = e.target as Element;
    return this.vp.contains(t) && !t.closest(".of-zoom");
  }
  private plaqueAt(t: Element): Held | null {
    const el = t.closest(".of-plaque");
    if (el) for (const [id, x] of this.plaqueEls) if (x === el && this.draft.rooms.has(id)) return { t: "dept", id };
    return null;
  }
  private pick(e: PointerEvent): { on: Held | null; note: string } {
    const t = e.target as Element;
    if (t.closest(".of-plaque")) return { on: this.plaqueAt(t), note: "" };
    const hit = t.closest(".of-hit");
    // 指では、押した位置に最も近い社員を選ぶ（絵が44ptより小さくても選べるように）
    const id =
      e.pointerType === "mouse"
        ? hit && [...this.actors.values()].find((a) => a.hit === hit)?.p.id
        : this.personAt(...this.local(e));
    if (!id) return { on: null, note: "" };
    return this.draft.seats.has(id) ? { on: { t: "person", id }, note: "" } : { on: null, note: this.fixedNote(id) };
  }
  private fixedNote(id: string) {
    const p = this.live.people.find((x) => x.id === id);
    if (!p) return "";
    return (p.position === "member" || p.position === "manager") && !p.departmentId ? UNASSIGNED : FIXED;
  }

  private readonly onEditDown = (e: PointerEvent) => {
    if (!this.inOffice(e) || (e.pointerType === "mouse" && e.button !== 0)) return;
    this.byKeyboard = false;
    if (this.cand || this.blank) {
      // 2本目の指：つかむのをやめて、ふだんの拡大・縮小に渡す
      if (this.cand && e.pointerType === "touch") this.touches.set(this.cand.pid, [this.cand.x, this.cand.y]);
      this.letGo();
      return;
    }
    const [x, y] = this.local(e);
    this.ptr = [x, y];
    const { on, note } = this.pick(e);
    if (on && !this.paused) {
      this.cand = { ...on, x, y, pid: e.pointerId, slop: e.pointerType === "mouse" ? 4 : 8 };
      e.stopPropagation();
      if (e.pointerType === "mouse") e.preventDefault();
      return;
    }
    this.blank = { x, y, pid: e.pointerId, note };
  };

  private readonly onEditMove = (e: PointerEvent) => {
    const [x, y] = this.local(e);
    const c = this.cand;
    if (c?.pid === e.pointerId) {
      e.stopPropagation();
      this.ptr = [x, y];
      if (!this.dragging && Math.hypot(x - c.x, y - c.y) >= c.slop) {
        this.hold({ t: c.t, id: c.id });
        this.dragging = true;
        this.vp.classList.add("grabbing");
        this.showGhost(c);
      }
      if (this.dragging) this.aim(x, y);
      return;
    }
    if (e.pointerType !== "mouse" || this.blank) return;
    this.hot = this.inOffice(e) ? this.pick(e).on : null;
    if (this.byKeyboard) return;
    this.ptr = [x, y];
    if (this.held) this.aim(x, y);
  };

  private readonly onEditUp = (e: PointerEvent) => {
    const [x, y] = this.local(e);
    const c = this.cand;
    if (c?.pid === e.pointerId) {
      e.stopPropagation();
      this.ignoreClick();
      if (!this.dragging) {
        this.cand = null;
        this.tap(x, y, c, "");
        return;
      }
      this.aim(x, y);
      const why = this.deny;
      const ok = this.target !== null && this.inside(x, y);
      if (ok) this.put();
      this.clearDrag();
      if (!ok) this.hold(null, why);
      return;
    }
    const b = this.blank;
    if (b?.pid !== e.pointerId) return;
    this.blank = null;
    if (Math.hypot(x - b.x, y - b.y) >= 8) return;
    this.ignoreClick();
    this.tap(x, y, null, b.note);
  };

  private readonly onEditCancel = () => this.letGo();

  /** 画面の外や、下のバーの上で離したら置かない */
  private inside(x: number, y: number) {
    const v = this.hooks.visible();
    return x >= 0 && y >= 0 && x <= this.vp.clientWidth && y <= v.h + 8;
  }
  /** 続けて来るクリックは、キーボードの操作と取り違えないように捨てる */
  private ignoreClick() {
    this.swallow = true;
    setTimeout(() => {
      this.swallow = false;
    }, 0);
  }

  /** 押して離した：つかむ、置く、やめる */
  private tap(x: number, y: number, on: Held | null, note: string) {
    const h = this.held;
    if (!h) {
      if (on) this.hold({ t: on.t, id: on.id });
      else if (note) this.hold(null, note);
      return;
    }
    if (on?.id === h.id) return this.hold(null);
    const own = this.seatOf(h.id);
    const to = on && this.seatOf(on.id);
    const room = on?.t === "dept" ? this.draft.rooms.get(on.id) : undefined;
    if (h.t === "dept" && room !== undefined) this.target = { room };
    else if (h.t === "person" && on?.t === "person" && to && to.room === own?.room) this.target = { seat: to.seat };
    else this.aim(x, y);
    if (this.target) return this.put();
    if (on) return this.hold({ t: on.t, id: on.id });
    this.hold(null, this.deny || note);
  }

  // ---------- キーボード ----------

  /** Enter・スペース（指やマウスのクリックは、上の処理で済んでいる） */
  private readonly onEditClick = (e: MouseEvent) => {
    if (!this.inOffice(e)) return;
    e.stopPropagation();
    e.preventDefault();
    if (this.swallow || this.paused || e.detail !== 0) return;
    this.byKeyboard = true;
    if (this.held) {
      if (this.target) this.put();
      else this.hold(null);
      return;
    }
    const t = e.target as Element;
    const dept = this.plaqueAt(t);
    if (dept) return this.hold(dept);
    const hit = t.closest(".of-hit");
    const id = hit && [...this.actors.values()].find((a) => a.hit === hit)?.p.id;
    if (!id) return;
    if (this.draft.seats.has(id)) this.hold({ t: "person", id });
    else this.hold(null, this.fixedNote(id));
  };

  private readonly onEditKey = (e: KeyboardEvent) => {
    // 上に開いた画面と、Message・入力欄の操作は横取りしない
    if (this.paused || document.querySelector(".scrim, .ph-verify-scrim")) return;
    if ((e.target as Element | null)?.closest?.("input, textarea, select, .msg")) return;
    if (e.key === "Escape") {
      e.stopPropagation();
      if (this.held) this.letGo();
      else this.leave();
      return;
    }
    const h = this.held;
    const dir = ARROWS[e.key];
    if (!h || !dir || this.dragging) return;
    e.preventDefault();
    this.byKeyboard = true;
    const [dx, dy] = dir;
    if (h.t === "dept") {
      const own = this.draft.rooms.get(h.id) as number;
      const n = (this.target && "room" in this.target ? this.target.room : own) + (dx || dy);
      if (n < 0 || n >= this.L.rooms) return;
      this.target = n === own ? null : { room: n };
    } else {
      const own = this.seatOf(h.id);
      if (!own) return;
      const cur = seatPosition(this.target && "seat" in this.target ? this.target.seat : own.seat);
      const col = cur.col + dx;
      const row = cur.row + dy;
      if (col < 0 || col >= own.room.cols || row < 0 || row >= SEAT_ROWS) return;
      const n = seatNumber(row, col);
      this.target = n === own.seat ? null : { seat: n };
    }
    this.deny = "";
    const name = this.nameOf(h);
    this.listen?.onSay(this.target ? `${name}：${this.aimText()}` : `${name}の移動先を選びます`);
  };

  // ---------- 描く ----------

  private showGhost(h: Held) {
    this.ghost.replaceChildren();
    if (h.t === "dept") {
      const el = this.plaqueEls.get(h.id)?.cloneNode(true) as HTMLElement | undefined;
      el?.removeAttribute("style");
      if (el) this.ghost.append(el);
    } else {
      const look = this.actors.get(h.id)?.p.look;
      if (!look) return;
      const now = performance.now();
      const still = this.reduced || !this.motionAfter;
      this.hang = new Hanging((pose) => this.sprite(look, { ...pose, side: -1 }), still, this.ptr[0], now);
      this.hang.draw(now, this.ptr[0], this.scale);
      this.ghost.append(this.hang.el);
    }
    this.ghost.style.display = "block";
  }

  private seatShape(room: RoomInfo, seat: number): Corner[] {
    const s = deskAt(room, seat);
    if (!s) return [];
    return [
      [s.x - 0.15, s.y - 1.25, 0],
      [s.x + 2.55, s.y - 1.25, 0],
      [s.x + 2.55, s.y + 1.15, 0],
      [s.x - 0.15, s.y + 1.15, 0],
    ];
  }
  /** 部屋の床と奥の壁 */
  private roomShape(r: RoomInfo): Corner[] {
    const x1 = r.x0 + r.w;
    return [
      [r.x0, 0, WH0],
      [x1, 0, WH0],
      [x1, 0, 0],
      [x1, BY - 0.15, 0],
      [r.x0, BY - 0.15, 0],
      [r.x0, 0, 0],
    ];
  }
  private shapeOf(id: string): Corner[] {
    const room = this.roomOfDept(id);
    if (room) return this.roomShape(room);
    const own = this.seatOf(id);
    return own ? this.seatShape(own.room, own.seat) : [];
  }
  private targetShape(h: Held, t: Target): Corner[] {
    if ("room" in t) {
      const r = this.L.deptRooms[t.room];
      return r ? this.roomShape(r) : [];
    }
    const own = this.seatOf(h.id);
    return own ? this.seatShape(own.room, t.seat) : [];
  }

  /** 端に近づけると、表示位置を動かす */
  protected override camTick(dt: number) {
    super.camTick(dt);
    if (!this.dragging) return;
    const [x, y] = this.ptr;
    const w = this.vp.clientWidth;
    const h = this.hooks.visible().h;
    const speed = (d: number) => Math.min(1, Math.max(0, (EDGE - d) / EDGE)) * EDGE_SPEED * dt;
    let dx = speed(x) - speed(w - x);
    let dy = speed(y) - speed(h - y);
    // 絵の端が画面の中に入ったら、それ以上は動かさない
    if (dx > 0 && this.panX > 80) dx = 0;
    if (dx < 0 && this.panX + this.L.W * this.scale < w - 80) dx = 0;
    if (dy > 0 && this.panY > 80) dy = 0;
    if (dy < 0 && this.panY + this.L.H * this.scale < h - 80) dy = 0;
    if (!dx && !dy) return;
    this.viewTouched = true;
    this.panX += dx;
    this.panY += dy;
    this.applyView();
    this.aim(x, y);
  }

  protected override placeOverlays() {
    super.placeOverlays();
    if (!this.editing) return;
    this.drawOutlines();
    if (this.dragging) {
      this.ghost.style.left = `${this.ptr[0]}px`;
      this.ghost.style.top = `${this.ptr[1]}px`;
      this.hang?.draw(performance.now(), this.ptr[0], this.scale);
    }
    this.placeTip();
  }

  private drawOutlines() {
    const out: string[] = [];
    const add = (cls: string, shape: Corner[]) => {
      if (shape.length)
        out.push(`<polygon class="${cls}" points="${shape.map((p) => isoOf(this.L, ...p).join(",")).join(" ")}"/>`);
    };
    const h = this.held;
    const t = this.target;
    if (h) {
      // 置ける場所は点線、元の場所は細い線、行き先は太い線
      if (h.t === "dept") {
        for (const r of this.L.deptRooms)
          if (r.deptId !== h.id && !(t && "room" in t && t.room === r.index)) add("can", this.roomShape(r));
      } else {
        const own = this.seatOf(h.id);
        for (let i = 0; own && i < own.room.cols * SEAT_ROWS; i++)
          if (i !== own.seat && !(t && "seat" in t && t.seat === i)) add("can", this.seatShape(own.room, i));
      }
      add("from", this.shapeOf(h.id));
      if (t) add("to", this.targetShape(h, t));
    } else {
      if (this.hot) add("from", this.shapeOf(this.hot.id));
      if (performance.now() < this.done.until) for (const id of this.done.ids) add("to", this.shapeOf(id));
    }
    const box = `0 0 ${this.L.W} ${this.L.H}`;
    if (this.svg.getAttribute("viewBox") !== box) this.svg.setAttribute("viewBox", box);
    const html = out.join("");
    if (this.svg.dataset.k === html && this.svg.childElementCount === out.length) return;
    this.svg.dataset.k = html;
    this.svg.innerHTML = html;
  }

  private placeTip() {
    const h = this.held;
    const text = this.aimText();
    this.tip.style.display = text ? "block" : "none";
    if (!h || !text) return;
    this.tip.textContent = text;
    this.tip.classList.toggle("no", !this.target);
    let [x, y] = this.ptr;
    // 社員は頭の上に出す（下に出すと、行き先の枠を隠す）
    if (h.t === "dept") y += 20;
    else y -= this.dragging ? 32 + 24 * heldScale(this.scale) : 40;
    if (this.byKeyboard && this.target) {
      const pts = this.targetShape(h, this.target).map((p) => isoOf(this.L, ...p));
      x = (pts.reduce((n, p) => n + p[0], 0) / pts.length) * this.scale + this.panX;
      y = Math.max(...pts.map((p) => p[1])) * this.scale + this.panY + 4;
    }
    const half = this.tip.offsetWidth / 2 + 8;
    this.tip.style.left = `${Math.max(half, Math.min(this.vp.clientWidth - half, x))}px`;
    this.tip.style.top = `${Math.max(8, y)}px`;
  }
}

import { firstFreeSeat, MIN_ROOMS } from "@aidc/shared";
import { describe, expect, it } from "vitest";
import { type BubbleBox, MAX_LIFT, overlap, placeBubbles } from "../src/office/bubble.ts";
import {
  areaShape,
  buildLayout,
  deskAt,
  findPath,
  freeAt,
  HY,
  insideShape,
  isoOf,
  type Layout,
  type Pt,
} from "../src/office/layout.ts";
import {
  behaviorOf,
  canChat,
  chatBeats,
  chatKind,
  MESSAGE_WAIT,
  type MotionPerson,
  messageMotion,
  queueStep,
  showsWorking,
  VISIT_WAIT,
} from "../src/office/motion.ts";

const depts = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `d${i}`, name: `部署${i}` }));

/** 経路が壁や家具を通らずに目的地まで届くか（目的地の席のすぐ手前は机に接するので除く） */
function walkable(L: Layout, from: Pt, path: Pt[]) {
  const to = path.at(-1) as Pt;
  let cur = from;
  for (const p of path) {
    const n = Math.ceil(Math.hypot(p[0] - cur[0], p[1] - cur[1]) / 0.1);
    for (let k = 1; k < n; k++) {
      const x = cur[0] + ((p[0] - cur[0]) * k) / n;
      const y = cur[1] + ((p[1] - cur[1]) * k) / n;
      if (Math.hypot(x - to[0], y - to[1]) < 0.75) continue;
      if (!freeAt(L, x, y)) return false;
    }
    cur = p;
  }
  return true;
}

describe("オフィスの配置", () => {
  it("部署が3つに満たないときは空き部屋を足して3部屋にする", () => {
    for (const n of [0, 1, 2, 3]) {
      const L = buildLayout(depts(n));
      expect(L.rooms).toBe(MIN_ROOMS);
      expect(L.deptRooms).toHaveLength(MIN_ROOMS);
      const labels = L.plaques.filter((p) => p.deptId || p.key.startsWith("empty-")).map((p) => p.label);
      expect(labels.filter((l) => l === "空き部屋")).toHaveLength(MIN_ROOMS - n);
    }
  });

  it("空き部屋を挟んで部署を置ける。部屋の幅は部署に付いて動く", () => {
    const L = buildLayout([null, { id: "a", name: "企画部", cols: 5 }, null, { id: "b", name: "開発部" }]);
    expect(L.deptRooms.map((r) => [r.deptId, r.w])).toEqual([
      [null, 10.5],
      ["a", 16.5],
      [null, 10.5],
      ["b", 10.5],
    ]);
    const labels = L.plaques.filter((p) => p.deptId || p.key.startsWith("empty-")).map((p) => p.label);
    expect(labels).toEqual(["空き部屋", "企画部", "空き部屋", "開発部"]);
  });

  it("席の番号は、部屋が右に広がっても同じ行と列の机を指す", () => {
    const three = buildLayout([{ id: "a", name: "a", cols: 3 }]).deptRooms[0];
    const five = buildLayout([{ id: "a", name: "a", cols: 5 }]).deptRooms[0];
    if (!three || !five) throw new Error("部屋がありません");
    for (let seat = 0; seat < 9; seat++) expect(deskAt(five, seat)?.seat).toEqual(deskAt(three, seat)?.seat);
    expect(deskAt(three, 9)).toBeNull();
    // 15席すべてが別の机を指す
    expect(new Set(Array.from({ length: 15 }, (_, i) => deskAt(five, i))).size).toBe(15);
    // 空いた席は前の行の左から埋める（今までの並び）
    const taken = new Set<number>();
    for (const desk of five.desks) {
      const n = firstFreeSeat(taken, 5) as number;
      taken.add(n);
      expect(deskAt(five, n)).toBe(desk);
    }
    expect(firstFreeSeat(taken, 5)).toBeNull();
  });

  it("人事の窓口・資料室を押せる範囲は部屋の形で、部署の部屋の社員や隣の部屋に重ならない", () => {
    for (const n of [3, 6, 10]) {
      const L = buildLayout(depts(n));
      const shape = (k: "hr" | "library") => {
        const a = L.areas.find((x) => x.kind === k);
        if (!a) throw new Error(k);
        return { a, poly: areaShape(L, a) };
      };
      const hr = shape("hr");
      const lib = shape("library");
      // 資料室は手前の列の右端まで（部署が増えると一緒に伸びる）
      expect(lib.a.x1).toBe(L.NX);
      // 部署の部屋の席に座る社員（足元から頭まで）は、どちらの範囲にも入らない
      for (const sl of L.deptRooms.flatMap((r) => [r.boss, ...r.desks]))
        for (const z of [0, 16, 32]) {
          const p = isoOf(L, sl.seat[0], sl.seat[1], z);
          expect(insideShape(hr.poly, p)).toBe(false);
          expect(insideShape(lib.poly, p)).toBe(false);
        }
      // 本棚の上の端と、人事の窓口のカウンターは範囲に入る
      for (let x = 19.6; x < L.NX - 1.5; x += 2.7) expect(insideShape(lib.poly, isoOf(L, x, HY + 0.4, 44))).toBe(true);
      expect(insideShape(hr.poly, isoOf(L, 16, 16.7, 18))).toBe(true);
      // 人事の窓口で待つ位置は資料室に、CEO の席は人事の窓口に入らない
      for (const sp of L.hrSpots) expect(insideShape(lib.poly, isoOf(L, sp[0], sp[1]))).toBe(false);
      expect(insideShape(hr.poly, isoOf(L, L.ceoSlot.seat[0], L.ceoSlot.seat[1]))).toBe(false);
    }
  });

  it("部署が4つ以上のときは奥の列を右に伸ばし、部署の順に左から部屋を置く", () => {
    const three = buildLayout(depts(3));
    const five = buildLayout(depts(5));
    expect(five.rooms).toBe(5);
    expect(five.NX).toBeGreaterThan(three.NX);
    expect(five.W).toBeGreaterThan(three.W);
    expect(five.deptRooms.map((r) => r.deptId)).toEqual(["d0", "d1", "d2", "d3", "d4"]);
    const xs = five.deptRooms.map((r) => r.x0);
    expect([...xs].sort((a, b) => a - b)).toEqual(xs);
    // 部屋ごとに部長の席1つとメンバーの席 3×3
    for (const r of five.deptRooms) {
      expect(r.boss.boss).toBe(true);
      expect(r.desks).toHaveLength(9);
      expect(new Set(r.desks.map((d) => `${d.x},${d.y}`)).size).toBe(9);
    }
  });

  it("どの席にも、人事の窓口の待つ位置にも、廊下の入口から歩いて行ける", () => {
    for (const n of [1, 3, 5]) {
      const L = buildLayout(depts(n));
      const goals: Pt[] = [
        L.ceoSlot.seat,
        L.advSlot.seat,
        ...L.hrSpots,
        ...L.deptRooms.flatMap((r) => [
          r.boss.seat,
          ...r.desks.map((d) => d.seat),
          r.spots.coffee,
          r.spots.books,
          r.spots.window,
          r.spots.books2,
          r.spots.window2,
          r.spots.wbM,
          r.spots.wbB,
        ]),
      ];
      for (const g of goals) {
        const path = findPath(L, L.door, g);
        expect(path.at(-1)).toEqual(g);
        expect(walkable(L, L.door, path), `入口から (${g.join(",")}) へ`).toBe(true);
      }
    }
  });

  it("メンバーの人数に合わせて、その部署の部屋だけを横に広げる（3列・4列・5列）", () => {
    const L = buildLayout([
      { id: "d0", name: "部署0", cols: 3 },
      { id: "d1", name: "部署1", cols: 4 },
      { id: "d2", name: "部署2", cols: 5 },
      { id: "d3", name: "部署3" },
    ]);
    const base = buildLayout(depts(4));
    expect(L.deptRooms.map((r) => r.w)).toEqual([10.5, 13.5, 16.5, 10.5]);
    expect(L.deptRooms.map((r) => r.cols)).toEqual([3, 4, 5, 3]);
    expect(L.NX).toBe(base.NX + 3 + 6);
    // 部屋は隙間なく並び、席は自分の部屋の中に収まる。手前の列（CEO室・人事の窓口）は動かない
    for (const [i, r] of L.deptRooms.entries()) {
      const prev = L.deptRooms[i - 1];
      expect(r.x0).toBe(prev ? prev.x0 + prev.w : 0);
      expect(r.desks).toHaveLength(r.cols * 3);
      expect(new Set(r.desks.map((d) => `${d.x},${d.y}`)).size).toBe(r.cols * 3);
      for (const d of [r.boss, ...r.desks]) {
        expect(d.x).toBeGreaterThan(r.x0);
        expect(d.x + 2.4).toBeLessThan(r.x0 + r.w);
      }
      for (const sp of Object.values(r.spots)) expect(sp[0]).toBeLessThan(r.x0 + r.w);
    }
    expect(L.ceoSlot).toEqual(base.ceoSlot);
    expect(L.hrSpots).toEqual(base.hrSpots);
    // 空き部屋はいまの広さ
    expect(buildLayout([{ id: "d0", name: "部署0", cols: 5 }]).deptRooms.map((r) => r.w)).toEqual([16.5, 10.5, 10.5]);
  });

  it("広い部屋でも、どの席・立ち寄る場所にも入口から歩いて行け、部屋をまたいでも壁を通らない", () => {
    const L = buildLayout([
      { id: "d0", name: "部署0", cols: 5 },
      { id: "d1", name: "部署1", cols: 4 },
      { id: "d2", name: "部署2", cols: 5 },
    ]);
    for (const r of L.deptRooms)
      for (const g of [r.boss.seat, ...r.desks.map((d) => d.seat), ...Object.values(r.spots)]) {
        const path = findPath(L, L.door, g);
        expect(path.at(-1)).toEqual(g);
        expect(walkable(L, L.door, path), `入口から (${g.join(",")}) へ`).toBe(true);
      }
    const a = L.deptRooms[0]?.desks[14]?.seat as Pt;
    const b = L.deptRooms[2]?.desks[0]?.seat as Pt;
    expect(walkable(L, a, findPath(L, a, b))).toBe(true);
  });

  it("部屋をまたいで歩くときも壁を通らない", () => {
    const L = buildLayout(depts(4));
    const a = L.deptRooms[0]?.desks[0]?.seat as Pt;
    const b = L.deptRooms[3]?.desks[8]?.seat as Pt;
    expect(walkable(L, a, findPath(L, a, b))).toBe(true);
    expect(walkable(L, b, findPath(L, b, L.ceoSlot.seat))).toBe(true);
  });
});

describe("状態ごとの行動", () => {
  it("要件の状態ごとの行動の表のとおりに選ぶ", () => {
    expect(behaviorOf("作業中", "member", true)).toBe("work");
    // 作業中は名前の札に緑の点を付ける（CEOと、ほかの状態には付けない）
    expect(showsWorking("作業中", "member")).toBe(true);
    expect(showsWorking("作業中", "manager")).toBe(true);
    expect(showsWorking("作業中", "ceo")).toBe(false);
    expect(showsWorking("レビュー待ち", "member")).toBe(false);
    expect(behaviorOf("レビュー中", "manager", true)).toBe("read");
    expect(behaviorOf("レビュー待ち", "manager", true)).toBe("wait");
    expect(behaviorOf("承認待ち", "manager", true)).toBe("wait");
    expect(behaviorOf("担当なし", "member", true)).toBe("idle");
    expect(behaviorOf("作業待ち", "member", true)).toBe("idle");
    expect(behaviorOf("対応待ち", "member", true)).toBe("stop");
    expect(behaviorOf("停止中", "member", true)).toBe("stop");
    expect(behaviorOf("中断中", "member", true)).toBe("leave");
  });
  it("未配属は人事の窓口で待ち、CEO は待っていても席で作業する", () => {
    expect(behaviorOf("担当なし", "member", false)).toBe("hr");
    expect(behaviorOf("担当なし", "manager", false)).toBe("hr");
    expect(behaviorOf("対応待ち", "ceo", true)).toBe("ceo");
  });
});

describe("手の空いた社員が笑い合う", () => {
  it("同じ部署の手が空いた部長・メンバーだけが加わる", () => {
    expect(canChat("担当なし", "member", true)).toBe(true);
    expect(canChat("作業待ち", "manager", true)).toBe(true);
    for (const s of ["作業中", "レビュー中", "承認待ち", "対応待ち", "停止中", "中断中"])
      expect(canChat(s, "member", true), s).toBe(false);
    expect(canChat("担当なし", "member", false)).toBe(false);
    expect(canChat("担当なし", "ceo", true)).toBe(false);
    expect(canChat("担当なし", "advisor", true)).toBe(false);
  });

  it("二人の動きは同じ長さで、話す・笑うを交互にし、どちらも笑って終わる", () => {
    for (const kind of ["window", "books", "visit", "pass"] as const) {
      const [a, b] = chatBeats(kind, () => 0.5);
      const sum = (x: typeof a) => x.reduce((s, v) => s + v.dur, 0);
      expect(sum(a)).toBeCloseTo(sum(b));
      expect(a.at(-1)?.act).toBe("laugh");
      expect(b.at(-1)?.act).toBe("laugh");
      expect(a[0]?.act).toBe("talk");
      expect(b[0]?.act).toBe("look");
    }
  });

  it("窓・本棚がほかの人に使われていれば、席を訪ねる", () => {
    expect(chatKind({ window: false, books: false }, () => 0.99)).toBe("visit");
    expect(chatKind({ window: true, books: false }, () => 0.99)).toBe("window");
    expect(chatKind({ window: false, books: true }, () => 0.99)).toBe("books");
    expect(chatKind({ window: true, books: true }, () => 0)).toBe("visit");
  });

  it("二人で窓・本棚に行くときの立ち位置は、家具に重ならず、もう一人と離れている", () => {
    const L = buildLayout(depts(3));
    for (const r of L.deptRooms) {
      for (const [a, b] of [
        [r.spots.window, r.spots.window2],
        [r.spots.books, r.spots.books2],
      ] as [Pt, Pt][]) {
        expect(freeAt(L, ...b)).toBe(true);
        expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeGreaterThan(0.5);
      }
    }
  });
});

describe("Message の投稿とオフィスの動き", () => {
  const people: MotionPerson[] = [
    { id: "ceo", position: "ceo", departmentId: null },
    { id: "boss", position: "manager", departmentId: "d1" },
    { id: "m1", position: "member", departmentId: "d1" },
    { id: "m2", position: "member", departmentId: "d1" },
    { id: "x1", position: "member", departmentId: "d2" },
  ];
  const msg = (senderId: string, kind: string, body: string, mentions: string[]) => ({
    senderId,
    kind,
    body,
    mentions,
  });

  it("その社員への最初の依頼は席まで歩いて話し、2回目からは紙飛行機にする", () => {
    const given = new Set<string>();
    const first = messageMotion(msg("boss", "request", "@m1 調査をお願いします", ["m1"]), people, given);
    expect(first).toMatchObject({ from: "boss", to: "m1", how: "face", text: "調査をお願いします", cheer: false });
    expect(messageMotion(msg("boss", "request", "@m1 続きも", ["m1"]), people, given)?.how).toBe("msg");
  });

  it("同じ部署の差し戻しはホワイトボードの前で話し、差し戻しでないレビューは紙飛行機にする", () => {
    const given = new Set<string>(["m2"]);
    expect(messageMotion(msg("boss", "review", "差し戻します。出典を足してください", ["m2"]), people, given)?.how).toBe(
      "board",
    );
    expect(messageMotion(msg("boss", "review", "確認しました", ["m2"]), people, given)?.how).toBe("msg");
    // 別の部署の社員への差し戻しは歩いて行かない
    expect(messageMotion(msg("boss", "review", "差し戻します", ["x1"]), people, given)?.how).toBe("msg");
  });

  it("完了の報告は喜んでから送る。CEOへの依頼は宛先がなくてもCEOに飛ばす", () => {
    const given = new Set<string>();
    expect(messageMotion(msg("m1", "report", "報告です", ["boss"]), people, given)).toMatchObject({
      how: "msg",
      cheer: true,
      to: "boss",
    });
    expect(messageMotion(msg("boss", "ceo_request", "計画書の確認をお願いします", []), people, given)?.to).toBe("ceo");
  });

  it("システムの記録と宛先のない投稿は動きにしない。長い文面は吹き出し用に詰める", () => {
    const given = new Set<string>();
    expect(messageMotion(msg("boss", "system", "ステップ1を始めました", ["m1"]), people, given)).toBeNull();
    expect(messageMotion(msg("boss", "comment", "独り言", []), people, given)).toBeNull();
    const long = messageMotion(msg("boss", "comment", `@m1 ${"あ".repeat(60)}`, ["m1"]), people, given);
    expect(long?.text).toHaveLength(40);
    expect(long?.text.endsWith("…")).toBe(true);
  });

  it("完了の労いは、宛先のメンバー全員を万歳させ、全文を吹き出しに出す", () => {
    const body = `@m1 @m2 おつかれさまでした！プロジェクト「${"い".repeat(40)}」が完了しました。`;
    const mo = messageMotion(
      { ...msg("boss", "text", body, ["m1", "m2", "gone"]), tag: "celebrate" },
      people,
      new Set(),
    );
    expect(mo).toMatchObject({ from: "boss", how: "celebrate", crowd: ["m1", "m2"], cheer: false });
    expect(mo?.text).toBe(body.replace("@m1 @m2 ", ""));
  });
});

describe("吹き出しの置き場所", () => {
  const W = 1400;
  const at = (x: number, y: number, w = 240): BubbleBox => ({ x, y, w, h: 26 });
  /** 全体を表示したときの、3列の席の6人の頭の位置 */
  const seats = [at(512, 203), at(587, 240), at(662, 278), at(437, 240), at(512, 278), at(587, 315)];

  it("重ならなければ、話している社員の真上から動かさない", () => {
    for (const p of placeBubbles([at(300, 300), at(800, 300)], W))
      expect(p).toMatchObject({ dx: 0, lift: 0, tail: 120 });
  });

  it("6人が同時に話しても重ならず、しっぽは話している社員を指し、大きく離れない", () => {
    const places = placeBubbles(seats, W);
    places.forEach((p, i) => {
      const q = seats[i] as BubbleBox;
      expect(p.x - q.w / 2 + p.tail).toBeCloseTo(q.x);
      expect(p.lift).toBeLessThanOrEqual(MAX_LIFT);
      for (const [j, o] of places.entries())
        if (j < i) expect(overlap({ ...p, w: 240, h: 26 }, { ...o, w: 240, h: 26 })).toBe(0);
    });
  });

  it("あとから出た吹き出しに押されて、先に出た吹き出しが動かない", () => {
    expect(placeBubbles(seats, W).slice(0, 3)).toEqual(placeBubbles(seats.slice(0, 3), W));
  });

  it("オフィスの端でははみ出さず、しっぽだけを話している社員に寄せる", () => {
    const [p] = placeBubbles([at(40, 300)], W);
    expect(p?.x).toBe(124);
    expect(p?.tail).toBe(36);
  });

  it("前の置き場所でまだ重ならなければ、わずかに良い場所があっても動かさない", () => {
    const prev = { dx: -80, lift: 0 };
    expect(placeBubbles([{ ...at(600, 300), prev }], W)[0]).toMatchObject(prev);
  });
});

describe("待っている動きの順番", () => {
  const seated = { busy: false, away: false, speaking: false, visits: false };
  const free = { busy: false };

  it("席を離れている間は、残っている相手を先に回り、紙飛行機は古くしないで待たせる", () => {
    const out = { ...seated, away: true, visits: true };
    expect(queueStep("face", 5, out, free)).toBe("start");
    expect(queueStep("msg", 5, out, free)).toBe("hold");
    expect(queueStep("msg", 5, { ...out, busy: true }, free)).toBe("hold");
    expect(queueStep("msg", 5, { ...out, visits: false }, free)).toBe("start");
  });

  it("大勢への依頼は、最後の人の番まで捨てない", () => {
    expect(queueStep("face", MESSAGE_WAIT + 30, seated, free)).toBe("start");
    expect(queueStep("face", VISIT_WAIT + 1, seated, free)).toBe("drop");
    expect(queueStep("msg", MESSAGE_WAIT + 1, seated, free)).toBe("drop");
  });

  it("どちらかが動きの途中か、自分の吹き出しが出ている間は歩き出さない", () => {
    expect(queueStep("face", 0, { ...seated, busy: true }, free)).toBe("wait");
    expect(queueStep("board", 0, seated, { busy: true })).toBe("wait");
    expect(queueStep("face", 0, { ...seated, speaking: true }, free)).toBe("wait");
    expect(queueStep("msg", 0, { ...seated, speaking: true }, { busy: true })).toBe("start");
  });
});

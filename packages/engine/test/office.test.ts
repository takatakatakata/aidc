import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateLook, type OfficeLayoutInput } from "@aidc/shared";
import { openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
import {
  assign,
  createDepartment,
  dissolveDepartment,
  Engine,
  hire,
  queries,
  saveOfficeLayout,
  unassign,
} from "../src/index.ts";
import { TurnConnector } from "./turns.ts";

// オフィスのレイアウト（要件 Q133）：部屋と席の決まり方、ほかの部署・社員が動かないこと、保存と検査。

const look = generateLook({ gender: "女性" }, 42);

function setup() {
  const store = openStore(":memory:");
  const engine = new Engine({
    seed: "empty",
    store,
    agent: new TurnConnector({}),
    dataDir: mkdtempSync(join(tmpdir(), "aidc-office-")),
    replayScenario: "t",
    manual: true,
  });
  const ctx = engine.ctx;
  const org = () => queries.org(store.db);
  const dept = (name: string) => createDepartment(ctx, { name, domain: "試験", policy: "" } as never);
  /** 読みが後の人ほど前に並ぶように雇い、読みの順で席がずれないことも確かめる */
  let n = 90;
  const join1 = (departmentId: string | null, position: "member" | "manager" = "member") => {
    n--;
    return hire(ctx, {
      departmentId,
      name: `社員${n}`,
      kana: `しゃいん${n}`,
      handle: `s${n}`,
      position,
      roleId: "role_research",
      model: "haiku",
      effort: "low",
      skill: "",
      appearance: look,
    } as never);
  };
  const rooms = () =>
    Object.fromEntries(
      org()
        .departments.filter((d) => !d.dissolved)
        .map((d) => [d.name, d.room]),
    );
  const seatOf = (id: string) => org().employees.find((e) => e.id === id)?.seat;
  const version = (id: string) => org().employees.find((e) => e.id === id)?.version;
  const layout = (): OfficeLayoutInput => {
    const o = org();
    return {
      rooms: o.departments.filter((d) => !d.dissolved).map((d) => ({ departmentId: d.id, room: d.room as number })),
      seats: o.employees.flatMap((e) => (e.seat === null ? [] : [{ employeeId: e.id, seat: e.seat }])),
      version: o.officeVersion,
    };
  };
  return { db: store.db, ctx, org, dept, join: join1, rooms, seatOf, version, layout };
}

describe("部屋の決まり方", () => {
  it("新しい部署は一番左の空き部屋に入り、解体してもほかの部署は動かない。一覧の並びは部屋の順", () => {
    const t = setup();
    const a = t.dept("A");
    t.dept("B");
    t.dept("C");
    expect(t.rooms()).toEqual({ A: 0, B: 1, C: 2 });
    const d = t.org().departments.find((x) => x.id === a);
    dissolveDepartment(t.ctx, a, "A", d?.version);
    expect(t.rooms()).toEqual({ B: 1, C: 2 });
    expect(t.org().departments.map((x) => [x.name, x.room])).toEqual([
      ["B", 1],
      ["C", 2],
      ["A", null],
    ]);
    t.dept("D");
    t.dept("E");
    expect(t.rooms()).toEqual({ D: 0, B: 1, C: 2, E: 3 });
    expect(t.org().departments.map((x) => x.name)).toEqual(["D", "B", "C", "E", "A"]);
  });
});

describe("席の決まり方", () => {
  it("前の行の左から埋まり、あとから入った人は空席に座って、ほかの人は動かない", () => {
    const t = setup();
    const d = t.dept("A");
    const boss = t.join(d, "manager");
    const ids = Array.from({ length: 4 }, () => t.join(d));
    expect(ids.map(t.seatOf)).toEqual([0, 3, 6, 1]);
    expect(t.seatOf(boss)).toBeNull();

    const second = ids[1] as string;
    unassign(t.ctx, d, second, t.version(second));
    expect(t.seatOf(second)).toBeNull();
    expect([ids[0], ids[2], ids[3]].map((x) => t.seatOf(x as string))).toEqual([0, 6, 1]);

    const waiting = t.join(null);
    expect(t.seatOf(waiting)).toBeNull();
    assign(t.ctx, d, [waiting, second], t.org().departments[0]?.version);
    expect([waiting, second].map(t.seatOf)).toEqual([3, 4]);
  });

  it("列が増えても席は変わらず、減ったときは、なくなった列の人だけが空席に移る", () => {
    const t = setup();
    const d = t.dept("A");
    const ids = Array.from({ length: 10 }, () => t.join(d));
    // 9人で3列が埋まり、10人目は4列目の前の行
    expect(ids.map(t.seatOf)).toEqual([0, 3, 6, 1, 4, 7, 2, 5, 8, 9]);
    const out = ids[4] as string;
    unassign(t.ctx, d, out, t.version(out));
    expect(ids.filter((x) => x !== out).map(t.seatOf)).toEqual([0, 3, 6, 1, 7, 2, 5, 8, 4]);
  });

  it("部署を解体すると席がなくなり、別の部署に配属すると、その部署の空席に座る", () => {
    const t = setup();
    const a = t.dept("A");
    const b = t.dept("B");
    const x = t.join(a);
    t.join(b);
    dissolveDepartment(t.ctx, a, "A", t.org().departments.find((d) => d.id === a)?.version);
    expect(t.seatOf(x)).toBeNull();
    assign(t.ctx, b, [x], t.org().departments.find((d) => d.id === b)?.version);
    expect(t.seatOf(x)).toBe(3);
  });
});

describe("レイアウトの保存", () => {
  const ready = () => {
    const t = setup();
    const a = t.dept("A");
    const b = t.dept("B");
    const p = [t.join(a), t.join(a)] as [string, string];
    const q = t.join(b);
    return { ...t, a, b, p, q };
  };

  it("部屋と席を入れ替える。社員と部署の版は上げず、業務履歴にも残さない", () => {
    const t = ready();
    const events: string[] = [];
    const stop = t.ctx.bus.subscribe((e) => events.push(e.topic));
    const versions = () => [...t.org().departments, ...t.org().employees].map((x) => x.version);
    const history = () => (t.db.prepare("SELECT count(*) AS n FROM history").get() as { n: number }).n;
    const before = { v: versions().sort(), h: history() };
    const l = t.layout();
    l.rooms = [
      { departmentId: t.a, room: 2 },
      { departmentId: t.b, room: 0 },
    ];
    l.seats = [
      { employeeId: t.p[0], seat: 3 },
      { employeeId: t.p[1], seat: 0 },
      { employeeId: t.q, seat: 8 },
    ];
    saveOfficeLayout(t.ctx, l);
    stop();
    expect(events).toEqual(["org"]);
    expect(t.rooms()).toEqual({ B: 0, A: 2 });
    expect([...t.p, t.q].map(t.seatOf)).toEqual([3, 0, 8]);
    expect(t.org().departments.map((d) => d.name)).toEqual(["B", "A"]);
    expect({ v: versions().sort(), h: history() }).toEqual(before);
    // 保存した席は、人が増えても変わらない
    t.join(t.b);
    expect([...t.p, t.q].map(t.seatOf)).toEqual([3, 0, 8]);
  });

  it("別の端末で先に保存されていたら断る", () => {
    const t = ready();
    const l = t.layout();
    saveOfficeLayout(t.ctx, l);
    expect(() => saveOfficeLayout(t.ctx, l)).toThrow(expect.objectContaining({ status: 409, stale: true }));
  });

  it("開いた後に社員や部署が増えていたら断る", () => {
    const t = ready();
    const l = t.layout();
    t.join(t.a);
    expect(() => saveOfficeLayout(t.ctx, l)).toThrow(/社員か部署が変わった/);
    const m = t.layout();
    t.dept("C");
    expect(() => saveOfficeLayout(t.ctx, m)).toThrow(/社員か部署が変わった/);
  });

  it("重なり、範囲の外、抜けや二重の指定を断り、何も変えない", () => {
    const t = ready();
    const good = t.layout();
    const seat = (i: number, v: number) => ({
      ...good,
      seats: good.seats.map((s, k) => (k === i ? { ...s, seat: v } : s)),
    });
    const same = good.seats.findIndex((s) => s.employeeId === t.p[0]);
    const other = good.seats.find((s) => s.employeeId === t.p[1])?.seat as number;
    const room = (v: number) => ({ ...good, rooms: good.rooms.map((r, k) => (k === 0 ? { ...r, room: v } : r)) });
    for (const bad of [seat(same, other), seat(same, 9), seat(same, -1), seat(same, 0.5)])
      expect(() => saveOfficeLayout(t.ctx, bad)).toThrow(/席の指定/);
    for (const bad of [room(1), room(3), room(-1), room(Number.NaN)])
      expect(() => saveOfficeLayout(t.ctx, bad)).toThrow(/部屋の指定/);
    const first = good.seats[0] as (typeof good.seats)[number];
    for (const bad of [
      { ...good, seats: good.seats.slice(1) },
      { ...good, seats: [...good.seats, first] },
      { ...good, seats: [first, first, ...good.seats.slice(2)] },
      { ...good, rooms: good.rooms.slice(1) },
      { version: good.version } as OfficeLayoutInput,
    ])
      expect(() => saveOfficeLayout(t.ctx, bad)).toThrow(/社員か部署が変わった/);
    expect(t.layout()).toEqual(good);
  });
});

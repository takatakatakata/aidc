import { describe, expect, it } from "vitest";
import {
  type ArrangePerson,
  arrangementOf,
  deptIn,
  layoutInput,
  moveDept,
  moveMember,
  refit,
  sameArrangement,
  sitterOf,
} from "../src/office/arrange.ts";

// オフィスのレイアウトの変更（要件 Q133）で、動かしている途中の割り当て

const person = (id: string, departmentId: string | null, seat: number | null, position = "member"): ArrangePerson => ({
  id,
  departmentId,
  seat,
  position: position as ArrangePerson["position"],
});
const depts = [
  { id: "a", room: 0 },
  { id: "b", room: 1 },
];
const people = [
  person("ceo", null, null, "ceo"),
  person("boss", "a", null, "manager"),
  person("p", "a", 0),
  person("q", "a", 3),
  person("r", "b", 0),
  person("free", null, null),
];
const start = arrangementOf(depts, people);
const seats = (a: typeof start) => Object.fromEntries([...a.seats].map(([id, s]) => [id, s.seat]));

describe("入れ替え", () => {
  it("部署は、別の部署と入れ替わるか、空き部屋へ移る", () => {
    expect(Object.fromEntries(moveDept(start, "a", 1).rooms)).toEqual({ a: 1, b: 0 });
    const moved = moveDept(start, "a", 2);
    expect(Object.fromEntries(moved.rooms)).toEqual({ a: 2, b: 1 });
    expect(deptIn(moved, 0)).toBeNull();
    // 席は部署に付いて動く
    expect(seats(moved)).toEqual(seats(start));
  });

  it("社員は、同じ部署の人と入れ替わるか、空席へ移る。ほかの部署の同じ番号の席には触らない", () => {
    expect(seats(moveMember(start, "p", 3))).toEqual({ p: 3, q: 0, r: 0 });
    expect(seats(moveMember(start, "q", 8))).toEqual({ p: 0, q: 8, r: 0 });
    expect(sitterOf(start, "a", 0)).toBe("p");
    expect(sitterOf(start, "b", 0)).toBe("r");
    expect(sitterOf(start, "b", 3)).toBeNull();
  });

  it("元の割り当てを変えず、元に戻ったら変更なしと見分ける", () => {
    const once = moveMember(start, "p", 3);
    expect(sameArrangement(start, once)).toBe(false);
    expect(sameArrangement(start, moveMember(once, "p", 0))).toBe(true);
    expect(seats(start)).toEqual({ p: 0, q: 3, r: 0 });
    expect(moveMember(start, "boss", 1)).toBe(start);
    expect(moveDept(start, "a", 0)).toBe(start);
  });

  it("保存する形にする（席のない社員は含めない）", () => {
    expect(layoutInput(moveDept(start, "b", 2), 7)).toEqual({
      version: 7,
      rooms: [
        { departmentId: "a", room: 0 },
        { departmentId: "b", room: 2 },
      ],
      seats: [
        { employeeId: "p", seat: 0 },
        { employeeId: "q", seat: 3 },
        { employeeId: "r", seat: 0 },
      ],
    });
  });
});

describe("変更している間に、人や部署が変わったとき", () => {
  const draft = moveDept(moveMember(start, "p", 6), "a", 2);

  it("動かした分は保ち、増えた人と部署は空いている場所に入れる", () => {
    const next = refit(
      draft,
      [...depts, { id: "c", room: 2 }],
      [...people, person("new", "a", 6), person("new2", "a", 1), person("s", "c", 0)],
    );
    // c の部屋（2）には a を移してあるので、空いた部屋に入る
    expect(Object.fromEntries(next.rooms)).toEqual({ a: 2, b: 1, c: 0 });
    // new の席（6）には p を移してあるので、前の行の空席に入る
    expect(seats(next)).toEqual({ p: 6, q: 3, r: 0, new: 0, new2: 1, s: 0 });
  });

  it("いなくなった人と部署は外す。異動した人は、前の部署の席の番号を使わない", () => {
    const next = refit(
      draft,
      [{ id: "a", room: 0 }],
      people.filter((p) => p.id !== "q" && p.id !== "r"),
    );
    expect(Object.fromEntries(next.rooms)).toEqual({ a: 2 });
    expect(seats(next)).toEqual({ p: 6 });
    const moved = refit(
      draft,
      depts,
      people.map((p) => (p.id === "p" ? person("p", "b", 3) : p)),
    );
    expect(moved.seats.get("p")).toEqual({ dept: "b", seat: 3 });
  });

  it("人数が減って列がなくなったら、その列の人を空席に移す", () => {
    const ten = Array.from({ length: 10 }, (_, i) => person(`m${i}`, "a", i));
    const wide = moveMember(arrangementOf([{ id: "a", room: 0 }], ten), "m0", 11);
    const next = refit(wide, [{ id: "a", room: 0 }], ten.slice(0, 9));
    expect(next.seats.get("m0")?.seat).toBe(0);
    expect(new Set([...next.seats.values()].map((s) => s.seat)).size).toBe(9);
  });
});

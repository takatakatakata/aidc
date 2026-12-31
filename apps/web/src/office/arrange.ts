import { firstFreeSeat, type OfficeLayoutInput, type Position, seatColumns, seatPosition } from "@aidc/shared";

// レイアウトの変更（要件 Q133）で動かしている途中の、部屋と席の割り当て。描画に依らない計算だけを置く。

export interface ArrangeDept {
  id: string;
  room: number;
}
export interface ArrangePerson {
  id: string;
  position: Position;
  departmentId: string | null;
  seat: number | null;
}

/** 部署の部屋と、メンバーの席（どの部署の席かも覚え、異動した人の古い席を使わないようにする） */
export interface Arrangement {
  rooms: ReadonlyMap<string, number>;
  seats: ReadonlyMap<string, { dept: string; seat: number }>;
}

const isMember = (p: ArrangePerson): p is ArrangePerson & { departmentId: string } =>
  p.position === "member" && p.departmentId !== null;

/** いま保存されている割り当て */
export const arrangementOf = (depts: ArrangeDept[], people: ArrangePerson[]): Arrangement => ({
  rooms: new Map(depts.map((d) => [d.id, d.room])),
  seats: new Map(
    people.flatMap((p) => (isMember(p) && p.seat !== null ? [[p.id, { dept: p.departmentId, seat: p.seat }]] : [])),
  ),
});

/**
 * 変更している間に人や部署が増減したら、動かした分を保ったまま、いまの人と部署に合わせる。
 * 増えた部署と人は、保存されている場所が空いていればそこ、ふさがっていれば空いている場所に入れる
 */
export function refit(a: Arrangement, depts: ArrangeDept[], people: ArrangePerson[]): Arrangement {
  const rooms = new Map<string, number>();
  for (const d of depts) {
    const r = a.rooms.get(d.id);
    if (r !== undefined) rooms.set(d.id, r);
  }
  const used = new Set(rooms.values());
  for (const d of depts) {
    if (rooms.has(d.id)) continue;
    let r = d.room;
    if (used.has(r)) for (r = 0; used.has(r); r++);
    used.add(r);
    rooms.set(d.id, r);
  }
  const seats = new Map<string, { dept: string; seat: number }>();
  for (const d of depts) {
    const members = people.filter((p) => isMember(p) && p.departmentId === d.id);
    const cols = seatColumns(members.length);
    const taken = new Set<number>();
    const sit = (id: string, seat: number | null | undefined) => {
      if (seat === null || seat === undefined || taken.has(seat) || seatPosition(seat).col >= cols) return;
      taken.add(seat);
      seats.set(id, { dept: d.id, seat });
    };
    for (const p of members) {
      const s = a.seats.get(p.id);
      if (s?.dept === d.id) sit(p.id, s.seat);
    }
    for (const p of members) if (!seats.has(p.id)) sit(p.id, p.seat);
    for (const p of members) if (!seats.has(p.id)) sit(p.id, firstFreeSeat(taken, cols));
  }
  return { rooms, seats };
}

/** その部屋を使っている部署 */
export const deptIn = (a: Arrangement, room: number) => [...a.rooms].find(([, r]) => r === room)?.[0] ?? null;

/** その部署の席に座っている人 */
export const sitterOf = (a: Arrangement, dept: string, seat: number) =>
  [...a.seats].find(([, s]) => s.dept === dept && s.seat === seat)?.[0] ?? null;

/** 部署を部屋へ移す。使っている部署がいれば入れ替える */
export function moveDept(a: Arrangement, id: string, room: number): Arrangement {
  const from = a.rooms.get(id);
  if (from === undefined || from === room) return a;
  const rooms = new Map(a.rooms);
  const other = deptIn(a, room);
  if (other) rooms.set(other, from);
  rooms.set(id, room);
  return { ...a, rooms };
}

/** 社員を同じ部署の席へ移す。座っている人がいれば入れ替える */
export function moveMember(a: Arrangement, id: string, seat: number): Arrangement {
  const from = a.seats.get(id);
  if (!from || from.seat === seat) return a;
  const seats = new Map(a.seats);
  const other = sitterOf(a, from.dept, seat);
  if (other) seats.set(other, from);
  seats.set(id, { dept: from.dept, seat });
  return { ...a, seats };
}

export const sameArrangement = (a: Arrangement, b: Arrangement) =>
  a.rooms.size === b.rooms.size &&
  a.seats.size === b.seats.size &&
  [...a.rooms].every(([id, r]) => b.rooms.get(id) === r) &&
  [...a.seats].every(([id, s]) => b.seats.get(id)?.seat === s.seat && b.seats.get(id)?.dept === s.dept);

/** 保存する形（version は変更を始めたときのレイアウトの版） */
export const layoutInput = (a: Arrangement, version: number): OfficeLayoutInput => ({
  rooms: [...a.rooms].map(([departmentId, room]) => ({ departmentId, room })),
  seats: [...a.seats].map(([employeeId, s]) => ({ employeeId, seat: s.seat })),
  version,
});

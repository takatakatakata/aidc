import type { DatabaseSync } from "node:sqlite";
import { firstFreeSeat, type OfficeLayoutInput, roomCount, seatColumns, seatPosition } from "@aidc/shared";
import type { Ctx } from "./ops.ts";
import { officeVersion } from "./queries.ts";
import { all, OperationError, run, tx } from "./util.ts";

// オフィスのレイアウト（要件 Q133）：部署の部屋と、メンバーの席。
// 仕事の記録ではないため業務履歴に残さず、社員と部署の状態の版も上げない（相談役の案などが、席を変えただけで古い扱いにならないように）。

const TAKEN =
  "ほかの端末でレイアウトが変更されたため、保存できませんでした。キャンセルすると最新のレイアウトに戻ります";
const CHANGED = "社員か部署が変わったため、保存できませんでした。もう一度確かめてください";

const activeRooms = (db: DatabaseSync) =>
  all<{ id: string; room: number | null }>(
    db,
    "SELECT id, room FROM departments WHERE status = 'active' ORDER BY sort, created_at, rowid",
  );
const membersOf = (db: DatabaseSync) =>
  all<{ id: string; department_id: string; seat: number | null }>(
    db,
    `SELECT id, department_id, seat FROM employees
      WHERE status = 'active' AND position = 'member' AND department_id IS NOT NULL ORDER BY kana, rowid`,
  );

/**
 * 部屋と席の足りないところだけを埋める。すでに決まっている部屋と席は動かさない。
 * 新しい部署は一番左の空き部屋、新しいメンバーは前の行の空席。人数が減ってなくなった列の人は空席に移す。
 * 部署の作成・解体、配属、部署から外したときに、同じトランザクションの中で呼ぶ
 */
export function settleOffice(db: DatabaseSync) {
  run(db, "UPDATE departments SET room = NULL WHERE status <> 'active' AND room IS NOT NULL");
  run(
    db,
    `UPDATE employees SET seat = NULL
      WHERE seat IS NOT NULL AND (status <> 'active' OR position <> 'member' OR department_id IS NULL)`,
  );
  const depts = activeRooms(db);
  const rooms = new Set(depts.map((d) => d.room));
  for (const d of depts) {
    if (d.room !== null) continue;
    let n = 0;
    while (rooms.has(n)) n++;
    rooms.add(n);
    run(db, "UPDATE departments SET room = ? WHERE id = ?", n, d.id);
  }
  const members = membersOf(db);
  for (const id of new Set(members.map((m) => m.department_id))) {
    const list = members.filter((m) => m.department_id === id);
    const cols = seatColumns(list.length);
    const fits = (seat: number | null): seat is number => seat !== null && seatPosition(seat).col < cols;
    const taken = new Set(list.map((m) => m.seat).filter(fits));
    for (const m of list) {
      if (fits(m.seat)) continue;
      const seat = firstFreeSeat(taken, cols);
      if (seat !== null) taken.add(seat);
      if (seat !== m.seat) run(db, "UPDATE employees SET seat = ? WHERE id = ?", seat, m.id);
    }
  }
}

/** レイアウトの保存。部屋と席をまとめて置き換える。開いた後に人や部署が増減していれば断る */
export function saveOfficeLayout(ctx: Ctx, input: OfficeLayoutInput) {
  tx(ctx.db, () => {
    if (input?.version !== officeVersion(ctx.db)) throw new OperationError(TAKEN, 409, true);
    const rooms = Array.isArray(input.rooms) ? input.rooms : [];
    const seats = Array.isArray(input.seats) ? input.seats : [];
    const same = (a: string[], b: string[]) =>
      a.length === b.length && new Set(a).size === a.length && b.every((x) => a.includes(x));

    const depts = activeRooms(ctx.db);
    const givenDepts = rooms.map((r) => String(r?.departmentId));
    if (
      !same(
        givenDepts,
        depts.map((d) => d.id),
      )
    )
      throw new OperationError(CHANGED, 409, true);
    const max = roomCount(depts.map((d) => d.room));
    const roomNumbers = rooms.map((r) => r.room);
    if (
      roomNumbers.some((n) => !Number.isInteger(n) || n < 0 || n >= max) ||
      new Set(roomNumbers).size !== roomNumbers.length
    )
      throw new OperationError("部屋の指定が正しくありません");

    const members = membersOf(ctx.db);
    const seated = members.filter((m) => m.seat !== null);
    if (
      !same(
        seats.map((s) => String(s?.employeeId)),
        seated.map((m) => m.id),
      )
    )
      throw new OperationError(CHANGED, 409, true);
    const seatOf = new Map(seats.map((s) => [s.employeeId, s.seat]));
    for (const d of depts) {
      const list = members.filter((m) => m.department_id === d.id);
      const cols = seatColumns(list.length);
      const used = list.filter((m) => m.seat !== null).map((m) => seatOf.get(m.id) as number);
      if (
        used.some((n) => !Number.isInteger(n) || n < 0 || seatPosition(n).col >= cols) ||
        new Set(used).size !== used.length
      )
        throw new OperationError("席の指定が正しくありません");
    }

    // 入れ替えの途中で番号が重ならないよう、いったん空にしてから入れる
    run(ctx.db, "UPDATE departments SET room = NULL WHERE room IS NOT NULL");
    for (const r of rooms) run(ctx.db, "UPDATE departments SET room = ? WHERE id = ?", r.room, r.departmentId);
    run(ctx.db, "UPDATE employees SET seat = NULL WHERE seat IS NOT NULL");
    for (const s of seats) run(ctx.db, "UPDATE employees SET seat = ? WHERE id = ?", s.seat, s.employeeId);
    run(ctx.db, "UPDATE company SET office_version = office_version + 1 WHERE id = 1");
  });
  ctx.bus.emit({ topic: "org" });
}

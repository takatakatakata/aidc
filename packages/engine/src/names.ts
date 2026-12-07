import type { DatabaseSync } from "node:sqlite";
import { all, run } from "./util.ts";

// 社員の名前とID（@ID）の表示（要件定義書「社員ID」「IDの再利用」）。
// 本文に書かれた「@ID」と「名前（@ID）」は、保存するときに内部の識別子に置き換え（<@社員のid>・<who:社員のid>）、
// 表示するときにいまの名前とIDに直す。名前やIDを変えても、解雇してIDを付け替えても、過去の記録の表示が正しく保たれる。

/** 通常のIDに使える形：英小文字・数字と「.」「-」。「_」は解雇済みの社員のIDの付け替えに使うため使えない */
export const HANDLE_RE = /^[a-z0-9](?:[a-z0-9.-]{0,30}[a-z0-9])?$/;

/** IDの形を確かめる。問題があれば理由を返す */
export function handleProblem(handle: string): string | undefined {
  if (!handle) return "IDを入力してください";
  if (handle.includes("_")) return "IDに「_」は使えません（解雇済みの社員のIDの付け替えに使います）";
  if (/[A-Z]/.test(handle)) return "IDは英小文字で入力してください";
  if (!HANDLE_RE.test(handle))
    return "IDは英小文字・数字と「.」「-」で、32文字までにしてください（最初と最後は英小文字か数字）";
  return undefined;
}

type Person = { id: string; handle: string; name: string; status: string };

const people = (db: DatabaseSync) => all<Person>(db, "SELECT id, handle, name, status FROM employees");

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * 本文の「名前（@ID）」と「@ID」を内部の識別子に置き換える。対象は在籍中の社員だけ（解雇済みの社員へはメンションできない）。
 * 文末の「。」の前の「.」のように、IDの後ろに続く「.」はIDに含めない
 */
export function tokenize(db: DatabaseSync, text: string): string {
  if (!text.includes("@")) return text;
  const active = people(db).filter((p) => p.status === "active");
  if (active.length === 0) return text;
  const byHandle = new Map(active.map((p) => [p.handle, p]));
  let out = text;
  // 「名前（@ID）」をまとめて置き換える（名前もいまの名前で表示するため）
  for (const p of active) {
    if (!p.name) continue;
    out = out.replace(new RegExp(`${escapeRe(p.name)}[（(]@${escapeRe(p.handle)}[）)]`, "g"), `<who:${p.id}>`);
  }
  return out.replace(/(^|[^a-z0-9_<])@([a-z0-9][a-z0-9.-]*)/g, (m, pre: string, raw: string) => {
    let h = raw;
    let rest = "";
    while (h) {
      const p = byHandle.get(h);
      if (p) return `${pre}<@${p.id}>${rest}`;
      if (!h.endsWith(".") && !h.endsWith("-")) break;
      rest = h.slice(-1) + rest;
      h = h.slice(0, -1);
    }
    return m;
  });
}

/** 内部の識別子を、いまの名前とIDに直す関数を作る（一覧を表示するときに1回だけ社員を読む） */
export function renderer(db: DatabaseSync): (text: string) => string {
  let map: Map<string, Person> | undefined;
  return (text: string) => {
    if (!text.includes("<")) return text;
    map ??= new Map(people(db).map((p) => [p.id, p]));
    const m = map;
    return text
      .replace(/<who:([A-Za-z0-9_-]+)>/g, (s, id: string) => {
        const p = m.get(id);
        return p ? `${p.name}（@${p.handle}）` : s;
      })
      .replace(/<@([A-Za-z0-9_-]+)>/g, (s, id: string) => {
        const p = m.get(id);
        return p ? `@${p.handle}` : s;
      });
  };
}

/** 1つの本文を直す */
export const render = (db: DatabaseSync, text: string) => renderer(db)(text);

/** 本文に書くときの「名前（@ID）」 */
export const who = (id: string) => `<who:${id}>`;
/** 本文に書くときの「@ID」 */
export const mention = (id: string) => `<@${id}>`;

/**
 * 内部の識別子を持たない古い記録（M3までのメッセージ・CEOへの依頼・業務履歴）を置き換える。
 * 保存データの移行の直後に一度だけ行う（tokens = 0 の行だけを対象にするため、何度呼んでも同じ結果になる）
 */
export function tokenizeLegacy(db: DatabaseSync) {
  const rows = (table: string, cols: string[]) =>
    all<Record<string, string>>(db, `SELECT id, ${cols.join(", ")} FROM ${table} WHERE tokens = 0`);
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const m of rows("messages", ["body"])) {
      run(db, "UPDATE messages SET body = ?, tokens = 1 WHERE id = ?", tokenize(db, m.body ?? ""), m.id ?? "");
    }
    for (const r of rows("ceo_requests", ["title", "body", "comment"])) {
      run(
        db,
        "UPDATE ceo_requests SET title = ?, body = ?, comment = ?, tokens = 1 WHERE id = ?",
        tokenize(db, r.title ?? ""),
        tokenize(db, r.body ?? ""),
        tokenize(db, r.comment ?? ""),
        r.id ?? "",
      );
    }
    for (const h of all<{ id: number; summary: string }>(db, "SELECT id, summary FROM history WHERE tokens = 0")) {
      run(db, "UPDATE history SET summary = ?, tokens = 1 WHERE id = ?", tokenize(db, h.summary), h.id);
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

/**
 * 解雇済みの社員が使っていたIDを使うときの付け替え先（ID_n。n は 1 から数えて空いている最小の番号）
 */
export function reassignedHandle(db: DatabaseSync, handle: string): string {
  const used = new Set(people(db).map((p) => p.handle));
  let n = 1;
  while (used.has(`${handle}_${n}`)) n++;
  return `${handle}_${n}`;
}

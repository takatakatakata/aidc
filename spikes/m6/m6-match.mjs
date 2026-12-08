// m6-drive.mjs の記録（out/office.json の吹き出し）と保存データの Message の投稿を突き合わせる。
//   node spikes/m6/m6-match.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = join(import.meta.dirname, "..", "..");
const { shortText, messageMotion } = await import(join(root, "apps/web/src/office/motion.ts"));
const out = join(import.meta.dirname, "out");
const office = JSON.parse(readFileSync(join(out, "office.json"), "utf8"));
const bubbles = office.bubbles;
const db = new DatabaseSync(join(out, "data", "aidc.sqlite"), { readOnly: true });
const people = db.prepare("SELECT id, handle, position, department_id AS departmentId FROM employees").all();
const handle = new Map(people.map((p) => [p.id, p.handle]));
// 片付けた投稿も読む。完了の承認のように、回を終える処理と同時に片付けられた投稿は部屋にもオフィスにも出ない
const posts = db
  .prepare(
    "SELECT id, sender_id, kind, body, mentions, created_at, cleared_at FROM messages ORDER BY created_at, rowid",
  )
  .all();
const given = new Set();
// 保存データのメンションは <@内部ID>。画面に渡すときと同じく @ID に置き換える
const render = (body) => body.replace(/<@([A-Za-z0-9_-]+)>/g, (_, id) => `@${handle.get(id) ?? id}`);
const rows = posts.map((m) => {
  const msg = { senderId: m.sender_id, kind: m.kind, body: render(m.body), mentions: JSON.parse(m.mentions) };
  const mo = messageMotion(msg, people, given);
  const text = shortText(msg.body.replace(/^@\S+\s*/, ""));
  const b = bubbles.find((x) => x.text === text);
  return {
    kind: m.kind,
    from: handle.get(m.sender_id),
    to: msg.mentions.map((x) => handle.get(x)).join(","),
    how: mo?.how ?? null,
    shown: Boolean(b),
    clearedAtOnce: m.cleared_at === m.created_at,
    // 紙飛行機は封筒の吹き出し、歩いて話す・ホワイトボードは白い吹き出し
    styleOk: b ? b.mail === (mo?.how === "msg") : null,
    text,
  };
});
const stray = bubbles.filter((b) => !rows.some((r) => r.text === b.text));
const result = {
  posts: rows.length,
  motions: rows.filter((r) => r.how).length,
  shown: rows.filter((r) => r.shown).length,
  clearedAtOnce: rows.filter((r) => r.clearedAtOnce).length,
  missing: rows.filter((r) => !r.shown && !r.clearedAtOnce).length,
  styleOk: rows.filter((r) => r.styleOk).length,
  stray: stray.length,
  hows: Object.fromEntries(Object.entries(Object.groupBy(rows, (r) => r.how ?? "none")).map(([k, v]) => [k, v.length])),
  rows,
};
writeFileSync(join(out, "match.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ ...result, rows: undefined }));
for (const r of rows)
  console.log(
    `${r.kind.padEnd(12)} ${r.from}→${r.to || "-"} ${r.how ?? "-"} shown=${r.shown}${r.clearedAtOnce ? "（同時に片付け）" : ""} style=${r.styleOk} ${r.text.slice(0, 30)}`,
  );

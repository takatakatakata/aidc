// SQLite の保存データを、読み込み直せる SQL の文に書き出す（sqlite3 の .dump に近いもの。版も含める）
import { DatabaseSync } from "node:sqlite";

const lit = (v) => {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number" || typeof v === "bigint") return String(v);
  if (v instanceof Uint8Array) return `X'${Buffer.from(v).toString("hex")}'`;
  return `'${String(v).replaceAll("'", "''")}'`;
};

export function dumpSql(path, note) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const version = db.prepare("PRAGMA user_version").get().user_version;
    const objects = db
      .prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid")
      .all();
    const out = [`-- ${note}`, `-- 保存データの版 ${version}`, "PRAGMA foreign_keys = OFF;", "BEGIN;"];
    for (const o of objects.filter((x) => x.type === "table" && !x.name.startsWith("sqlite_"))) {
      out.push(`${o.sql};`);
      for (const row of db.prepare(`SELECT * FROM "${o.name}"`).all()) {
        out.push(`INSERT INTO "${o.name}" VALUES(${Object.values(row).map(lit).join(",")});`);
      }
    }
    const hasSeq = objects.some((o) => o.name === "sqlite_sequence");
    for (const row of hasSeq ? db.prepare("SELECT name, seq FROM sqlite_sequence").all() : []) {
      out.push(`INSERT INTO sqlite_sequence VALUES(${lit(row.name)},${lit(row.seq)});`);
    }
    for (const o of objects.filter((x) => x.type !== "table")) out.push(`${o.sql};`);
    out.push(`PRAGMA user_version = ${version};`, "COMMIT;", "");
    return out.join("\n");
  } finally {
    db.close();
  }
}

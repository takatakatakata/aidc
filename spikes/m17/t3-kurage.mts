// 実際の成果（読むだけ）で、動かし方の見分け・組み立て・配る・片付けを確かめる
// 使い方：node --experimental-transform-types spikes/m17/t3-kurage.mts <成果のフォルダ>…
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { findLaunches, Tryouts } from "../../packages/engine/src/tryout.ts";

const db = new DatabaseSync(":memory:");
db.exec("CREATE TABLE projects (id TEXT, try_port INTEGER)");
const dataDir = mkdtempSync(join(tmpdir(), "aidc-t3-"));
for (const [n, source] of process.argv.slice(2).entries()) {
  const { launches, note } = findLaunches(source);
  console.log(JSON.stringify({ launches, note }, null, 1));
  const launch = launches[0];
  if (!launch) continue;
  const id = `p${n}`;
  db.prepare("INSERT INTO projects VALUES (?, NULL)").run(id);
  const t = new Tryouts({ dataDir, onChange: () => {} });
  const t0 = Date.now();
  t.start(db, { projectId: id, projectTitle: launch.title, source, launch });
  for (;;) {
    const s = t.session();
    if (s?.state === "ready" || s?.state === "failed") {
      const html = s.url ? await (await fetch(s.url)).text() : "";
      console.log(s.state, `${((Date.now() - t0) / 1000).toFixed(1)}秒`, s.error ?? "", s.log, html.length, "文字");
      break;
    }
    await new Promise((ok) => setTimeout(ok, 100));
  }
  const t1 = Date.now();
  await t.stop();
  console.log("終える", `${((Date.now() - t1) / 1000).toFixed(1)}秒`, "残り", readdirSync(join(dataDir, "tryout")));
}

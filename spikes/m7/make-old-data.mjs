// 過去の各段階のコードで保存データを作り、試験用の保存データ（SQL の書き出し）として残す（M7④ 更新時の互換性）。
// 段階の終わりのコミットごとに git worktree を作り、その時点の実行サービスを試験用の応答（m2-flow）で動かして、
// プロジェクトを作って依頼し、CEOへの最初の依頼（計画書の確認）が届くまで進める。
// 出力：packages/store/fixtures/<段階>.sql（PRAGMA user_version を含む）
//
//   node spikes/m7/make-old-data.mjs            すべての段階
//   node spikes/m7/make-old-data.mjs m3 m5      指定した段階だけ

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { dumpSql } from "./dump.mjs";

const repo = fileURLToPath(new URL("../..", import.meta.url));
const MILESTONES = {
  m2: "fe9e3ad", // M2 一通りの流れ（保存データの版2）
  m3: "955c941", // M3 止まらない仕組み（版6）
  m4: "36b1db5", // M4 組織と人事（版8）
  m5: "533af73", // M5 資料室と定期実行（版11）
};
const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(MILESTONES);

// その時点の実行サービスを動かす台本。API はM2から変わっていない範囲だけを使う
const DRIVER = `
import { ReplayConnector } from "./packages/agent/src/index.ts";
import { startService } from "./packages/service/src/index.ts";
const dataDir = process.argv[2];
const svc = await startService({
  dataDir,
  agent: new ReplayConnector(new URL("./packages/agent/fixtures", "file://" + process.cwd() + "/").pathname),
  appVersion: process.argv[3],
  replayScenario: "m2-flow",
  seed: "sample",
});
const call = async (method, path, body) => {
  const res = await fetch(svc.connection.baseUrl + path, {
    method,
    headers: { authorization: "Bearer " + svc.connection.token, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return res.json();
};
const org = await call("GET", "/api/org");
const p = await call("POST", "/api/projects", {
  title: "新人向けに『良い議事録の書き方』を1ページにまとめる",
  body: "要点・決定事項・宿題の書き分けが分かる手引きを作る",
  goal: "A4で1ページ",
  completionApproval: true,
});
await call("POST", "/api/projects/" + p.id + "/request", { departmentId: org.departments[0].id, version: p.version });
await call("POST", "/api/projects", { title: "下書きのままのプロジェクト", body: "内容", goal: "目標", completionApproval: false });
for (let i = 0; i < 200; i++) {
  const inbox = await call("GET", "/api/inbox");
  if (inbox.some((r) => r.status === "open")) break;
  await new Promise((r) => setTimeout(r, 100));
}
await svc.close();
console.log("done");
process.exit(0);
`;

const work = mkdtempSync(join(tmpdir(), "aidc-old-data-"));
const outDir = join(repo, "packages", "store", "fixtures");
mkdirSync(outDir, { recursive: true });
try {
  for (const m of wanted) {
    const commit = MILESTONES[m];
    if (!commit) throw new Error(`段階 ${m} はありません`);
    const wt = join(work, m);
    console.log(`[${m}] ${commit} を用意します`);
    execFileSync("git", ["worktree", "add", "--detach", wt, commit], { cwd: repo, stdio: "ignore" });
    try {
      execFileSync("pnpm", ["install", "--offline", "--frozen-lockfile", "--ignore-scripts"], {
        cwd: wt,
        stdio: "ignore",
      });
      writeFileSync(join(wt, "driver.ts"), DRIVER);
      execFileSync(
        join(repo, "node_modules", ".bin", "esbuild"),
        [
          "driver.ts",
          "--bundle",
          "--platform=node",
          "--format=esm",
          "--target=node24",
          "--outfile=driver.mjs",
          "--log-level=warning",
        ],
        { cwd: wt, stdio: "inherit" },
      );
      const dataDir = join(work, `${m}-data`);
      const r = spawnSync("node", ["driver.mjs", dataDir, `${m}-${commit}`], { cwd: wt, encoding: "utf8" });
      if (r.status !== 0) throw new Error(`[${m}] 動かせません：${r.stderr}`);
      const db = join(dataDir, "aidc.sqlite");
      if (!existsSync(db)) throw new Error(`[${m}] 保存データがありません`);
      const sql = dumpSql(db, `${m}（${commit}）の実行サービスで、試験用の応答 m2-flow を動かして作った保存データ`);
      writeFileSync(join(outDir, `${m}.sql`), sql);
      console.log(`[${m}] packages/store/fixtures/${m}.sql（${Math.round(sql.length / 1024)}KB）`);
    } finally {
      execFileSync("git", ["worktree", "remove", "--force", wt], { cwd: repo, stdio: "ignore" });
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

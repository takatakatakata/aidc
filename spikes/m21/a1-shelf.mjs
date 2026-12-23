// M21 素材棚：本物の Unity と、CEO が Unity でダウンロード済みの素材で、棚から取り込めるかを確かめる
//   node --experimental-transform-types spikes/m21/a1-shelf.mjs "<素材の名前>"
// 元のファイルは読むだけ。保存データは使い捨て（メモリ）、作業フォルダは spikes/m21/out/ に置く
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { addAsset, assetShelf, findDownloads } from "../../packages/engine/src/assets.ts";
import { CREDENTIAL_DIRS } from "../../packages/engine/src/command-fence.ts";
import { createProject, Engine, queries, requestProject } from "../../packages/engine/src/index.ts";
import { workspaceDir } from "../../packages/engine/src/ops.ts";
import { callToolAsync } from "../../packages/engine/src/tools.ts";
import { planUnity, readUnity } from "../../packages/engine/src/unity.ts";
import { LicensingClient, UnityHost } from "../../packages/engine/src/unity-run.ts";
import { TurnConnector } from "../../packages/engine/test/turns.ts";
import { openStore } from "../../packages/store/src/index.ts";

const name = process.argv[2] ?? "PicoChan";
const out = join(import.meta.dirname, "out", "a1");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const d = findDownloads().find((x) => x.name === name);
if (!d) throw new Error(`見つかりません：${name}`);
const before = statSync(d.path);

const store = openStore(":memory:");
const engine = new Engine({
  seed: "sample",
  store,
  agent: new TurnConnector({}),
  dataDir: out,
  replayScenario: "t",
  manual: true,
});
const host = new UnityHost({ licensing: new LicensingClient(true) });
engine.ctx.unityHost = host;
const ctx = engine.ctx;
const id = addAsset(ctx, { path: d.path });
const dept = queries.org(store.db).departments[0];
const pid = createProject(ctx, { title: "棚の確かめ", body: "b", goal: "g", completionApproval: false, assets: [id] });
requestProject(ctx, pid, dept.id, 1);
const run = queries.project(store.db, pid).run;
const root = workspaceDir(ctx, run.id);
const { use } = planUnity(readUnity());
if (!use) throw new Error("Unity が使えません");
const caller = {
  agentRunId: "a",
  employeeId: "e",
  runId: run.id,
  role: "member",
  assets: true,
  unity: { use, scope: { denyRead: CREDENTIAL_DIRS.map((p) => join(homedir(), p)), allowRead: [root], denyWrite: [] } },
};
const t0 = Date.now();
const step = async (label, input) => {
  const s = Date.now();
  const r = await callToolAsync(ctx, caller, "run_unity", input);
  console.log(
    `\n## ${label}（${Math.round((Date.now() - s) / 1000)}秒）${r.isError ? " 失敗" : ""}\n${r.text.slice(0, 1500)}`,
  );
  return r;
};
try {
  await step("create", { action: "create" });
  await step("import（素材棚）", { action: "import", asset: name });
  await step("check", { action: "check" });
  const after = statSync(d.path);
  const staged = join(root, ".aidc-cache", "asset-import");
  console.log("\n## 結果");
  console.log("元のファイル：大きさと日時が同じ", before.size === after.size && before.mtimeMs === after.mtimeMs);
  console.log("一時置き場に残ったもの", existsSync(staged) ? readdirSync(staged).length : 0);
  console.log("Assets の中", readdirSync(join(root, "Assets")).join("、"));
  console.log(
    "棚の状態",
    assetShelf(store.db)
      .assets.map((a) => `${a.name}:${a.state}`)
      .join("、"),
  );
  console.log("合計", Math.round((Date.now() - t0) / 1000), "秒");
} finally {
  host.stop();
}

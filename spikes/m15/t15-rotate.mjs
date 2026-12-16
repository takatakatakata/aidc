// M15 段階C：横向きにしたとき、AXe が端末の向きをどう見るか（押す位置の計算のため）
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IosSimulators } from "../../packages/engine/src/ios.ts";

const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "aidc-t15-")));
const { mkdirSync } = await import("node:fs");
mkdirSync(join(dataDir, "ios"));
const ios = new IosSimulators({ dataDir });
const ac = new AbortController();
const f = await ios.find();
const device = process.argv[2] ?? "ipad";
const sim = await ios.boot({ device }, 9, f, ac.signal);
const show = async (n) => {
  const d = await sim.axe(["--output", "json", "displays"].slice(2));
  const ui = await sim.elements(ac.signal).catch((e) => e.message);
  console.log(
    n,
    d.out || d.err,
    JSON.stringify(ui.screen),
    (ui.list ?? []).slice(0, 3).map((e) => `${e.type}${e.label}${e.value}@${e.x},${e.y}`),
  );
};
try {
  if (process.argv[3]) console.log(await sim.ctl(["launch", sim.udid, process.argv[3]]));
  await new Promise((r) => setTimeout(r, 4000));
  await show("はじめ");
  console.log(await sim.axe(["rotate", "right"]));
  await show("右へ");
  await new Promise((r) => setTimeout(r, 3000));
  await show("3秒後");
} finally {
  await sim.close();
  rmSync(dataDir, { recursive: true, force: true });
}
process.exit(0);

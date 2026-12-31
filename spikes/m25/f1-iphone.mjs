// M25 F1：Swift の小さなアプリを、AIDC の「iPhone にインストール」と同じ部品で iPhone に入れる。
//   node --no-warnings --experimental-transform-types spikes/m25/f1-iphone.mjs check iPhone   準備ができているかだけを見る
//   node …                                          spikes/m25/f1-iphone.mjs install iPhone 組み立て、署名し、入れて起動する
// チームの ID・端末の名前・識別子は出力に出さない。新しい登録やプロファイルの用意はしない（足りなければ止まる）
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deviceKey, deviceReady, MacIphone, planIphone } from "../../packages/engine/src/iphone.ts";

const tool = new MacIphone();
// 入れる先は、種類の始まり（iPhone か iPad）で必ず選ぶ。何台もつながっていると、選ばないと別の端末に入る
const kind = process.argv[3] ?? "";
const facts = await tool.facts();
const found = facts.devices.filter((d) => deviceReady(d) && kind && d.model.startsWith(kind));
if (found.length !== 1) {
  console.log(`入れる先を1台に決められません（${kind || "種類の指定なし"}：${found.length}台）`);
  process.exit(1);
}
const { view, use } = planIphone(facts, Date.now(), deviceKey(found[0].udid));
const ok = Boolean(use?.profile) && use.device.udid === found[0].udid;
console.log(`入れる先：${found[0].model}`);
console.log(ok ? "準備ができています" : `準備が足りません：${tool.mask(JSON.stringify(view, null, 1))}`);
if (process.argv[2] !== "install" || !ok) process.exit(ok ? 0 : 1);

const src = join(import.meta.dirname, "f1-native");
const work = mkdtempSync(join(tmpdir(), "aidc-f1-"));
const signal = AbortSignal.timeout(180_000);
try {
  const app = join(work, "F1.app");
  mkdirSync(app);
  cpSync(join(src, "Info.plist"), join(app, "Info.plist"));
  execFileSync("xcrun", [
    "-sdk",
    "iphoneos",
    "swiftc",
    "-parse-as-library",
    "-target",
    "arm64-apple-ios17.0",
    "-o",
    join(app, "F1"),
    join(src, "F1.swift"),
  ]);
  await tool.sign(app, "aidc.m25.f1", use, signal);
  console.log("署名しました");
  await tool.install(app, use.device, signal);
  await tool.launch("aidc.m25.f1", use.device, signal);
  console.log("入れて起動しました");
} catch (e) {
  console.log(tool.mask(`${e.message}\n${e.log ?? ""}`));
  process.exitCode = 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}

// M25 F7：Unity が書き出した Xcode のプロジェクトを、AIDC の「iPhone にインストール」と同じ部品でビルドし、入れて起動する。
//   node --no-warnings --experimental-transform-types spikes/m25/f7-iphone.mjs build          ビルドだけ（iPhone には触れない）
//   node …                                          spikes/m25/f7-iphone.mjs check iPhone   入れる先の準備だけを見る
//   node …                                          spikes/m25/f7-iphone.mjs install iPhone ビルドしたものを入れて起動する
// チームの ID・端末の名前・識別子は出力に出さない。新しい登録やプロファイルの用意はしない（足りなければ止まる）
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { checkIosProject, deviceKey, deviceReady, MacIphone, planIphone } from "../../packages/engine/src/iphone.ts";
import { copyTree } from "../../packages/engine/src/tryout.ts";

const [, , what, kind = ""] = process.argv;
const out = join(import.meta.dirname, "out", "f7");
const built = join(out, "Chat.app");
const tool = new MacIphone();
const work = mkdtempSync(join(tmpdir(), "aidc-f7-"));
const signal = AbortSignal.timeout(480_000);
try {
  if (what === "build") {
    const { project, bytes } = checkIosProject(join(out, "unity"), "Build/ios/Unity-iPhone.xcodeproj");
    console.log(`製品の確認を通った（${(bytes / 1e6).toFixed(0)}MB）`);
    // 製品と同じく、写しをビルドする（ビルドの途中でプロジェクトの中に書くため。元のフォルダには書かせない）
    const copy = join(work, "project");
    await copyTree(dirname(project), copy, signal);
    const app = await tool.build(join(copy, basename(project)), work, signal);
    rmSync(built, { recursive: true, force: true });
    cpSync(app, built, { recursive: true, verbatimSymlinks: true });
    console.log("ビルドできた");
  } else {
    const facts = await tool.facts();
    const found = facts.devices.filter((d) => deviceReady(d) && kind && d.model.startsWith(kind));
    if (found.length !== 1) throw new Error(`入れる先を1台に決められません（${kind}：${found.length}台）`);
    const { view, use } = planIphone(facts, Date.now(), deviceKey(found[0].udid));
    if (!use?.profile || use.device.udid !== found[0].udid)
      throw new Error(`準備が足りません：${JSON.stringify(view)}`);
    console.log(`入れる先：${found[0].model}。準備ができています`);
    if (what === "install" && existsSync(built)) {
      const app = join(work, "Chat.app");
      cpSync(built, app, { recursive: true, verbatimSymlinks: true });
      await tool.sign(app, "aidc.sample.chat", use, signal);
      await tool.install(app, use.device, signal);
      await tool.launch("aidc.sample.chat", use.device, signal);
      console.log("入れて起動しました");
    }
  }
} catch (e) {
  console.log(tool.mask(`${e.message}\n${e.log ?? ""}`));
  process.exitCode = 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}

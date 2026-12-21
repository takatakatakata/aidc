// 技術検証 M20 t4：Unity が書き出した Xcode のプロジェクトを、AIDC の「iPhone に入れる」の部品で組み立て、署名し、iPhone に入れて起動する。
// 出力に端末の名前や ID は出さない。  node --experimental-transform-types spikes/m20/t4-device.mjs [check]
import { join } from "node:path";
import {
  checkIosLaunch,
  IphoneInstalls,
  iphoneBundleId,
  MacIphone,
  planIphone,
} from "../../packages/engine/src/iphone.ts";
import { copyTree } from "../../packages/engine/src/tryout.ts";

// 2つめの引数：書き出したプロジェクトのあるフォルダ（省くと t2 の書き出し）
const root = process.argv[3] ?? join(import.meta.dirname, "out", "ios");
const t0 = Date.now();
const sec = () => `${Math.round((Date.now() - t0) / 100) / 10}s`;
const tool = new MacIphone();
const f = await tool.facts();
const plan = planIphone(f);
console.log(
  `使える=${Boolean(plan.use)} 端末=${f.devices.length} 足りないもの=${tool.mask((plan.view.missing ?? []).join("／"))} ${sec()}`,
);
const checked = await checkIosLaunch(root, "Build/ios/Unity-iPhone.xcodeproj");
console.log(`確かめ ${checked.kind} ${(checked.bytes / 1e6).toFixed(0)}MB ${sec()}`);
if (process.argv[2] !== "check" && plan.use) {
  const installs = new IphoneInstalls({
    tool,
    copy: copyTree,
    onChange: () => {
      const j = installs.job;
      if (j) console.log(`${sec()} ${j.state}${j.error ? ` ${tool.mask(j.error)}` : ""}`);
    },
  });
  await new Promise((done) => {
    installs.start(
      {
        projectId: "m20-sample",
        title: "見本",
        source: { kind: checked.kind, path: checked.path },
        bundleId: iphoneBundleId("m20-sample"),
      },
      () => console.log("入れた"),
    );
    const t = setInterval(async () => {
      if (installs.busy()) return;
      clearInterval(t);
      if (installs.job?.log)
        (await import("node:fs")).writeFileSync(join(root, "..", "t4-job.log"), tool.mask(installs.job.log));
      if (installs.job?.log)
        console.log(
          tool
            .mask(installs.job.log)
            .split("\n")
            .filter((l) => /denied|not permitted|Exception|rror:|EPERM/.test(l))
            .slice(0, 12)
            .join("\n")
            .slice(0, 3500),
        );
      done();
    }, 300);
  });
}

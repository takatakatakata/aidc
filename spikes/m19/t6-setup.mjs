// M19 段階A：この Mac の署名と iPhone の準備の様子を、画面に示す形（名前・ID なし）で出す
//   node --experimental-transform-types spikes/m19/t6-setup.mjs
import { MacIphone, planIphone } from "../../packages/engine/src/iphone.ts";

const t0 = Date.now();
const f = await new MacIphone().facts();
console.log(`${Date.now() - t0}ms 証明書 ${f.certs.length} プロファイル ${f.profiles.length} 端末 ${f.devices.length}`);
console.log(JSON.stringify(planIphone(f).view, null, 1));

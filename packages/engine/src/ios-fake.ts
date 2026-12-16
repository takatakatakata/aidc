import type { IosStatus } from "@aidc/shared";
import { EXPO_GO, type IosHost, missingText } from "./ios.ts";
import { IosInputError } from "./ios-metro.ts";

/**
 * シミュレーターを使わない iOS での確認（画面の試験用。e2e では AIDC_IOS=fake で使う）。
 * 初めは Expo Go だけが足りず、取るとそろう
 */
export function fakeIos(missing: Partial<Pick<IosStatus, "xcode" | "simulator" | "axe">> = {}): IosHost {
  let expoGo = false;
  const status = async (): Promise<IosStatus> => {
    const parts = {
      xcode: { ok: true, version: "26.3" },
      simulator: { ok: true, version: "26.3.1" },
      axe: { ok: true, version: "2.3.0" },
      ...missing,
      expoGo: expoGo ? { ok: true, version: EXPO_GO.version } : { ok: false, problem: "まだ取っていません。" },
    };
    return {
      ...parts,
      ready: Object.values(parts).every((p) => p.ok),
      sdk: EXPO_GO.sdk,
      expoGoVersion: EXPO_GO.version,
      expoGoBytes: EXPO_GO.bytes,
      expoGoSource: EXPO_GO.source,
    };
  };
  return {
    status,
    download: () => {
      expoGo = true;
      return status();
    },
    async check(_root, input) {
      const why = missingText(await status());
      if (why) throw new IosInputError(why);
      return {
        device: input.device === "ipad" ? "iPad (A16)" : "iPhone 17",
        ios: "26.3.1",
        opened: true,
        steps: ["開いた（試験）", ...input.steps.map((s, i) => `${i + 1}. ${JSON.stringify(s)}`)],
        console: [],
        errors: [],
        shots: [],
        timedOut: false,
      };
    },
    async stop() {},
  };
}

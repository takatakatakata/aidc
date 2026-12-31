import type { TryAppLinks } from "@aidc/shared";
import { expoInfo } from "./expo-go.ts";
import { iosApps, iphoneBundleId } from "./iphone.ts";
import type { Ctx } from "./ops.ts";
import { appAddress } from "./try-address.ts";

/** プレビューのサーバーに、iPhone・iPad のアプリからつなぐリンク（Q122 (13) の (g)）。address はその端末の鍵を含む住所 */
export function appLinks(ctx: Ctx, projectId: string, address: string): TryAppLinks {
  const to = appAddress(address);
  const link = expoInfo(ctx, projectId).published?.link;
  return {
    expo: link ? `${link}/--/${to}` : null,
    installed: iosApps(ctx, projectId).apps.length ? `${iphoneBundleId(projectId)}://open${to}` : null,
  };
}

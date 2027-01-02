import type { TryAppLinks } from "@aidc/shared";
import { iosApps, iphoneBundleId } from "./iphone.ts";
import type { Ctx } from "./ops.ts";
import { appAddress } from "./try-address.ts";

/** プレビューのサーバーに、iPhone・iPad のアプリからつなぐリンク（Q122 (13) の (g)）。address はその端末の鍵を含む住所 */
export function appLinks(ctx: Ctx, projectId: string, address: string): TryAppLinks {
  const to = appAddress(address);
  return {
    installed: iosApps(ctx, projectId).apps.length ? `${iphoneBundleId(projectId)}://open${to}` : null,
  };
}

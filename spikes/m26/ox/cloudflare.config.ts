import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "futari-ox",
    compatibilityDate: "2026-12-17",
    entrypoint,
    // 画面のファイルは Cloudflare が直接返し、次の2つだけプログラムが受ける
    assets: { runWorkerFirst: ["/ws/*", "/version"] },
    exports: { Room: exports.durableObject({ storage: "sqlite" }) },
    env: { VERSION: bindings.text("0.1.0") },
    // 呼び出しごとの自動の記録には部屋の番号（住所）が入るため、自分で書いたものだけを残す
    observability: { enabled: true, logs: { enabled: true, invocationLogs: false } },
  },
});

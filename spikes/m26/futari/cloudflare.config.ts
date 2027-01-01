import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/worker.ts" with { type: "cf-worker" };

// 時間の値。試験のために短くできるのは開発時（cf dev）だけで、公開用の組み立てでは常にこの値
const TIMES = {
  ROOM_IDLE_MS: "600000", // だれもいない部屋を消すまで（10分）
  HEARTBEAT_MS: "10000", // 接続の生存を確かめる間隔
  SILENCE_TIMEOUT_MS: "25000", // 返事がなければ切れたとみなすまで
  CREATE_WINDOW_MS: "600000", // 部屋を作る回数を数える幅（10分。だれも入らない部屋が残る時間以上にする）
};

export default defineConfig(({ mode }) => {
  const time = (name: keyof typeof TIMES) =>
    bindings.text((mode === "development" && process.env[name]) || TIMES[name]);
  return {
    worker: {
      name: "futari-marubatsu",
      compatibilityDate: "2026-12-01",
      entrypoint,
      // /api と /ws だけ Worker が受け、ほかは静的ファイルを返す
      assets: { runWorkerFirst: ["/api/*", "/ws"] },
      exports: {
        Room: exports.durableObject({ storage: "sqlite" }),
        // 全体の部屋の数と、接続元ごとの数を数える（1つだけ使う）
        Registry: exports.durableObject({ storage: "sqlite" }),
      },
      env: {
        ROOM_IDLE_MS: time("ROOM_IDLE_MS"),
        HEARTBEAT_MS: time("HEARTBEAT_MS"),
        SILENCE_TIMEOUT_MS: time("SILENCE_TIMEOUT_MS"),
        CREATE_WINDOW_MS: time("CREATE_WINDOW_MS"),
      },
      // 部屋の番号や送られた中身が残らないように、Cloudflare 側の記録はすべて切る
      observability: {
        enabled: false,
        redactQueryString: true,
        logs: { enabled: false, invocationLogs: false, persist: false },
        traces: { enabled: false, persist: false },
      },
      logpush: false,
    },
  };
});

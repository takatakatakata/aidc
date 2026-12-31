import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.{ts,tsx}"],
    environment: "node",
    // 実際のプロセスや git を動かす試験が多く、混んでいると標準の5秒を超えることがある（単独では1〜3秒）
    testTimeout: 20_000,
    // 試験の一時ファイルを1つのフォルダにまとめ、終わったら消す
    globalSetup: ["scripts/test-tmp.ts"],
  },
});

import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.{ts,tsx}"],
    environment: "node",
    // 試験の一時ファイルを1つのフォルダにまとめ、終わったら消す
    globalSetup: ["scripts/test-tmp.ts"],
  },
});

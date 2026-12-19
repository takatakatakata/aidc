import { defineConfig } from "@playwright/test";

// Electron のアプリを起動して画面を確かめる試験。先に pnpm build が必要（pnpm test:e2e が行う）
export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  reporter: [["list"]],
  workers: 1,
  // 試験とアプリの一時ファイルを1つのフォルダにまとめ、終わったら消す
  globalSetup: "./scripts/test-tmp.ts",
});

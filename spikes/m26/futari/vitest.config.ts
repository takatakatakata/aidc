import { defineConfig } from "vitest/config";

// vite.config.ts（Cloudflare のプラグイン）を試験の実行には使わない。サーバーの試験は子プロセスで起動する
export default defineConfig({
  test: { include: ["test/**/*.test.ts"], testTimeout: 30_000, hookTimeout: 60_000,
    // Vite は同じフォルダで開発用サーバーを2つ起動できないので、ファイルは順に動かす
    fileParallelism: false },
});

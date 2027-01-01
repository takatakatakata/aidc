import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// 開発用サーバーが手元に残すトレース・ログと、それを見る画面（Local Explorer）を切る
process.env.X_LOCAL_EXPLORER ??= "false";
process.env.X_LOCAL_OBSERVABILITY ??= "false";

export default defineConfig({
  plugins: [
    // 開発用サーバーが画面に差し込む通信（/@vite/client）は使わない
    {
      name: "no-vite-client",
      apply: "serve",
      transformIndexHtml: {
        order: "post",
        handler: (html) => html.replace(/<script type="module" src="\/@vite\/client"><\/script>\s*/, ""),
      },
    },
    cloudflare({
      remoteBindings: false,
      inspectorPort: false,
      ...(process.env.STATE_DIR ? { persistState: { path: process.env.STATE_DIR } } : {}),
    }),
  ],
  server: {
    host: "127.0.0.1",
    port: Number(process.env.PORT) || 5173,
    strictPort: true,
    // 公開後と同じ動き（サーバーが戻ったら自分でつなぎ直す）にするため、自動の読み込み直しは使わない
    hmr: false,
  },
});

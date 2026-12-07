import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

// 配布する画面にだけ CSP を付ける（開発中は Vite の差し込むスクリプトを許すため付けない）
const csp: Plugin = {
  name: "aidc-csp",
  apply: "build",
  transformIndexHtml: () => [
    {
      tag: "meta",
      attrs: {
        "http-equiv": "Content-Security-Policy",
        content: "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:",
      },
      injectTo: "head-prepend",
    },
  ],
};

// Electron の画面として file:// から読むため、相対パスで出力する
export default defineConfig({
  base: "./",
  plugins: [react(), csp],
  server: { port: 5173, strictPort: true, host: "127.0.0.1" },
  build: { outDir: "dist", emptyOutDir: true, target: "chrome140" },
});

import { cpSync } from "node:fs";
import { join } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

// PDF の表示（pdf.js）に要る文字の対応表（日本語など）と標準フォントを、画面と一緒に配る（public/pdfjs は Git に含めない）
const pdfjs = join(import.meta.dirname, "node_modules", "pdfjs-dist");
for (const dir of ["cmaps", "standard_fonts"]) {
  cpSync(join(pdfjs, dir), join(import.meta.dirname, "public", "pdfjs", dir), { recursive: true });
}

// 配布する画面にだけ CSP を付ける（開発中は Vite の差し込むスクリプトを許すため付けない）
const csp: Plugin = {
  name: "aidc-csp",
  apply: "build",
  transformIndexHtml: () => [
    {
      tag: "meta",
      attrs: {
        "http-equiv": "Content-Security-Policy",
        content:
          "default-src 'self'; frame-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: aidc-file:; media-src 'self' aidc-file:; connect-src 'self' aidc-file:; worker-src 'self' blob:; font-src 'self' data: blob:; manifest-src 'self'",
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
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // PCは Electron、スマホは iPhone の Safari（ホーム画面に追加したWebアプリ）
    target: ["chrome140", "safari18"],
    // 外部の部品は画面のコードと分けて出す（画面を直しても変わらず、大きさの警告の対象を分けて見られる）
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "react", test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
            // PDF の表示（pdfjs-dist）は開いたときに読むので、ここに含めない
            { name: "vendor", test: /node_modules[\\/](?!\.pnpm[\\/]pdfjs-dist|pdfjs-dist)/ },
          ],
        },
      },
    },
  },
});

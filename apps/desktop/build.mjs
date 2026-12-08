// Electron のメインと preload を1ファイルずつにまとめ、画面（apps/web/dist）を dist/renderer に置く。
// 実行サービス・保存・AI接続のコードはメインに取り込むため、配布物に node_modules を含めない。
import { cpSync, existsSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, "dist");
const withRenderer = !process.argv.includes("--no-renderer");

const common = {
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node24",
  external: ["electron"],
  sourcemap: true,
  logLevel: "warning",
};
// 画面に頼らない復元処理（pnpm restore）。Electron を使わず Node.js で動かす
const restore = () =>
  build({ ...common, entryPoints: [join(here, "src/restore-main.ts")], outfile: join(dist, "restore.cjs") });
if (process.argv.includes("--restore-only")) {
  await restore();
  process.exit(0);
}
rmSync(dist, { recursive: true, force: true });
await build({ ...common, entryPoints: [join(here, "src/main.ts")], outfile: join(dist, "main.cjs") });
await restore();
await build({ ...common, entryPoints: [join(here, "src/preload.ts")], outfile: join(dist, "preload.cjs") });

if (withRenderer) {
  const web = join(here, "..", "web", "dist");
  if (!existsSync(join(web, "index.html"))) {
    console.error("画面がビルドされていません。先に pnpm --filter @aidc/web build を実行してください");
    process.exit(1);
  }
  cpSync(web, join(dist, "renderer"), { recursive: true });
}
console.log("built apps/desktop/dist");

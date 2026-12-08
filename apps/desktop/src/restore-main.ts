// 開発中（clone したもの）の復元処理の入口：pnpm restore（apps/desktop/dist/restore.cjs を Node.js で動かす）。
// データの保存場所は、AIDC_DATA_DIR か --data-dir、なければ開発用の .aidc-dev
import { join } from "node:path";
import { runInTerminal } from "./restore-cli.ts";

const dataDir = process.env.AIDC_DATA_DIR ?? join(__dirname, "..", "..", "..", ".aidc-dev");
runInTerminal(process.argv.slice(2), dataDir, process.env.npm_package_version ?? "dev").then(
  (code) => process.exit(code),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);

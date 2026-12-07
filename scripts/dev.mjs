// 開発用の起動：画面は Vite の開発サーバーから読み、変更をすぐ反映する。
// Electron のメイン側を変えたときは、終了してもう一度 pnpm dev を実行する。
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const DEV_URL = "http://127.0.0.1:5173/";
const children = [];
const run = (cmd, args, opts = {}) => {
  const c = spawn(cmd, args, { cwd: root, stdio: "inherit", ...opts });
  children.push(c);
  return c;
};
const stopAll = (code = 0) => {
  for (const c of children) if (c.exitCode === null) c.kill();
  process.exit(code);
};
process.on("SIGINT", () => stopAll(0));
process.on("SIGTERM", () => stopAll(0));

const build = run("node", ["apps/desktop/build.mjs", "--no-renderer"]);
const built = await new Promise((r) => build.on("exit", r));
if (built !== 0) stopAll(1);

run("pnpm", ["--filter", "@aidc/web", "dev"]);

// 開発サーバーが応答するまで待つ
for (let i = 0; i < 100; i++) {
  try {
    if ((await fetch(DEV_URL)).ok) break;
  } catch {}
  await new Promise((r) => setTimeout(r, 200));
}

const electronBin = join(root, "apps/desktop/node_modules/.bin/electron");
const app = run(electronBin, ["apps/desktop"], { env: { ...process.env, VITE_DEV_URL: DEV_URL } });
app.on("exit", (code) => stopAll(code ?? 0));

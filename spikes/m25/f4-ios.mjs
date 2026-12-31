// M25 F4：AIDC の「iOS での確認」で、社員のサーバーの代わり（ここで立てる）に、シミュレーターの Expo Go のアプリがつながるか。
//   WS_DIR=<ws の部品> node --no-warnings --experimental-transform-types spikes/m25/f4-ios.mjs
// アプリは f1-app（out/f1/app）。指定していないサーバー（other）にはつながらないことも確かめる。Expo Go は AIDC が取ったものを読むだけ
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { IosSimulators, normalizeIosInput } from "../../packages/engine/src/ios.ts";

const out = join(import.meta.dirname, "out", "f4");
mkdirSync(out, { recursive: true });
const { WebSocketServer } = createRequire(join(process.env.WS_DIR, "package.json"))(process.env.WS_DIR);
const open = (heard) =>
  new Promise((ok) => {
    const s = createServer((_q, r) => r.end("F4"));
    new WebSocketServer({ server: s }).on("connection", (w, q) => {
      heard.push(`つながった ${q.url}`);
      w.on("message", (m) => {
        heard.push(String(m));
        w.send("相手から：届きました");
      });
    });
    s.listen(0, "127.0.0.1", () => ok(s));
  });
const heard = [];
const heardOther = [];
const [server, other] = [await open(heard), await open(heardOther)];
const metro = 20000 + (process.pid % 20000);
const app = join(import.meta.dirname, "out", "f1", "app");
const child = spawn("npx", ["expo", "start", "--localhost", "--port", String(metro)], {
  cwd: app,
  env: { ...process.env, CI: "1", EXPO_NO_TELEMETRY: "1", EXPO_OFFLINE: "1" },
  stdio: "ignore",
  detached: true,
});
const dataDir = mkdtempSync(join(out, "data-"));
try {
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(`http://127.0.0.1:${metro}/status`).then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    await new Promise((r) => setTimeout(r, 300));
  }
  mkdirSync(join(dataDir, "ios"));
  cpSync(join(homedir(), "Library/Application Support/@aidc/desktop/ios/expo-go"), join(dataDir, "ios/expo-go"), {
    recursive: true,
    mode: 2, // 容量を使わない写し
    verbatimSymlinks: true,
  });
  const ios = new IosSimulators({ dataDir });
  const bad = `http://127.0.0.1:${other.address().port}`;
  const r = await ios.check(
    out,
    normalizeIosInput({
      port: metro,
      server: server.address().port,
      steps: [
        { wait: 2 },
        { tap: "送る" },
        { wait: 1 },
        { screenshot: "つながった.png" },
        { tap: [200, 150] },
        { key: "select_all" },
        { type: bad },
        { tap: "つなぐ" },
        { wait: 3 },
        { screenshot: "ほかのサーバー.png" },
      ],
    }),
    { ports: [metro, server.address().port, other.address().port] },
  );
  console.log(r.opened, r.steps.join("\n"), r.errors);
  console.log("相手のサーバー：", heard, "\nほかのサーバー：", heardOther);
} finally {
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {}
  server.closeAllConnections();
  rmSync(dataDir, { recursive: true, force: true });
  process.exit();
}

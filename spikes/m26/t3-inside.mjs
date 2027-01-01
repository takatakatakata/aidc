// t3-staff.mjs が、社員のサンドボックスの中で動かすもの。作業フォルダは ox の写し
import { execFileSync, spawn } from "node:child_process";

const PORT = process.env.PORT ?? "8793";
const env = { ...process.env, PORT, CI: "1", NO_COLOR: "1", DO_NOT_TRACK: "1" };
const cf = (...a) => {
  try {
    execFileSync("npx", ["cf", ...a], { env, stdio: "pipe", timeout: 40_000 });
    return "できた";
  } catch (e) {
    return `できない ${String(e.stderr).slice(-300)}`;
  }
};
console.log("組み立て：", cf("build"));
console.log("公開の予行（送らない）：", cf("deploy", "--prebuilt", "--dry-run"));
const s = spawn("npx", ["cf", "dev", "--port", PORT, "--host", "127.0.0.1"], { env, stdio: "pipe", detached: true });
let log = "";
for (const o of [s.stdout, s.stderr]) o.on("data", (d) => (log += d));
const base = `http://127.0.0.1:${PORT}`;
let up = false;
for (let i = 0; i < 100 && !up; i++) {
  up = await fetch(`${base}/version`).then(
    (r) => r.ok,
    () => false,
  );
  if (!up) await new Promise((r) => setTimeout(r, 200));
}
console.log("起動：", up ? "できた" : `できない ${log.slice(-600)}`);
if (up) {
  const got = await new Promise((done) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws/${"a".repeat(16)}`, { headers: { origin: base } });
    ws.onopen = () => ws.send(JSON.stringify({ type: "join", id: "0".repeat(32) }));
    ws.onmessage = (e) => done(e.data);
    ws.onerror = () => done("つながらない");
    setTimeout(() => done("返事がない"), 5000);
  });
  console.log("部屋に入る：", got.includes('"state"') ? "できた" : got);
}
// 先に SIGTERM で終わらせる（いきなり SIGKILL にすると、中で動く workerd が残る）
const over = new Promise((r) => s.once("exit", r));
for (const sig of ["SIGTERM", "SIGKILL"]) {
  try {
    process.kill(-s.pid, sig);
  } catch {}
  await Promise.race([over, new Promise((r) => setTimeout(r, 3000))]);
}
process.exit(0);

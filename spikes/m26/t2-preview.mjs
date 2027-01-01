// M26 段階B の1：AIDC のプレビューと同じサンドボックスの中で、Cloudflare 版のサーバーが起きるかを見る。AIは使わない。
//   node --experimental-transform-types spikes/m26/t2-preview.mjs [サーバーのコマンド]
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { realNode } from "../../packages/engine/src/fence.ts";
import { relayTo, startServer } from "../../packages/engine/src/try-server.ts";

const command = process.argv[2] ?? "cf dev --port $PORT --host 127.0.0.1";
const work = realpathSync(mkdtempSync(join(tmpdir(), "aidc-m26-")));
execFileSync("/bin/cp", ["-Rc", join(import.meta.dirname, "ox"), join(work, "app")]);
let code = 1;
try {
  const t = Date.now();
  const s = await startServer({
    work,
    cwd: join(work, "app"),
    command,
    node: await realNode(),
    readyMs: 20_000,
    env: { DO_NOT_TRACK: "1" },
  });
  console.log(`起きた：${Date.now() - t}ms`);
  const relay = await relayTo(s);
  const origin = `http://127.0.0.1:${relay.port}`;
  console.log("版：", await (await fetch(`${origin}/version`)).text());
  const got = await new Promise((done) => {
    const ws = new WebSocket(`ws://127.0.0.1:${relay.port}/ws/${"a".repeat(16)}`, { headers: { origin } });
    ws.onopen = () => ws.send(JSON.stringify({ type: "join", id: "0".repeat(32) }));
    ws.onmessage = (e) => done(e.data);
    ws.onerror = () => done("つながらない");
    setTimeout(() => done("返事がない"), 5000);
  });
  console.log("対戦：", got);
  code = got.includes('"type":"state"') ? 0 : 1;
  relay.close();
  await s.stop();
} catch (e) {
  console.log("起きない：", e.message, "\n", e.log);
} finally {
  rmSync(work, { recursive: true, force: true });
}
process.exit(code);

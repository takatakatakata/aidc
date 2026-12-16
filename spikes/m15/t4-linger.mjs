// M15 段階A：裏でサーバーを動かしたまま最後の返答を終えたとき、読むのをやめて切り上げても
// (1) すぐ終わるか (2) サーバーが止まるか (3) 会話を --resume で続けられるか を、実際の Claude Code で確かめる。
//   node --experimental-transform-types spikes/m15/t4-linger.mjs
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeCodeConnector } from "../../packages/agent/src/index.ts";
import { freePort, ServerWatch } from "../../packages/engine/src/devenv.ts";

const cwd = realpathSync(mkdtempSync(join(tmpdir(), "aidc-m15-linger-")));
const port = await freePort();
const id = randomUUID();
const base = {
  cwd,
  model: "haiku",
  effort: "low",
  tools: ["Bash"],
  sandbox: true,
  network: { allowedDomains: [], allowLocalBinding: true },
};
const up = () =>
  fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1000) }).then(
    (r) => r.status,
    () => "つながらない",
  );
const turn = async (req) => {
  let watch;
  let result;
  const t0 = Date.now();
  let finishedAt = 0;
  for await (const e of new ClaudeCodeConnector().run({
    ...base,
    ...req,
    recordPath: join(import.meta.dirname, "out", "t4", req.newSessionId ? "1.jsonl" : "2.jsonl"),
  })) {
    if (e.kind === "process") watch = new ServerWatch({ rootPid: e.pid, cwd, onBlocked: () => {} }).start();
    if (e.kind === "finished") {
      result = { ok: e.ok, result: e.result, error: e.error };
      finishedAt = Date.now();
      if (req.newSessionId) console.log("最後の返答の時点のサーバー:", await up());
      // 再開した会話では、終わらなかった裏のコマンドの知らせの分として中身のない結果が先に届くため、最後まで読む
      if (req.newSessionId) break;
    }
  }
  watch?.stop();
  console.log({
    ...result,
    返答まで秒: (finishedAt - t0) / 1000,
    返答から終わりまで秒: (Date.now() - finishedAt) / 1000,
  });
};
await turn({
  newSessionId: id,
  prompt: `合い言葉は「みずうみ42」です。覚えてください。次に Bash の run_in_background で \`python3 -m http.server ${port} --bind 127.0.0.1\` を動かし、\`curl -s -o /dev/null http://127.0.0.1:${port}/\` を1回実行し、サーバーは止めずに「終わり」とだけ答えてください。`,
});
await new Promise((r) => setTimeout(r, 1500));
console.log("切り上げたあとのサーバー:", await up());
await turn({ sessionId: id, prompt: "さきほどの合い言葉だけを答えてください。" });
rmSync(cwd, { recursive: true, force: true });

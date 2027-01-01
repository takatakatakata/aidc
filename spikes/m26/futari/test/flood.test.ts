import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { DevServer, newSource, sleep } from "./helpers.ts";

// 本番は、部屋が消えるまでの時間と回数を数える幅がどちらも10分。同じ比のまま短くする
const MS = 5000;
const stateDir = mkdtempSync(join(tmpdir(), "marubatsu-flood-"));
const server = new DevServer(stateDir, MS, { CREATE_WINDOW_MS: String(MS) });

beforeAll(() => server.start());
afterAll(async () => {
  await server.stop();
  rmSync(stateDir, { recursive: true, force: true });
});

test("1か所だけで幅をまたいで作り続けても、部屋は全体の上限に近づかず、ほかの接続元は作れる", async () => {
  const attacker = newSource();
  /** 作れた時刻 */
  const made: number[] = [];
  const others: number[] = [];
  let refused = 0;
  const start = Date.now();
  // 幅の3つ分より長く、断られても押し続ける
  while (Date.now() - start < MS * 3 + 1000) {
    const response = await server.postRoom(attacker);
    if (response.status === 200) made.push(Date.now());
    else {
      expect(response.status).toBe(429); // 全体の上限（503）には当たらない
      refused++;
    }
    if (Date.now() - start >= others.length * 1000) {
      expect((await server.postRoom()).status, "ほかの接続元").toBe(200);
      others.push(Date.now());
    }
    await sleep(50);
  }
  expect(refused).toBeGreaterThan(50);
  // 幅をまたいで、また作れている
  expect(made.length).toBeGreaterThanOrEqual(30);
  // どの幅を取っても10回まで（500ms は応答を受け取る時刻のずれ）
  for (let i = 10; i < made.length; i++) expect(made[i]! - made[i - 10]!).toBeGreaterThan(MS - 500);

  // 残っている部屋の数を、上限まで埋めて確かめる（1か所の分と、ほかの接続元の最後の数個）
  let filled = 0;
  for (;;) {
    const response = await server.postRoom();
    if (response.status !== 200) {
      expect(response.status).toBe(503);
      break;
    }
    filled++;
    expect(filled).toBeLessThanOrEqual(100);
  }
  const held = 100 - filled;
  console.info(`確認: 1か所が作った ${made.length} 部屋、断られた ${refused} 回、残っていた部屋は全部で ${held}`);
  // 1か所の分は多くても20（消すのが少し遅れる分を含む）、ほかの接続元の分は多くても7
  expect(held).toBeLessThanOrEqual(27);
}, 60_000);

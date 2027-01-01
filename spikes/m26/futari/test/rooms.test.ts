import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { DevServer, Player, sleep } from "./helpers.ts";

const stateDir = mkdtempSync(join(tmpdir(), "marubatsu-rooms-"));
// 起動し直して数を確かめる間に部屋が消えない長さ
const IDLE_MS = 15_000;
const server = new DevServer(stateDir, IDLE_MS, { HEARTBEAT_MS: "500", SILENCE_TIMEOUT_MS: "1500" });

beforeAll(() => server.start());
afterAll(async () => {
  await server.stop();
  rmSync(stateDir, { recursive: true, force: true });
});

test("部屋は全体で100まで。起動し直しても数は同じで、部屋が消えれば空く", async () => {
  for (let i = 0; i < 99; i++) expect((await server.postRoom()).status).toBe(200);
  const code = await server.createRoom(); // 100個目
  const over = await server.postRoom();
  expect(over.status).toBe(503);
  expect(await over.json()).toEqual({ error: "rooms" });
  // 上限でも、いまある部屋には参加できる
  const player = await Player.join(server, code);
  expect((await player.next()).you).toBe("o");

  await server.stop(); // 接続中のまま止める（閉じる通知は届かない）
  await server.start();
  expect((await server.postRoom()).status).toBe(503);

  await sleep(IDLE_MS + 4000);
  for (let i = 0; i < 100; i++) expect((await server.postRoom()).status, `${i + 1}個目`).toBe(200);
  expect((await server.postRoom()).status).toBe(503);
}, 90_000);

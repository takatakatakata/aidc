import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { DevServer, newSource, newToken, Player, sleep } from "./helpers.ts";

const stateDir = mkdtempSync(join(tmpdir(), "marubatsu-limits-"));
const IDLE_MS = 4000;
const HEARTBEAT_MS = 500;
const TIMEOUT_MS = 1500;
const WINDOW_MS = 4000;
const server = new DevServer(stateDir, IDLE_MS, {
  HEARTBEAT_MS: String(HEARTBEAT_MS), SILENCE_TIMEOUT_MS: String(TIMEOUT_MS), CREATE_WINDOW_MS: String(WINDOW_MS),
});
/** 保存先と出力に残っていてはいけない接続元 */
const sources: string[] = [];
const source = (ip: string) => {
  sources.push(ip);
  return { "CF-Connecting-IP": ip };
};

beforeAll(() => server.start());
afterAll(async () => {
  await server.stop();
  rmSync(stateDir, { recursive: true, force: true });
});

/** 返事をする接続を n 本開く（番号は送らない）。断られたものは閉じる番号を返す */
async function openMany(code: string, headers: Record<string, string>, n: number) {
  const players: Player[] = [];
  for (let i = 0; i < n; i++) players.push(await Player.open(server, code, server.origin, headers));
  return players;
}

async function isRefused(player: Player) {
  return (await Promise.race([player.closed, sleep(400).then(() => null)])) === 4029;
}

async function closeAll(players: Player[]) {
  for (const p of players) p.ws.close();
  await sleep(500);
}

describe("知らせのない切断", () => {
  test("黙った相手は切れたと分かり、戻れば同じ席で続きを遊べる", async () => {
    const code = await server.createRoom();
    const tokens = [newToken(), newToken()] as const;
    const a = await Player.join(server, code, tokens[0]);
    await a.next();
    const b = await Player.join(server, code, tokens[1]);
    await a.next((m) => m.ready);
    a.send({ type: "move", cell: 4 });
    await b.next((m) => m.game?.board[4] === "o");

    // 返事をする間は、時間が過ぎても接続中のまま
    await sleep(TIMEOUT_MS * 2);
    expect(a.messages.some((m) => m.type === "state" && !m.opponentOnline)).toBe(false);
    expect(b.pings).toBeGreaterThan(2);

    b.silent = true;
    const start = Date.now();
    await a.next((m) => m.type === "state" && !m.opponentOnline);
    const took = Date.now() - start;
    expect(took).toBeGreaterThanOrEqual(TIMEOUT_MS - HEARTBEAT_MS - 100);
    expect(took).toBeLessThan(TIMEOUT_MS + HEARTBEAT_MS + 500);
    expect(await b.closed).toBe(4008);

    const b2 = await Player.join(server, code, tokens[1]);
    const state = await b2.next();
    expect(state.you).toBe("x");
    expect(state.game.board[4]).toBe("o");
    expect((await a.next((m) => m.type === "state")).opponentOnline).toBe(true);
    b2.send({ type: "move", cell: 0 });
    expect((await a.next((m) => m.game?.board[0] === "x")).game.turn).toBe("o");
    await closeAll([a, b2]);
  });

  test("2人とも黙った部屋は消える", async () => {
    const code = await server.createRoom();
    const a = await Player.join(server, code);
    const b = await Player.join(server, code);
    await b.next((m) => m.ready);
    a.silent = b.silent = true;
    await sleep(TIMEOUT_MS + IDLE_MS + 1000);
    expect(await (await Player.join(server, code)).closed).toBe(4004);
  });
});

describe("接続の上限", () => {
  test("同じ接続元は20まで。番号を送る前の接続も数える。閉じれば空く", async () => {
    const code = await server.createRoom();
    const headers = source("203.0.113.77");
    const players = await openMany(code, headers, 20);
    await sleep(300);
    expect(players.every((p) => p.ws.readyState === p.ws.OPEN)).toBe(true);
    const over = await Player.open(server, code, server.origin, headers);
    expect(await over.closed).toBe(4029);
    // ほかの部屋でも、ヘッダーの X-Forwarded-For を変えても、同じ接続元として数える
    const other = await server.createRoom();
    const forged = await Player.open(server, other, server.origin, { ...headers, "X-Forwarded-For": "192.0.2.1" });
    expect(await forged.closed).toBe(4029);
    const elsewhere = await Player.open(server, code, server.origin, source("203.0.113.78"));
    expect(await isRefused(elsewhere)).toBe(false);

    players.pop()!.ws.close();
    await sleep(300);
    const again = await Player.open(server, code, server.origin, headers);
    expect(await isRefused(again)).toBe(false);
    await closeAll([...players, again, elsewhere]);
  });

  test("知らせなしに切れた接続は数から外れる", async () => {
    const code = await server.createRoom();
    const headers = source("203.0.113.80");
    const players = await openMany(code, headers, 20);
    for (const p of players) p.silent = true;
    await sleep(TIMEOUT_MS + HEARTBEAT_MS * 2);
    const next = await openMany(code, headers, 20);
    for (const p of next) expect(await isRefused(p)).toBe(false);
    await closeAll(next);
  });

  test("IPv6 は先頭64ビットが同じなら1か所", async () => {
    const code = await server.createRoom();
    const players: Player[] = [];
    for (let i = 1; i <= 20; i++) {
      players.push(await Player.open(server, code, server.origin, source(`2001:db8:aaaa:bbbb::${i.toString(16)}`)));
    }
    const same = await Player.open(server, code, server.origin, source("2001:0DB8:AAAA:BBBB:ffff:ffff:ffff:fffe"));
    expect(await same.closed).toBe(4029);
    const different = await Player.open(server, code, server.origin, source("2001:db8:aaaa:bbbc::1"));
    expect(await isRefused(different)).toBe(false);
    await closeAll([...players, different]);
  });

  test("サーバーを起動し直すと、接続の数は残らない", async () => {
    const code = await server.createRoom();
    const headers = source("203.0.113.90");
    await openMany(code, headers, 20);
    await server.stop();
    await server.start();
    // 新しい部屋で数える（手元の実行環境は、起動し直した直後の部屋の見回りが数秒遅れることがあるため）
    const fresh = await server.createRoom();
    const keeper = await Player.join(server, fresh); // 部屋が時間切れで消えないように、1人は参加しておく
    const players = await openMany(fresh, headers, 20);
    for (const p of players) expect(await isRefused(p)).toBe(false);
    expect(await (await Player.open(server, fresh, server.origin, headers)).closed).toBe(4029);
    await closeAll([...players, keeper]);
  });
});

describe("部屋を作る回数", () => {
  test("同じ接続元は、決めた幅の間に10回まで。時間がたてばまた作れる", async () => {
    const ip = "203.0.113.100";
    sources.push(ip);
    for (let i = 0; i < 10; i++) expect((await server.postRoom(ip)).status).toBe(200);
    const over = await server.postRoom(ip);
    expect(over.status).toBe(429);
    const body = (await over.json()) as { error: string; retryAfter: number };
    expect(body.error).toBe("rate");
    expect(body.retryAfter).toBeGreaterThan(0);
    expect(body.retryAfter).toBeLessThanOrEqual(WINDOW_MS / 1000);
    expect((await server.postRoom(newSource())).status).toBe(200);
    await sleep(WINDOW_MS + 200);
    expect((await server.postRoom(ip)).status).toBe(200);
  });
});

describe("回数は休止で失われない", () => {
  // 休止は10秒、メモリからの追い出しは約140秒の無通信で起きる（手元の実行環境で測った値）。両方を超えて待つ
  test("160秒間何も届かなくても、回数は残る", async () => {
    // 幅を本来の10分にした、別の開発用サーバーで確かめる（同じフォルダで2つは起動できないので、先のは止める）
    await server.stop();
    const dir = mkdtempSync(join(tmpdir(), "marubatsu-quiet-"));
    const quiet = new DevServer(dir, IDLE_MS, { CREATE_WINDOW_MS: "600000" });
    try {
      await quiet.start();
      const ip = newSource();
      for (let i = 0; i < 10; i++) expect((await quiet.postRoom(ip)).status).toBe(200);
      await sleep(160_000);
      const over = await quiet.postRoom(ip);
      expect(over.status).toBe(429);
      const { retryAfter } = (await over.json()) as { retryAfter: number };
      expect(retryAfter).toBeGreaterThan(400);
      expect(retryAfter).toBeLessThanOrEqual(600 - 160);
    } finally {
      await quiet.stop();
      rmSync(dir, { recursive: true, force: true });
      await server.start();
    }
  }, 240_000);
});

describe("接続元の情報", () => {
  test("保存先と出力に、そのままの形でも単純なハッシュでも残らない", async () => {
    await sleep(300);
    await server.stop();
    const files = readdirSync(stateDir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
    expect(files.length).toBeGreaterThan(0);
    const everything = [server.output, ...files.map((f) => readFileSync(join(f.parentPath, f.name), "latin1"))].join("\n");
    const normalized = ["2001:db8:aaaa:bbbb/64", "2001:db8:aaaa:bbbc/64"];
    for (const ip of [...sources, ...normalized]) {
      expect(everything.includes(ip), "接続元が残っている").toBe(false);
      expect(everything.includes(createHash("sha256").update(ip).digest("hex")), "ハッシュが残っている").toBe(false);
    }
    console.info(`確認: ${sources.length}件の接続元を、出力 ${server.output.length} 文字と保存ファイル ${files.length} 個から検索`);
  });
});

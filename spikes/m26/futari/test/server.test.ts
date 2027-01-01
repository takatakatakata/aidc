import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { formatCode } from "../src/shared/code.ts";
import { DevServer, newToken, Player, sleep } from "./helpers.ts";

// 公開はせず、この Mac の中で開発用サーバーを子プロセスとして動かして確かめる
const stateDir = mkdtempSync(join(tmpdir(), "marubatsu-"));
const IDLE_MS = 3000;
const server = new DevServer(stateDir, IDLE_MS);
/** 記録に残っていてはいけない文字列 */
const secrets: string[] = [];

beforeAll(() => server.start());
afterAll(async () => {
  await server.stop();
  rmSync(stateDir, { recursive: true, force: true });
});

async function room() {
  const code = await server.createRoom();
  secrets.push(code, formatCode(code));
  return code;
}

async function pair(code: string) {
  const tokens = [newToken(), newToken()] as const;
  secrets.push(...tokens);
  const a = await Player.join(server, code, tokens[0]);
  await a.next((m) => m.type === "state");
  const b = await Player.join(server, code, tokens[1]);
  await a.next((m) => m.ready);
  await b.next((m) => m.ready);
  return { a, b, tokens };
}

async function move(from: Player, both: Player[], cell: number) {
  from.send({ type: "move", cell });
  const states = [];
  for (const p of both) states.push(await p.next((m) => m.type === "state" && m.game.board[cell] !== "-"));
  return states[0];
}

describe("対戦", () => {
  test("勝ち、もう一度、引き分けをサーバーが決める", async () => {
    const { a, b } = await pair(await room());
    b.send({ type: "move", cell: 0 });
    expect(await b.next()).toEqual({ type: "rejected", reason: "not_your_turn" });
    await move(a, [a, b], 0);
    b.send({ type: "move", cell: 0 });
    expect(await b.next()).toEqual({ type: "rejected", reason: "occupied" });
    await move(b, [a, b], 3);
    await move(a, [a, b], 1);
    await move(b, [a, b], 4);
    expect((await move(a, [a, b], 2)).game.winner).toBe("o");
    b.send({ type: "rematch" });
    const again = await a.next((m) => m.game?.round === 2);
    expect(again.game.turn).toBe("x");
    await b.next((m) => m.game?.round === 2);
    let last;
    for (const [i, cell] of [0, 1, 2, 4, 3, 5, 7, 6, 8].entries()) {
      await sleep(120); // 送信の上限にかからないようにする
      last = await move(i % 2 === 0 ? b : a, [a, b], cell);
    }
    expect(last.game.winner).toBe("draw");
    a.ws.close();
    b.ws.close();
  });

  test("相手がそろうまで手は打てない", async () => {
    const code = await room();
    const a = await Player.join(server, code);
    expect((await a.next()).ready).toBe(false);
    a.send({ type: "move", cell: 0 });
    expect(await a.next()).toEqual({ type: "rejected", reason: "waiting" });
    a.ws.close();
  });
});

describe("制限", () => {
  test("3人目は入れない", async () => {
    const code = await room();
    const { a, b } = await pair(code);
    const c = await Player.join(server, code);
    expect(await c.closed).toBe(4003);
    expect(c.messages).toEqual([]);
    a.ws.close();
    b.ws.close();
  });

  test("番号が違う接続と、存在しない部屋は入れない", async () => {
    const code = await room();
    const wrong = await Player.open(server, code);
    wrong.send({ type: "join", code: "ABCDEFGHJKMNPQRS", token: newToken() });
    expect(await wrong.closed).toBe(4004);
    const none = await Player.join(server, "ABCDEFGHJKMNPQRS");
    expect(await none.closed).toBe(4004);
  });

  test("Origin の違う接続と、Origin のない接続は断る", async () => {
    const code = await room();
    for (const origin of ["https://example.com", "http://127.0.0.1:1", `http://localhost:${server.port}`, "null"]) {
      await expect(Player.open(server, code, origin)).rejects.toThrow("403");
    }
    await expect(Player.open(server, code, "")).rejects.toThrow("403");
    for (const headers of [{}, { Origin: "https://example.com" }] as Record<string, string>[]) {
      const response = await fetch(`${server.origin}/api/rooms`, { method: "POST", headers });
      expect(response.status).toBe(403);
    }
  });

  test("localhost で開いた自分のページは使える", async () => {
    const origin = `http://localhost:${server.port}`;
    const response = await fetch(`${origin}/api/rooms`, { method: "POST", headers: { Origin: origin } });
    expect(response.status).toBe(200);
  });

  test("1秒に11回送ると閉じる", async () => {
    const a = await Player.join(server, await room()); // 参加で1回
    for (let i = 0; i < 9; i++) a.send({ type: "ping" });
    await sleep(300);
    expect(a.ws.readyState).toBe(a.ws.OPEN);
    a.send({ type: "ping" });
    expect(await a.closed).toBe(1008);
  });

  test("1KB を超えると閉じる（1KB ちょうどは通る）", async () => {
    const a = await Player.join(server, await room());
    await a.next();
    a.send("a".repeat(1024));
    a.send({ type: "ping" });
    expect(await a.next()).toEqual({ type: "pong" });
    a.send("a".repeat(1025));
    expect(await a.closed).toBe(1009);
    const b = await Player.join(server, await room());
    await b.next();
    b.send("あ".repeat(400)); // 400文字でも1200バイト
    expect(await b.closed).toBe(1009);
  });

  test("形のおかしいメッセージで壊れない", async () => {
    const code = await room();
    const a = await Player.join(server, code);
    await a.next();
    for (const bad of ["{", "null", "[]", '{"type":"move"}', '{"type":"move","cell":1e99}', '{"type":"__proto__"}']) a.send(bad);
    a.send({ type: "ping" });
    expect(await a.next((m) => m.type === "pong")).toBeTruthy();
    await sleep(1100);
    a.send(Buffer.from([1, 2, 3]));
    expect(await a.closed).toBe(1003);
    const b = await Player.join(server, code);
    expect(await b.next()).toBeTruthy();
    b.ws.close();
  });
});

describe("再接続と保存", () => {
  test("同じ合言葉なら同じ席に戻り、古い接続は閉じる", async () => {
    const code = await room();
    const { a, b, tokens } = await pair(code);
    await move(a, [a, b], 4);
    b.ws.close();
    expect((await a.next((m) => !m.opponentOnline)).ready).toBe(true);
    const b2 = await Player.join(server, code, tokens[1]);
    const state = await b2.next();
    expect(state.you).toBe("x");
    expect(state.game.board[4]).toBe("o");
    const a2 = await Player.join(server, code, tokens[0]);
    expect((await a2.next()).you).toBe("o");
    expect(await a.closed).toBe(4001);
    a2.ws.close();
    b2.ws.close();
  });

  test("サーバーを起動し直しても、盤面と席が残る", async () => {
    const code = await room();
    const { a, b, tokens } = await pair(code);
    await move(a, [a, b], 4);
    await move(b, [a, b], 0);
    await server.stop();
    await server.start();
    const a2 = await Player.join(server, code, tokens[0]);
    const state = await a2.next();
    expect(state.you).toBe("o");
    expect(state.game.board.join("")).toBe("x---o----");
    expect(state.game.turn).toBe("o");
    a2.ws.close();
  });
});

describe("削除", () => {
  test("だれも接続していない状態が続くと消える。接続中は消えない", async () => {
    const kept = await room();
    const keeper = await Player.join(server, kept);
    await keeper.next();
    const emptied = await room();
    const leaver = await Player.join(server, emptied);
    await leaver.next();
    const unused = await room();
    leaver.ws.close();
    await sleep(IDLE_MS + 1500);
    for (const code of [emptied, unused]) {
      expect(await (await Player.join(server, code)).closed).toBe(4004);
    }
    expect(keeper.ws.readyState).toBe(keeper.ws.OPEN);
    const friend = await Player.join(server, kept);
    expect((await friend.next()).ready).toBe(true);
    keeper.ws.close();
    friend.ws.close();
  });
});

describe("記録", () => {
  test("サーバーの出力と保存先に、番号・合言葉・送った中身が残らない", async () => {
    const marker = "KIROKU-KAKUNIN-7391";
    const code = await room();
    const a = await Player.join(server, code);
    await a.next();
    a.send(`{"broken ${marker}`);
    a.send({ type: "ping", note: marker });
    await a.next((m) => m.type === "pong");
    a.ws.close();
    await sleep(500);
    await server.stop();

    const files = readdirSync(stateDir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
    expect(files.length).toBeGreaterThan(0);
    const everything = [server.output, ...files.map((f) => readFileSync(join(f.parentPath, f.name), "latin1"))].join("\n");
    for (const secret of [...secrets, marker]) expect(everything.includes(secret), "残っている文字列がある").toBe(false);
    console.info(`確認: ${secrets.length}件の番号・合言葉を、出力 ${server.output.length} 文字と保存ファイル ${files.length} 個から検索`);
    console.info(server.output);
  });
});

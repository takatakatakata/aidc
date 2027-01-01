import { expect, test, vi } from "vitest";
import { Registry } from "../src/registry.ts";

// 途中でサーバーが落ちた状態は作れないので、数える部分だけを、保存先と部屋を置き換えて確かめる
vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(protected ctx: unknown, protected env: unknown) {}
  },
}));

test("上限に達したとき、実際にはない部屋を数から外す（作ったばかりの部屋は外さない）", async () => {
  vi.useFakeTimers();
  const stored = new Map<string, number>();
  const kv = {
    put: (k: string, v: number) => void stored.set(k, v),
    delete: (k: string) => stored.delete(k),
    list: ({ prefix }: { prefix: string }) => [...stored].filter(([k]) => k.startsWith(prefix)),
  };
  const alive = new Set<string>();
  const Room = { getByName: (key: string) => ({ exists: async () => alive.has(key) }) };
  const registry = new Registry(
    { storage: { kv, setAlarm: async () => {} }, exports: { Room } } as never, { HEARTBEAT_MS: "10000", CREATE_WINDOW_MS: "600000" } as never,
  );
  for (let i = 0; i < 100; i++) expect(await registry.createRoom(`s${i}`, `k${i}`)).toEqual({ ok: true });
  for (let i = 1; i < 100; i++) alive.add(`k${i}`); // k0 だけは部屋がない
  expect(await registry.createRoom("x", "new")).toEqual({ ok: false, reason: "rooms" });
  vi.advanceTimersByTime(61_000);
  expect(await registry.createRoom("x", "new")).toEqual({ ok: true });
  expect(stored.has("room:k0")).toBe(false);
  expect(stored.size).toBe(100);
  vi.useRealTimers();
});

// 手元の開発サーバーは短い無通信ではメモリを消さないので、休止を防ぐタイマーが途切れないことはここで確かめる
test("回数が残っている10分の間はタイマーとアラームが途切れず、過ぎれば止まる", async () => {
  vi.useFakeTimers();
  const kv = { put: () => {}, delete: () => {}, list: () => [] };
  // 幅は指定せず、既定値（10分）を使う
  let alarmAt: number | null = null;
  const setAlarm = async (at: number) => void (alarmAt = at);
  const registry = new Registry({ storage: { kv, setAlarm } } as never, { HEARTBEAT_MS: "10000" } as never);
  /** 予定の時刻が来たアラームを実行する。追い出されないように、70秒より短い間隔で続くことも確かめる */
  const runAlarm = async () => {
    if (alarmAt === null) return;
    expect(alarmAt - Date.now()).toBeLessThan(70_000);
    if (alarmAt > Date.now()) return;
    alarmAt = null;
    await registry.alarm();
  };
  for (let i = 0; i < 10; i++) await registry.createRoom("s", `k${i}`);
  for (let seconds = 5; seconds < 600; seconds += 5) {
    await vi.advanceTimersByTimeAsync(5000);
    expect(vi.getTimerCount(), `${seconds}秒後`).toBe(1);
    await runAlarm();
    expect(alarmAt, `${seconds}秒後のアラーム`).not.toBeNull();
  }
  expect(await registry.createRoom("s", "over")).toEqual({ ok: false, reason: "rate", retryAfter: 5 });
  await vi.advanceTimersByTimeAsync(5000);
  expect(vi.getTimerCount()).toBe(0);
  await runAlarm();
  expect(alarmAt).toBeNull(); // 数がなくなれば、次のアラームは入れない
  expect(await registry.createRoom("s", "again")).toEqual({ ok: true });
  vi.useRealTimers();
});

// このファイルでも console に何も書かない
import { DurableObject } from "cloudflare:workers";
import {
  CREATE_WINDOW_MS, HEARTBEAT_MS, MAX_CONNECTIONS_PER_SOURCE, MAX_CREATES_PER_WINDOW, MAX_ROOMS,
} from "./shared/protocol.ts";
import type { Room } from "./room.ts";

/** 接続元ごとの数に入っている接続1つ分 */
export interface Lease {
  id: string;
  /** 接続元を鍵付きハッシュにしたもの */
  tag: string;
}

export type CreateResult =
  | { ok: true }
  | { ok: false; reason: "rooms" }
  | { ok: false; reason: "rate"; retryAfter: number };

/** 回数がある間、メモリから追い出されないように自分を呼ぶ間隔（追い出しは70秒以上の無通信で起きる） */
const KEEP_ALIVE_MS = 30_000;

interface RegistryEnv {
  HEARTBEAT_MS: string;
  CREATE_WINDOW_MS: string;
}

/**
 * 全体の上限を数える。1つだけ使う。
 *
 * - 部屋の数：部屋の鍵（番号のハッシュ）を保存する。起動し直しても残る
 * - 接続元ごとの数：メモリにだけ持つ。接続元は、メモリにだけある鍵で HMAC にしてから使い、
 *   保存領域には何も書かない。起動し直すと接続はすべて切れるので、数も0から数え直してよい
 * - 接続は期限つきで数え、部屋の見回りが期限を延ばす。閉じる通知なしに消えた接続は期限で外れる
 */
export class Registry extends DurableObject<RegistryEnv> {
  /** 取り出せない鍵。作り直されると、前の tag とは結び付かなくなる */
  private key = crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, ["sign"]) as Promise<CryptoKey>;
  private connections = new Map<string, { tag: string; expires: number }>();
  private creations = new Map<string, number[]>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private recounted = 0;

  private get leaseMs(): number {
    return (Number(this.env.HEARTBEAT_MS) || HEARTBEAT_MS) * 3;
  }

  private get windowMs(): number {
    return Number(this.env.CREATE_WINDOW_MS) || CREATE_WINDOW_MS;
  }

  /** 上限の内なら、部屋を1つ数に入れる */
  async createRoom(source: string, roomKey: string): Promise<CreateResult> {
    const tag = await this.tag(source);
    if (this.roomCount() >= MAX_ROOMS) await this.recount();
    // ここから下は await を挟まない（同時に来ても上限を超えないように）
    const now = Date.now();
    this.purge(now);
    const times = this.creations.get(tag) ?? [];
    if (times.length >= MAX_CREATES_PER_WINDOW) {
      return { ok: false, reason: "rate", retryAfter: Math.max(Math.ceil((times[0]! + this.windowMs - now) / 1000), 1) };
    }
    if (this.roomCount() >= MAX_ROOMS) return { ok: false, reason: "rooms" };
    this.ctx.storage.kv.put(`room:${roomKey}`, now);
    times.push(now);
    this.creations.set(tag, times);
    this.schedule();
    await this.ctx.storage.setAlarm(now + KEEP_ALIVE_MS);
    return { ok: true };
  }

  /**
   * タイマーがあっても、リクエストやイベントがないまま約2分たつとメモリが消え、回数が0に戻る。
   * 回数がある間はアラーム（イベントの1つ）を入れ続ける。保存されるのは次の時刻だけ
   */
  override async alarm(): Promise<void> {
    const now = Date.now();
    this.purge(now);
    if (this.creations.size) await this.ctx.storage.setAlarm(now + KEEP_ALIVE_MS);
  }

  async releaseRoom(roomKey: string): Promise<void> {
    this.ctx.storage.kv.delete(`room:${roomKey}`);
  }

  /** 上限の内なら、接続を1つ数に入れる。超えていれば null */
  async acquire(source: string): Promise<Lease | null> {
    const tag = await this.tag(source);
    const now = Date.now();
    this.purge(now);
    let count = 0;
    for (const connection of this.connections.values()) if (connection.tag === tag) count++;
    if (count >= MAX_CONNECTIONS_PER_SOURCE) return null;
    const id = crypto.randomUUID();
    this.connections.set(id, { tag, expires: now + this.leaseMs });
    this.schedule();
    return { id, tag };
  }

  async renew(leases: Lease[]): Promise<void> {
    const expires = Date.now() + this.leaseMs;
    for (const { id, tag } of leases) this.connections.set(id, { tag, expires });
    this.schedule();
  }

  async release(id: string): Promise<void> {
    this.connections.delete(id);
  }

  private async tag(source: string): Promise<string> {
    const digest = await crypto.subtle.sign("HMAC", await this.key, new TextEncoder().encode(source));
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  }

  private roomCount(): number {
    return [...this.ctx.storage.kv.list({ prefix: "room:" })].length;
  }

  /** 上限に達したときだけ、実際にはもうない部屋を外す（作成や削除の途中でサーバーが落ちた分） */
  private async recount(): Promise<void> {
    const now = Date.now();
    if (now - this.recounted < 10_000) return;
    this.recounted = now;
    const { exports } = this.ctx as unknown as { exports: { Room: DurableObjectNamespace<Room> } };
    // 作成の途中の部屋は外さないように、1分より前に数えたものだけを確かめる
    const old = [...this.ctx.storage.kv.list<number>({ prefix: "room:" })].filter(([, at]) => now - at > 60_000);
    await Promise.all(old.map(async ([name]) => {
      if (!(await exports.Room.getByName(name.slice("room:".length)).exists())) this.ctx.storage.kv.delete(name);
    }));
  }

  /** 要らなくなった分を消す */
  private purge(now: number): void {
    for (const [id, { expires }] of this.connections) if (expires <= now) this.connections.delete(id);
    for (const [tag, times] of this.creations) {
      while (times.length && now - times[0]! >= this.windowMs) times.shift();
      if (!times.length) this.creations.delete(tag);
    }
  }

  /**
   * メモリに数がある間はタイマーを動かす。期限切れを消すためと、
   * 休止（10秒の無通信でメモリが消える）で数が失われないようにするため。
   * 長い無通信での追い出しは、タイマーでは防げないので alarm() で防ぐ
   */
  private schedule(): void {
    if (this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.purge(Date.now());
      if (this.connections.size || this.creations.size) this.schedule();
    }, Math.min(this.leaseMs, this.windowMs, 5000));
  }
}

import { DurableObject } from "cloudflare:workers";
import { normalizeCode, sha256Hex } from "./shared/code.ts";
import { applyMove, newGame, type Game, type Mark } from "./shared/game.ts";
import {
  allowMessage, CLOSE, HEARTBEAT_MS, MAX_MESSAGE_BYTES, parseClientMessage, SILENCE_TIMEOUT_MS, type ServerMessage,
} from "./shared/protocol.ts";
import type { Lease, Registry } from "./registry.ts";
import { sourceOf } from "./source.ts";

interface RoomData {
  /** 番号の SHA-256。番号そのものは保存しない */
  key: string;
  /** 席ごとの合言葉の SHA-256 */
  seats: Partial<Record<Mark, string>>;
  game: Game;
  /** だれかが接続していた最後の時刻 */
  lastSeen: number;
}

/** 接続に付けておく情報。休止（hibernation）しても残る */
interface Attachment {
  seat: Mark | null;
  /** 最後に何かが届いた時刻 */
  heard: number;
  /** 接続元ごとの数に入れた印。接続元そのものは持たない */
  lease: Lease;
  /** 閉じた、または切れたとみなした接続。接続中に数えない */
  dead?: boolean;
}

interface RoomEnv {
  ROOM_IDLE_MS: string;
  HEARTBEAT_MS: string;
  SILENCE_TIMEOUT_MS: string;
}

const positive = (value: string, fallback: number) => {
  const ms = Number(value);
  return Number.isFinite(ms) && ms > 0 ? ms : fallback;
};

export class Room extends DurableObject<RoomEnv> {
  private sent = new WeakMap<WebSocket, number[]>();

  private get idleMs(): number {
    return positive(this.env.ROOM_IDLE_MS, 600_000);
  }

  private get heartbeatMs(): number {
    return positive(this.env.HEARTBEAT_MS, HEARTBEAT_MS);
  }

  private get silenceMs(): number {
    return positive(this.env.SILENCE_TIMEOUT_MS, SILENCE_TIMEOUT_MS);
  }

  private get registry(): DurableObjectStub<Registry> {
    const { exports } = this.ctx as unknown as { exports: { Registry: DurableObjectNamespace<Registry> } };
    return exports.Registry.getByName("all");
  }

  async create(key: string): Promise<void> {
    const now = Date.now();
    this.save({ key, seats: {}, game: newGame(), lastSeen: now });
    await this.ctx.storage.setAlarm(now + this.idleMs);
  }

  /** 部屋の数を数え直すときに使う */
  async exists(): Promise<boolean> {
    return this.load() !== undefined;
  }

  override async fetch(request: Request): Promise<Response> {
    const lease = await this.registry.acquire(sourceOf(request));
    const pair = new WebSocketPair();
    if (!lease) {
      // 画面は接続の失敗の理由を読めないので、いったんつないでから理由の番号で閉じる
      pair[1].accept();
      pair[1].close(CLOSE.tooMany);
    } else {
      this.ctx.acceptWebSocket(pair[1]);
      const now = Date.now();
      pair[1].serializeAttachment({ seat: null, heard: now, lease } satisfies Attachment);
      await this.wake(now + this.heartbeatMs);
    }
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const attachment = ws.deserializeAttachment() as Attachment;
    if (ws.readyState !== WebSocket.OPEN || attachment.dead) return;
    ws.serializeAttachment({ ...attachment, heard: Date.now() } satisfies Attachment);

    let times = this.sent.get(ws);
    if (!times) this.sent.set(ws, (times = []));
    if (!allowMessage(times, Date.now())) return this.drop(ws, CLOSE.rateLimit);

    if (typeof message !== "string") return this.drop(ws, CLOSE.unsupported);
    if (message.length > MAX_MESSAGE_BYTES || new TextEncoder().encode(message).length > MAX_MESSAGE_BYTES) {
      return this.drop(ws, CLOSE.tooBig);
    }
    const msg = parseClientMessage(message);
    if (!msg) return;

    const { seat } = attachment;
    if (msg.type === "pong") return; // サーバーの ping への返事。届いた時刻は上で記録した
    if (msg.type === "ping") return this.send(ws, { type: "pong" });
    if (msg.type === "join") {
      if (!seat) await this.join(ws, msg.code, msg.token);
      return;
    }

    const room = this.load();
    if (!seat || !room) return;
    const ready = Boolean(room.seats.o && room.seats.x);

    if (msg.type === "move") {
      if (!ready) return this.send(ws, { type: "rejected", reason: "waiting" });
      const result = applyMove(room.game, seat, msg.cell);
      if ("error" in result) return this.send(ws, { type: "rejected", reason: result.error });
      this.save({ ...room, game: result.game, lastSeen: Date.now() });
    } else {
      if (!room.game.winner) return; // 対戦中の「もう一度」は無視する
      this.save({ ...room, game: newGame(room.game.round + 1), lastSeen: Date.now() });
    }
    this.broadcast();
  }

  override async webSocketClose(ws: WebSocket): Promise<void> {
    this.detach(ws);
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    this.detach(ws);
  }

  /** 接続がある間は見回り（切れた接続の片付けと ping）、だれもいなければ削除の時刻を待つ */
  override async alarm(): Promise<void> {
    const now = Date.now();
    for (const ws of this.live()) {
      if (now - (ws.deserializeAttachment() as Attachment).heard >= this.silenceMs) this.drop(ws, CLOSE.silent);
    }
    const live = this.live();
    if (live.length) {
      for (const ws of live) this.send(ws, { type: "ping" });
      await this.registry.renew(live.map((ws) => (ws.deserializeAttachment() as Attachment).lease));
    }

    const next: number[] = this.live().map(
      (ws) => Math.min(now + this.heartbeatMs, (ws.deserializeAttachment() as Attachment).heard + this.silenceMs),
    );
    const room = this.load();
    if (room) {
      const seated = this.seated();
      if (seated.length) {
        // サーバーが落ちて切断の通知がなくても、lastSeen が大きくずれないようにときどき保存する
        const heard = Math.max(...seated.map((ws) => (ws.deserializeAttachment() as Attachment).heard));
        if (heard - room.lastSeen >= this.idleMs / 10) this.save({ ...room, lastSeen: heard });
      } else if (now >= room.lastSeen + this.idleMs) {
        return this.remove();
      } else {
        next.push(room.lastSeen + this.idleMs);
      }
    }
    if (next.length) await this.wake(Math.min(...next));
  }

  /** いまの予定より早いときだけ、見回りの予定を入れる */
  private async wake(at: number): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || at < current) await this.ctx.storage.setAlarm(at);
  }

  private async join(ws: WebSocket, rawCode: string, token: string): Promise<void> {
    const code = normalizeCode(rawCode);
    const codeHash = code ? await sha256Hex(code) : "";
    const tokenHash = await sha256Hex(token);

    // ここから保存までは await を挟まない（2人が同時に参加しても席が重ならないように）
    const room = this.load();
    if (!room || room.key !== codeHash) return this.drop(ws, CLOSE.gone);
    const now = Date.now();
    if (!this.seated().length && now >= room.lastSeen + this.idleMs) {
      // アラームより先に接続が来たときも、期限切れの部屋には入れない
      this.drop(ws, CLOSE.gone);
      return this.remove();
    }

    let seat = (["o", "x"] as const).find((m) => room.seats[m] === tokenHash);
    if (seat) {
      // 同じ合言葉の古い接続は閉じて、席を引き継ぐ
      for (const old of this.seated()) {
        if (old !== ws && (old.deserializeAttachment() as Attachment).seat === seat) {
          // 席は引き継ぐので、古い接続の退席は知らせない
          old.serializeAttachment({ ...(old.deserializeAttachment() as Attachment), seat: null } satisfies Attachment);
          this.drop(old, CLOSE.replaced);
        }
      }
    } else {
      seat = (["o", "x"] as const).find((m) => !room.seats[m]);
      if (!seat) return this.drop(ws, CLOSE.full);
      room.seats[seat] = tokenHash;
    }
    ws.serializeAttachment({ ...(ws.deserializeAttachment() as Attachment), seat } satisfies Attachment);
    this.save({ ...room, lastSeen: now });
    await this.wake(now + this.heartbeatMs);
    this.broadcast();
  }

  /** 接続を、接続中の数と席から外す。2回呼んでも1回だけ効く */
  private detach(ws: WebSocket, lastSeen = Date.now()): void {
    const attachment = ws.deserializeAttachment() as Attachment;
    if (attachment.dead) return;
    ws.serializeAttachment({ ...attachment, seat: null, dead: true } satisfies Attachment);
    this.ctx.waitUntil(this.registry.release(attachment.lease.id));
    const room = this.load();
    if (!attachment.seat || !room) return;
    const seen = Math.max(room.lastSeen, lastSeen);
    this.save({ ...room, lastSeen: seen });
    if (!this.live().length) this.ctx.waitUntil(this.ctx.storage.setAlarm(seen + this.idleMs));
    this.broadcast();
  }

  /** 開いていて、切れたとみなしていない接続 */
  private live(): WebSocket[] {
    return this.ctx.getWebSockets().filter(
      (ws) => ws.readyState === WebSocket.OPEN && !(ws.deserializeAttachment() as Attachment).dead,
    );
  }

  /** 席に着いている接続 */
  private seated(): WebSocket[] {
    return this.live().filter((ws) => (ws.deserializeAttachment() as Attachment).seat);
  }

  private broadcast(): void {
    const room = this.load();
    if (!room) return;
    const sockets = this.seated();
    const online = new Set(sockets.map((ws) => (ws.deserializeAttachment() as Attachment).seat));
    for (const ws of sockets) {
      const you = (ws.deserializeAttachment() as Attachment).seat!;
      this.send(ws, {
        type: "state",
        you,
        game: room.game,
        ready: Boolean(room.seats.o && room.seats.x),
        opponentOnline: online.has(you === "o" ? "x" : "o"),
      });
    }
  }

  private send(ws: WebSocket, message: ServerMessage): void {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // 閉じかけの接続。何も記録しない
    }
  }

  private drop(ws: WebSocket, code: number): void {
    const { heard } = ws.deserializeAttachment() as Attachment;
    // 閉じる側がサーバーのときは、ここで退席を反映する。返事がなくて閉じるときは、最後に届いた時刻を残す
    this.detach(ws, code === CLOSE.silent ? heard : Date.now());
    try {
      ws.close(code);
    } catch {
      // すでに閉じている
    }
  }

  private load(): RoomData | undefined {
    return this.ctx.storage.kv.get<RoomData>("room");
  }

  private save(room: RoomData): void {
    this.ctx.storage.kv.put("room", room);
  }

  private async remove(): Promise<void> {
    const key = this.load()?.key;
    for (const ws of this.live()) this.drop(ws, CLOSE.gone);
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    // 保存を消してから数を減らす（失敗しても、上限に達したときの数え直しで外れる）
    if (key) await this.registry.releaseRoom(key);
  }
}

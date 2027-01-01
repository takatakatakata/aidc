import { DurableObject, env, exports } from "cloudflare:workers";
import { type Game, type Mark, newGame, place } from "./game.ts";

const MARKS: Mark[] = ["O", "X"];
/** 画面は、この番号で閉じられたらつなぎ直さない */
const CLOSE_REPLACED = 4001;
const CLOSE_FULL = 4002;
/** 切れた席を、新しい人に渡すまでの時間 */
const GRACE_MS = 30_000;
/** 線が生きているかを見る間隔と、切れたとみなすまでの時間（画面は5秒ごとに ping を送る） */
const CHECK_MS = 10_000;
const SILENT_MS = 15_000;
/** だれもいなくなってから、部屋を消すまでの時間 */
const KEEP_MS = 10 * 60_000;
const MAX_BYTES = 1024;
const MAX_PER_SECOND = 10;
/** 1つの部屋につなげる数（席は2つ。つなぎ直しが重なる分の余裕） */
const MAX_SOCKETS = 6;

interface Seat {
  id: string;
  /** 切れた時刻。つながっていれば 0 */
  lostAt: number;
}
interface State {
  seats: (Seat | null)[];
  game: Game;
}
/** 線に付けておく値。部屋が眠って起きても残る */
interface Tag {
  /** 座っている人の id（まだなら空） */
  id: string;
  at: number;
}

/** 1つの部屋。対戦の進行と、盤面の保存を受け持つ */
export class Room extends DurableObject {
  private state: State = { seats: [null, null], game: newGame() };
  /** 送りすぎを見るための数（眠ると消えてよい） */
  private readonly sent = new WeakMap<WebSocket, { from: number; n: number }>();

  constructor(ctx: DurableObjectState, e: Cloudflare.Env) {
    super(ctx, e);
    // この応答では部屋を起こさない
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    ctx.blockConcurrencyWhile(async () => {
      this.state = (await ctx.storage.get<State>("state")) ?? this.state;
    });
  }

  override async fetch(): Promise<Response> {
    if (this.ctx.getWebSockets().length >= MAX_SOCKETS) return new Response("Too many connections", { status: 429 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ id: "", at: Date.now() } satisfies Tag);
    await this.ctx.storage.setAlarm(Date.now() + CHECK_MS);
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer) {
    if (typeof data !== "string" || data.length > MAX_BYTES) return ws.close(1009, "too large");
    if (this.tooFast(ws)) return ws.close(1008, "too fast");
    let m: { type?: unknown; id?: unknown; index?: unknown } | null;
    try {
      m = JSON.parse(data);
    } catch {
      return this.reject(ws, "bad-message");
    }
    if (m?.type === "join") return this.join(ws, m.id);
    const me = this.seatOf(ws);
    if (me === -1) return this.reject(ws, "not-joined");
    const { game } = this.state;
    if (m?.type === "move") {
      if (!this.state.seats.every((s) => s && this.online(s.id))) return this.reject(ws, "not-ready");
      const why = place(game, MARKS[me], m.index);
      if (why) return this.reject(ws, why);
    } else if (m?.type === "restart") {
      if (!game.result) return this.reject(ws, "not-finished");
      this.state.game = newGame();
    } else return this.reject(ws, "bad-message");
    await this.share();
  }

  override async webSocketClose(ws: WebSocket) {
    ws.close();
    await this.left(ws);
  }

  override async webSocketError(ws: WebSocket) {
    await this.left(ws);
  }

  /** 黙って切れた線を見つける。だれもいなければ、時間がたってから部屋ごと消す */
  override async alarm() {
    const now = Date.now();
    for (const ws of this.ctx.getWebSockets()) {
      const seen = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? this.tag(ws).at;
      if (now - seen < SILENT_MS) continue;
      ws.close(1001, "silent");
      await this.left(ws);
    }
    if (this.live().length) return this.ctx.storage.setAlarm(now + CHECK_MS);
    const last = Math.max(0, ...this.state.seats.map((s) => s?.lostAt ?? 0));
    if (now - last < KEEP_MS) return this.ctx.storage.setAlarm(last + KEEP_MS);
    await this.ctx.storage.deleteAll();
    this.state = { seats: [null, null], game: newGame() };
  }

  private async join(ws: WebSocket, id: unknown) {
    if (typeof id !== "string" || !/^[0-9a-f]{32}$/.test(id)) return this.reject(ws, "bad-id");
    if (this.tag(ws).id) return this.reject(ws, "already-joined");
    const { seats } = this.state;
    let seat = seats.find((s) => s?.id === id);
    if (seat) {
      for (const old of this.live())
        if (this.tag(old).id === id) {
          old.serializeAttachment({ id: "", at: Date.now() } satisfies Tag);
          this.send(old, { type: "replaced" });
          old.close(CLOSE_REPLACED);
        }
    } else {
      // 新しい人が来たときだけ、戻らない席を空ける（来なければ、元の人が戻れる）
      for (const [i, s] of seats.entries())
        if (s?.lostAt && Date.now() - s.lostAt >= GRACE_MS) {
          seats[i] = null;
          this.state.game = newGame();
        }
      const free = seats.indexOf(null);
      if (free === -1) {
        this.send(ws, { type: "full" });
        return ws.close(CLOSE_FULL);
      }
      seat = { id, lostAt: 0 };
      seats[free] = seat;
    }
    seat.lostAt = 0;
    ws.serializeAttachment({ id, at: Date.now() } satisfies Tag);
    await this.share();
  }

  private async left(ws: WebSocket) {
    const { id } = this.tag(ws);
    ws.serializeAttachment({ id: "", at: 0 } satisfies Tag);
    const seat = this.state.seats.find((s) => s?.id === id);
    if (!id || !seat || this.online(id)) return;
    seat.lostAt = Date.now();
    await this.share();
  }

  /** 先に保存してから、全員に送る（送ったあとで消えることがないように） */
  private async share() {
    await this.ctx.storage.put("state", this.state);
    const { seats, game } = this.state;
    for (const ws of this.live()) {
      const me = this.seatOf(ws);
      if (me === -1) continue;
      const other = seats[1 - me];
      this.send(ws, {
        type: "state",
        you: MARKS[me],
        opponent: !other ? "none" : this.online(other.id) ? "online" : "offline",
        ...game,
      });
    }
  }

  private tag = (ws: WebSocket) => (ws.deserializeAttachment() as Tag | null) ?? { id: "", at: 0 };
  private live = () => this.ctx.getWebSockets().filter((w) => w.readyState === WebSocket.OPEN);
  private online = (id: string) => this.live().some((w) => this.tag(w).id === id);
  private seatOf(ws: WebSocket) {
    const { id } = this.tag(ws);
    return id ? this.state.seats.findIndex((s) => s?.id === id) : -1;
  }
  private send(ws: WebSocket, m: object) {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
  }
  private reject = (ws: WebSocket, reason: string) => this.send(ws, { type: "rejected", reason });
  private tooFast(ws: WebSocket) {
    const now = Date.now();
    let c = this.sent.get(ws);
    if (!c || now - c.from >= 1000) {
      c = { from: now, n: 0 };
      this.sent.set(ws, c);
    }
    return ++c.n > MAX_PER_SECOND;
  }
}

export default {
  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/version") return Response.json({ ok: true, version: env.VERSION });
    const room = /^\/ws\/([0-9a-z]{16})$/.exec(url.pathname)?.[1];
    if (!room) return new Response("Not found", { status: 404 });
    if (req.headers.get("upgrade")?.toLowerCase() !== "websocket")
      return new Response("WebSocket が必要です", { status: 426 });
    // ほかのサイトのページからは、つながせない
    const origin = req.headers.get("origin");
    if (!origin || URL.parse(origin)?.host !== url.host) return new Response("Forbidden", { status: 403 });
    return exports.Room.getByName(room).fetch(req);
  },
} satisfies ExportedHandler;

import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { randomBytes } from "node:crypto";
import WebSocket from "ws";
import { sha256Hex } from "../src/shared/code.ts";

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

let sources = 0;
/** 試験用の接続元（公開後は Cloudflare が上書きするので、利用者は指定できない） */
export const newSource = () => `198.51.${Math.floor(++sources / 250)}.${sources % 250}`;

export class DevServer {
  output = "";
  port = 0;
  private child: ChildProcess | null = null;
  constructor(
    private stateDir: string, private idleMs: number, private env: Record<string, string> = {},
  ) {}
  get origin() {
    return `http://127.0.0.1:${this.port}`;
  }
  async start() {
    this.port ||= await freePort();
    this.child = spawn(process.execPath, ["node_modules/vite/bin/vite.js"], {
      env: { ...process.env, NODE_ENV: "development", PORT: String(this.port), STATE_DIR: this.stateDir,
        ROOM_IDLE_MS: String(this.idleMs), ...this.env },
    });
    this.child.stdout!.on("data", (d) => (this.output += d));
    this.child.stderr!.on("data", (d) => (this.output += d));
    for (let i = 0; i < 200; i++) {
      try {
        if ((await fetch(this.origin)).ok) return;
      } catch {
        // まだ起動していない
      }
      await sleep(100);
    }
    throw new Error(`サーバーが起動しませんでした\n${this.output}`);
  }
  async stop() {
    const child = this.child;
    if (!child) return;
    this.child = null;
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGTERM");
    await exited;
  }
  /** POST /api/rooms。接続元を省くと、毎回違う接続元にする（回数の上限にかからないように） */
  postRoom(source = newSource()) {
    return fetch(`${this.origin}/api/rooms`, {
      method: "POST", headers: { Origin: this.origin, "CF-Connecting-IP": source },
    });
  }
  async createRoom(source?: string): Promise<string> {
    const response = await this.postRoom(source);
    return ((await response.json()) as { code: string }).code;
  }
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export const newToken = () => randomBytes(16).toString("hex");

export class Player {
  messages: any[] = [];
  /** true にすると、閉じる通知を送らずに黙る（電波が切れた状態） */
  silent = false;
  pings = 0;
  closed: Promise<number>;
  private constructor(readonly ws: WebSocket) {
    ws.on("message", (data) => {
      const message = JSON.parse(String(data));
      if (message.type !== "ping") return void this.messages.push(message);
      this.pings++;
      if (!this.silent && ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: "pong" }));
    });
    this.closed = new Promise((resolve) => ws.once("close", resolve));
    ws.on("error", () => {});
  }
  static async open(server: DevServer, code: string, origin = server.origin, headers: Record<string, string> = {}) {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws?r=${await sha256Hex(code)}`, { origin, headers });
    const player = new Player(ws);
    await new Promise((resolve, reject) => {
      ws.once("open", resolve);
      ws.once("error", reject);
    });
    return player;
  }
  static async join(server: DevServer, code: string, token = newToken(), headers: Record<string, string> = {}) {
    const player = await Player.open(server, code, server.origin, headers);
    player.send({ type: "join", code, token });
    return player;
  }
  send(message: unknown) {
    this.ws.send(typeof message === "string" || Buffer.isBuffer(message) ? message : JSON.stringify(message));
  }
  /** 条件に合うメッセージが届くまで待つ（届いた順に1回だけ読む） */
  async next(match: (m: any) => boolean = () => true): Promise<any> {
    for (let i = 0; i < 500; i++) {
      const index = this.messages.findIndex(match);
      if (index >= 0) return this.messages.splice(0, index + 1).at(-1);
      await sleep(10);
    }
    throw new Error("返事がありません");
  }
}

import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { AgentConnector } from "@aidc/agent";
import { Engine } from "@aidc/engine";
import type { ServiceConnection } from "@aidc/shared";
import { openStore, type Store } from "@aidc/store";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";

export { type AppDeps, type Client, createApp } from "./app.ts";

export interface StartOptions {
  /** 利用者のデータ領域（SQLite・成果物を置く）。アプリ本体とは分ける */
  dataDir: string;
  agent: AgentConnector;
  appVersion: string;
  /** 0 なら空いている番号を使う */
  port?: number;
  /** 試験用の応答を再生するときの一連の流れの名前 */
  replayScenario?: string;
  /** 実際のAIの出力を記録するフォルダ */
  recordDir?: string;
  /** 初めて起動したときの初期データ（sample は試験・開発用の企画部も作る） */
  seed?: "empty" | "sample";
}

export interface RunningService {
  connection: ServiceConnection;
  store: Store;
  engine: Engine;
  close(): Promise<void>;
}

/** 実行サービスを起動する。自分のPCの中（127.0.0.1）だけで受け付ける */
export async function startService(opts: StartOptions): Promise<RunningService> {
  const store = openStore(join(opts.dataDir, "aidc.sqlite"));
  const token = randomBytes(32).toString("base64url");
  let port = 0;
  const engine = new Engine({
    store,
    agent: opts.agent,
    dataDir: opts.dataDir,
    replayScenario: opts.replayScenario,
    recordDir: opts.recordDir,
    seed: opts.seed,
  });
  const app = createApp({
    store,
    engine,
    agent: opts.agent,
    appVersion: opts.appVersion,
    token,
    allowedHosts: () => [`127.0.0.1:${port}`, `localhost:${port}`],
  });
  const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const s = serve({ fetch: app.fetch, port: opts.port ?? 0, hostname: "127.0.0.1" }, () => resolve(s));
  });
  port = (server.address() as AddressInfo).port;
  engine.setMcpUrl(`http://127.0.0.1:${port}/mcp`);
  return {
    connection: { baseUrl: `http://127.0.0.1:${port}`, token },
    store,
    engine,
    close: async () => {
      await engine.stop();
      await new Promise<void>((resolve) => {
        server.close(() => {
          store.close();
          resolve();
        });
        // 画面への知らせ（SSE）など開いたままの接続も閉じる
        (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
      });
    },
  };
}

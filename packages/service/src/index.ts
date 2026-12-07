import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { AgentConnector } from "@aidc/agent";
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
}

export interface RunningService {
  connection: ServiceConnection;
  store: Store;
  close(): Promise<void>;
}

/** 実行サービスを起動する。自分のPCの中（127.0.0.1）だけで受け付ける */
export async function startService(opts: StartOptions): Promise<RunningService> {
  const store = openStore(join(opts.dataDir, "aidc.sqlite"));
  const token = randomBytes(32).toString("base64url");
  let port = 0;
  const app = createApp({
    store,
    agent: opts.agent,
    appVersion: opts.appVersion,
    token,
    allowedHosts: () => [`127.0.0.1:${port}`, `localhost:${port}`],
  });
  const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const s = serve({ fetch: app.fetch, port: opts.port ?? 0, hostname: "127.0.0.1" }, () => resolve(s));
  });
  port = (server.address() as AddressInfo).port;
  return {
    connection: { baseUrl: `http://127.0.0.1:${port}`, token },
    store,
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          store.close();
          resolve();
        });
      }),
  };
}

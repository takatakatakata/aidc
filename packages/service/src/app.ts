import { timingSafeEqual } from "node:crypto";
import type { AgentConnector } from "@aidc/agent";
import type { HealthResponse } from "@aidc/shared";
import type { Store } from "@aidc/store";
import { Hono } from "hono";

/** 操作元。M3で端末と本人の確認を、M8でスマホの登録済み端末をここにつなぐ（開発計画） */
export interface Client {
  kind: "desktop";
}

export interface AppDeps {
  store: Store;
  agent: AgentConnector;
  appVersion: string;
  token: string;
  /** 受け付ける Host（DNSリバインディング対策）。省略時は確認しない */
  allowedHosts?: () => string[];
  startedAt?: Date;
}

type Env = { Variables: { client: Client } };

const sameSecret = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * 実行サービスのAPI。画面の操作はすべてここを通す（要件定義書 Q096、技術構成）。
 * 入口は1つにし、誰の・どの端末からの操作かをここで確かめる。
 */
export function createApp(deps: AppDeps) {
  const startedAt = (deps.startedAt ?? new Date()).toISOString();
  const app = new Hono<Env>();

  app.onError((err, c) => {
    console.error("[service]", err);
    return c.json({ error: "実行サービスで問題が起きました" }, 500);
  });
  app.notFound((c) => c.json({ error: "見つかりません" }, 404));

  // 操作の入口：Host と合言葉（トークン）を確かめ、操作元を決める
  app.use("/api/*", async (c, next) => {
    const hosts = deps.allowedHosts?.();
    if (hosts && !hosts.includes(c.req.header("host") ?? "")) {
      return c.json({ error: "許可されていない接続先です" }, 403);
    }
    const auth = c.req.header("authorization") ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    if (!token || !sameSecret(token, deps.token)) {
      return c.json({ error: "認証が必要です" }, 401);
    }
    c.set("client", { kind: "desktop" });
    await next();
  });

  app.get("/api/health", async (c) => {
    const body: HealthResponse = {
      ok: true,
      appVersion: deps.appVersion,
      startedAt,
      store: { ok: true, schemaVersion: deps.store.schemaVersion() },
      agent: await deps.agent.status(),
    };
    return c.json(body);
  });

  return app;
}

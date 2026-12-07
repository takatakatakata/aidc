import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AgentConnector } from "@aidc/agent";
import {
  cancelProject,
  createProject,
  decide,
  deleteProject,
  type Engine,
  OperationError,
  pauseProject,
  postCeoMessage,
  queries,
  requestProject,
  resumeProject,
  updateProject,
} from "@aidc/engine";
import type { ChangeEvent, HealthResponse } from "@aidc/shared";
import type { Store } from "@aidc/store";
import { type Context, Hono } from "hono";
import { streamSSE } from "hono/streaming";

/** 操作元。M3で端末と本人の確認を、M8でスマホの登録済み端末をここにつなぐ（開発計画） */
export interface Client {
  kind: "desktop";
}

export interface AppDeps {
  store: Store;
  agent: AgentConnector;
  appVersion: string;
  token: string;
  /** 実行管理。省略すると組織とプロジェクトの API は使えない（状態の確認だけ） */
  engine?: Engine;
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
    if (err instanceof OperationError) {
      return c.json({ error: err.message, ...(err.stale && { stale: true }) }, err.status);
    }
    console.error("[service]", err);
    return c.json({ error: "実行サービスで問題が起きました" }, 500);
  });
  app.notFound((c) => c.json({ error: "見つかりません" }, 404));

  const hostOk = (c: Context) => {
    const hosts = deps.allowedHosts?.();
    return !hosts || hosts.includes(c.req.header("host") ?? "");
  };

  // AIDC の道具（MCP）。Claude Code の実行ごとに発行した合言葉で、誰の実行かを決める
  app.post("/mcp", async (c) => {
    if (!hostOk(c)) return c.json({ error: "許可されていない接続先です" }, 403);
    const auth = c.req.header("authorization") ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    if (!deps.engine || !token) return c.json({ error: "認証が必要です" }, 401);
    const body = await c.req.json().catch(() => undefined);
    const res = deps.engine.handleMcp(token, body);
    if (!res.found) return c.json({ error: "認証が必要です" }, 401);
    if (res.response === undefined) return c.body(null, 202);
    return c.json(res.response);
  });
  app.get("/mcp", (c) => c.body(null, 405));

  // 操作の入口：Host と合言葉（トークン）を確かめ、操作元を決める
  app.use("/api/*", async (c, next) => {
    if (!hostOk(c)) {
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

  const engine = () => {
    if (!deps.engine) throw new OperationError("実行管理が起動していません", 409);
    return deps.engine;
  };
  const db = () => engine().ctx.db;
  const ctx = () => engine().ctx;
  const json = async (c: Context) => (await c.req.json().catch(() => ({}))) as Record<string, unknown>;

  // 組織
  app.get("/api/org", (c) => c.json(queries.org(db())));

  // プロジェクト
  app.get("/api/projects", (c) => c.json(queries.projects(db())));
  app.post("/api/projects", async (c) => {
    const id = createProject(ctx(), (await json(c)) as never);
    return c.json(queries.project(db(), id), 201);
  });
  app.get("/api/projects/:id", (c) => {
    const p = queries.project(db(), c.req.param("id"));
    return p ? c.json(p) : c.json({ error: "プロジェクトが見つかりません" }, 404);
  });
  app.patch("/api/projects/:id", async (c) => {
    updateProject(ctx(), c.req.param("id"), (await json(c)) as never);
    return c.json(queries.project(db(), c.req.param("id")));
  });
  app.delete("/api/projects/:id", async (c) => {
    deleteProject(ctx(), c.req.param("id"), (await json(c)).version);
    return c.json({ ok: true });
  });
  app.post("/api/projects/:id/request", async (c) => {
    const b = await json(c);
    requestProject(ctx(), c.req.param("id"), b.departmentId, b.version);
    return c.json(queries.project(db(), c.req.param("id")));
  });

  // 中断・再開・中止（PCとスマホから同時に操作されうるため、プロジェクトの版を確かめる）
  app.post("/api/projects/:id/pause", async (c) => {
    pauseProject(ctx(), c.req.param("id"), (await json(c)).version);
    return c.json(queries.project(db(), c.req.param("id")));
  });
  app.post("/api/projects/:id/resume", async (c) => {
    resumeProject(ctx(), c.req.param("id"), (await json(c)).version);
    return c.json(queries.project(db(), c.req.param("id")));
  });
  app.post("/api/projects/:id/cancel", async (c) => {
    const b = await json(c);
    cancelProject(ctx(), c.req.param("id"), b.version, b.reason);
    return c.json(queries.project(db(), c.req.param("id")));
  });

  // CEOへの依頼（受信箱）
  app.get("/api/inbox", (c) => c.json(queries.requests(db())));
  app.post("/api/requests/:id/decide", async (c) => {
    decide(ctx(), c.req.param("id"), (await json(c)) as never);
    return c.json(queries.requests(db(), { id: c.req.param("id") })[0]);
  });

  // 部署の部屋
  app.get("/api/rooms/:departmentId/messages", (c) => c.json(queries.messages(db(), c.req.param("departmentId"))));
  app.post("/api/rooms/:departmentId/messages", async (c) => {
    postCeoMessage(ctx(), c.req.param("departmentId"), (await json(c)).body);
    return c.json({ ok: true }, 201);
  });

  // 資料（本文を含む）
  app.get("/api/documents/:id", (c) => {
    const info = queries.documentsOf(db(), { id: c.req.param("id") })[0];
    if (!info) return c.json({ error: "資料が見つかりません" }, 404);
    const v = db()
      .prepare("SELECT path FROM document_versions WHERE document_id = ? AND version = ?")
      .get(info.id, info.version) as { path: string } | undefined;
    return c.json({ ...info, body: v ? readFileSync(v.path, "utf8") : "" });
  });

  // 状態の変化を知らせる（Server-Sent Events）。画面は受け取ったら読み直す
  app.get("/api/events", (c) =>
    streamSSE(c, async (stream) => {
      const queue: ChangeEvent[] = [];
      let wake: (() => void) | undefined;
      const off = engine().bus.subscribe((e) => {
        queue.push(e);
        wake?.();
      });
      stream.onAbort(() => {
        off();
        wake?.();
      });
      await stream.writeSSE({ event: "ready", data: "{}" });
      while (!stream.aborted) {
        if (queue.length === 0) {
          await Promise.race([new Promise<void>((r) => (wake = r)), stream.sleep(25_000)]);
          wake = undefined;
          if (queue.length === 0 && !stream.aborted) await stream.writeSSE({ event: "ping", data: "{}" });
          continue;
        }
        const batch = queue.splice(0);
        await stream.writeSSE({ event: "change", data: JSON.stringify(batch) });
      }
      off();
    }),
  );

  return app;
}

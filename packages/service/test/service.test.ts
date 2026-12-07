import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ReplayConnector } from "@aidc/agent";
import type { HealthResponse } from "@aidc/shared";
import { openStore } from "@aidc/store";
import { afterAll, describe, expect, it } from "vitest";
import { createApp, startService } from "../src/index.ts";

const fixtures = fileURLToPath(new URL("../../agent/fixtures", import.meta.url));
const agent = new ReplayConnector(fixtures);

describe("createApp", () => {
  const app = createApp({ store: openStore(":memory:"), agent, appVersion: "0.0.0-test", token: "secret" });

  it("合言葉がないと受け付けない", async () => {
    expect((await app.request("/api/health")).status).toBe(401);
    expect((await app.request("/api/health", { headers: { authorization: "Bearer wrong" } })).status).toBe(401);
  });

  it("状態を返す", async () => {
    const res = await app.request("/api/health", { headers: { authorization: "Bearer secret" } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as HealthResponse;
    expect(body).toMatchObject({ ok: true, appVersion: "0.0.0-test", store: { ok: true }, agent: { mode: "replay" } });
    expect(body.store.schemaVersion).toBeGreaterThan(0);
  });

  it("許可していない Host を断る", async () => {
    const strict = createApp({
      store: openStore(":memory:"),
      agent,
      appVersion: "x",
      token: "secret",
      allowedHosts: () => ["127.0.0.1:1234"],
    });
    const res = await strict.request("http://evil.example/api/health", {
      headers: { authorization: "Bearer secret", host: "evil.example" },
    });
    expect(res.status).toBe(403);
  });
});

describe("startService", () => {
  const dir = mkdtempSync(join(tmpdir(), "aidc-service-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("127.0.0.1 で起動し、データ領域に SQLite を作る", async () => {
    const svc = await startService({ dataDir: dir, agent, appVersion: "0.0.0-test" });
    try {
      expect(svc.connection.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      const res = await fetch(`${svc.connection.baseUrl}/api/health`, {
        headers: { authorization: `Bearer ${svc.connection.token}` },
      });
      expect(res.status).toBe(200);
      expect(svc.store.path).toBe(join(dir, "aidc.sqlite"));
    } finally {
      await svc.close();
    }
  });
});

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ReplayConnector } from "@aidc/agent";
import { Engine } from "@aidc/engine";
import type { AssetShelf, HealthResponse, Org, ProjectDetail } from "@aidc/shared";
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

describe("組織とプロジェクトのAPI", () => {
  const dir = mkdtempSync(join(tmpdir(), "aidc-api-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const store = openStore(":memory:");
  const engine = new Engine({ seed: "sample", store, agent, dataDir: dir, manual: true });
  const app = createApp({ store, agent, engine, appVersion: "x", token: "secret" });
  const call = (method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { authorization: "Bearer secret", "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  it("初期の組織を返す", async () => {
    const org = (await (await call("GET", "/api/org")).json()) as Org;
    expect(org.company.name).toBe("AIDC");
    expect(org.departments.map((d) => d.name)).toContain("企画部");
  });

  it("オフィスの部屋と席をまとめて保存し、古い版からの保存を断る", async () => {
    const org = (await (await call("GET", "/api/org")).json()) as Org;
    const seated = org.employees.filter((e) => e.seat !== null);
    const body = {
      rooms: org.departments.map((d) => ({ departmentId: d.id, room: 2 })),
      seats: seated.map((e, i) => ({ employeeId: e.id, seat: 8 - i })),
      version: org.officeVersion,
    };
    const res = await call("PUT", "/api/office/layout", body);
    expect(res.status).toBe(200);
    const after = (await res.json()) as Org;
    expect(after.departments[0]?.room).toBe(2);
    expect(after.officeVersion).toBe(org.officeVersion + 1);
    expect(after.employees.filter((e) => e.seat !== null).map((e) => e.seat)).toEqual([8, 7, 6]);
    const stale = await call("PUT", "/api/office/layout", body);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ stale: true });
    expect((await app.request("/api/office/layout", { method: "PUT" })).status).toBe(401);
  });

  it("古い版への操作は「すでに対応済み」で断る", async () => {
    const res = await call("POST", "/api/projects", { title: "試験", body: "内容", goal: "目標" });
    expect(res.status).toBe(201);
    const p = (await res.json()) as ProjectDetail;
    const edited = (await (
      await call("PATCH", `/api/projects/${p.id}`, { ...p, title: "試験2" })
    ).json()) as ProjectDetail;
    expect(edited.version).toBe(p.version + 1);
    const stale = await call("DELETE", `/api/projects/${p.id}`, { version: p.version });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ stale: true });
    expect((await call("DELETE", `/api/projects/${p.id}`, { version: edited.version })).status).toBe(200);
  });

  it("入力が足りないと 400 で理由を返す", async () => {
    const res = await call("POST", "/api/projects", { title: "" });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBeTruthy();
  });

  it("AIDC の道具（MCP）は実行ごとの合言葉がないと受け付けない", async () => {
    const rpc = { jsonrpc: "2.0", id: 1, method: "tools/list" };
    const post = (auth?: string) =>
      app.request("/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", ...(auth && { authorization: auth }) },
        body: JSON.stringify(rpc),
      });
    expect((await post()).status).toBe(401);
    expect((await post("Bearer secret")).status).toBe(401);
    expect((await post("Bearer nope")).status).toBe(401);
    expect((await app.request("/mcp")).status).toBe(405);
  });

  it("素材棚：Unity のダウンロードを出し、棚に入れてプロジェクトで選べる（Q126）", async () => {
    const home = mkdtempSync(join(tmpdir(), "aidc-api-home-"));
    const pkg = join(home, "Library/Unity/Asset Store-5.x/Pub/Cat/Ruins.unitypackage");
    mkdirSync(join(pkg, ".."), { recursive: true });
    writeFileSync(pkg, "p");
    process.env.AIDC_ASSET_HOME = home;
    try {
      const shelf = (await (await call("GET", "/api/assets")).json()) as AssetShelf;
      expect(shelf.downloads.map((d) => d.name)).toEqual(["Ruins"]);
      const res = await call("POST", "/api/assets", { path: pkg, license: "標準の規約" });
      expect(res.status).toBe(201);
      const { id } = (await res.json()) as { id: string };
      const after = (await (await call("GET", "/api/assets")).json()) as AssetShelf;
      expect(after).toMatchObject({
        downloads: [],
        assets: [{ id, name: "Ruins", place: "~/Library/Unity/Asset Store-5.x/Pub/Cat/Ruins.unitypackage" }],
      });
      const p = (await (
        await call("POST", "/api/projects", { title: "遺跡", body: "b", goal: "g", completionApproval: true })
      ).json()) as ProjectDetail;
      const put = await call("PUT", `/api/projects/${p.id}/assets`, { assets: [id], version: p.version });
      expect(((await put.json()) as ProjectDetail).assets.map((a) => a.name)).toEqual(["Ruins"]);
      expect((await call("DELETE", `/api/assets/${id}`, { version: 1 })).status).toBe(409);
      expect((await call("PATCH", `/api/assets/${id}`, { version: 1, memo: "壁" })).status).toBe(200);
    } finally {
      delete process.env.AIDC_ASSET_HOME;
      rmSync(home, { recursive: true, force: true });
    }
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

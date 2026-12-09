import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ReplayConnector } from "@aidc/agent";
import { afterRestore, Engine } from "@aidc/engine";
import type { Device, DevicePairing, MobileStatus, Org, SettingsResponse } from "@aidc/shared";
import { openStore } from "@aidc/store";
import { afterAll, describe, expect, it } from "vitest";
import { createApp, DEVICE_COOKIE, proxyOf } from "../src/index.ts";

// スマホからの操作（M9②）：端末の登録と操作の入口。PCに出したQRコードで申し込み、PCで許可した端末だけが操作できる

const fixtures = fileURLToPath(new URL("../../agent/fixtures", import.meta.url));
const PHONE = "pc.tail1234.ts.net";
const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "aidc-devices-"));
  const store = openStore(":memory:");
  const agent = new ReplayConnector(fixtures);
  const engine = new Engine({ seed: "sample", store, agent, dataDir: dir, manual: true });
  const app = createApp({
    store,
    agent,
    engine,
    appVersion: "x",
    token: "secret",
    allowedHosts: () => ["127.0.0.1:1"],
    phoneHosts: () => [PHONE],
  });
  const send = (method: string, path: string, body: unknown, headers: Record<string, string>, host: string) =>
    app.request(`http://${host}${path}`, {
      method,
      headers: { host, "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  /** PC（Electron のメインが合言葉を付けて中継する） */
  const pc = (method: string, path: string, body?: unknown) =>
    send(method, path, body, { authorization: "Bearer secret" }, "127.0.0.1:1");
  let cookie = "";
  /** スマホ（tailscale serve を通って届く。合言葉はクッキー） */
  const phone = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    send(method, path, body, { "user-agent": IPHONE_UA, ...(cookie && { cookie }), ...headers }, PHONE);
  const pair = async (name?: string) => {
    const p = (await (await pc("POST", "/api/devices/pairings")).json()) as DevicePairing;
    const res = await phone("POST", "/api/pair", { code: p.code, ...(name && { name }) });
    const set = res.headers.get("set-cookie") ?? "";
    cookie = set.split(";")[0] ?? "";
    return { pairing: p, res, set, device: (await res.json()) as Device };
  };
  const approve = async (d: Device) =>
    (await (await pc("POST", `/api/devices/${d.id}/approve`, { version: d.version })).json()) as Device;
  return {
    store,
    engine,
    pc,
    phone,
    pair,
    approve,
    setCookie: (c: string) => (cookie = c),
    done: () => rmSync(dir, { recursive: true, force: true }),
  };
}

describe("端末の登録", () => {
  const t = setup();
  afterAll(() => t.done());

  it("登録していない端末からは操作できない", async () => {
    const res = await t.phone("GET", "/api/org");
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ unpaired: true });
    // PCの合言葉をスマホの Host に付けても受け付けない
    expect((await t.phone("GET", "/api/org", undefined, { authorization: "Bearer secret" })).status).toBe(401);
  });

  it("QRコードで申し込み、PCで許可すると操作できる。QRコードは1回しか使えない", async () => {
    const { pairing, res, set, device } = await t.pair();
    expect(res.status).toBe(201);
    expect(set).toMatch(
      new RegExp(`^${DEVICE_COOKIE}=[^;]+; Path=/; Max-Age=\\d+; HttpOnly; Secure; SameSite=Strict$`),
    );
    expect(device).toMatchObject({ name: "iPhone", status: "pending" });
    // 許可を待つ間は操作できない。状態は確かめられる
    expect((await t.phone("GET", "/api/org")).status).toBe(401);
    expect(await (await t.phone("GET", "/api/pair/status")).json()).toMatchObject({ status: "pending" });
    // 同じQRコードはもう使えない
    expect((await t.phone("POST", "/api/pair", { code: pairing.code })).status).toBe(404);
    // PCの一覧に許可待ちで出て、許可すると登録される
    const list = (await (await t.pc("GET", "/api/devices")).json()) as Device[];
    expect(list.map((d) => [d.name, d.status])).toEqual([["iPhone", "pending"]]);
    expect(await t.approve(device)).toMatchObject({ status: "active" });
    const org = await t.phone("GET", "/api/org");
    expect(org.status).toBe(200);
    expect(((await org.json()) as Org).departments.length).toBeGreaterThan(0);
    expect(await (await t.phone("GET", "/api/devices/me")).json()).toMatchObject({ name: "iPhone", status: "active" });
    expect((await t.phone("GET", "/api/pair/status")).status).toBe(200);
  });

  it("違うQRコード・期限の切れたQRコードでは申し込めない", async () => {
    expect((await t.phone("POST", "/api/pair", { code: "wrong", name: "x" })).status).toBe(404);
    const p = (await (await t.pc("POST", "/api/devices/pairings")).json()) as DevicePairing;
    t.store.db
      .prepare("UPDATE devices SET pair_expires_at = ? WHERE id = ?")
      .run("2000-01-01T00:00:00.000Z", p.device.id);
    expect((await t.phone("POST", "/api/pair", { code: p.code, name: "x" })).status).toBe(404);
  });
});

describe("スマホからの操作の入口", () => {
  const t = setup();
  afterAll(() => t.done());

  it("スマホの操作は端末名とともに業務履歴に残り、PCでだけ行う操作は断る", async () => {
    const { device } = await t.pair("仕事用iPhone");
    await t.approve(device);
    const created = await t.phone("POST", "/api/projects", {
      title: "スマホから",
      body: "書く",
      goal: "1ページ",
      completionApproval: false,
    });
    expect(created.status).toBe(201);
    const h = t.store.db
      .prepare("SELECT device FROM history WHERE kind = 'project_created' ORDER BY id DESC")
      .get() as {
      device: string;
    };
    expect(h.device).toBe("スマホ（仕事用iPhone）");

    const refused = async (method: string, path: string, body?: unknown) => {
      const res = await t.phone(method, path, body);
      expect(res.status, `${method} ${path}`).toBe(403);
      return ((await res.json()) as { error: string }).error;
    };
    expect(await refused("GET", "/api/devices")).toBe("スマホからの操作の設定はPCで行います");
    expect(await refused("POST", "/api/devices/pairings")).toBe("スマホの登録はPCで行います");
    expect(await refused("POST", `/api/devices/${device.id}/revoke`, { version: 2 })).toBe(
      "スマホの登録の解除はPCで行います",
    );
    expect(await refused("POST", "/api/data/backups")).toBe("バックアップはPCで行います");
    expect(await refused("POST", "/api/data/history/delete", { before: "2026-01-01" })).toBe(
      "業務履歴の削除はPCで行います",
    );
    expect(await refused("POST", "/api/data/secrets", { label: "x", value: "y" })).toBe("機密値の登録はPCで行います");
    const org = (await (await t.pc("GET", "/api/org")).json()) as Org;
    const member = org.employees.find((e) => e.position === "member");
    expect(await refused("POST", `/api/employees/${member?.id}/dismiss`, { version: 1 })).toBe(
      "社員の解雇はPCで行います",
    );
    const s = (await (await t.phone("GET", "/api/settings")).json()) as SettingsResponse;
    for (const [key, value, what] of [
      ["access.external", "none", "アクセス権限"],
      ["data.historyDays", "30", "データ管理"],
      ["mobile.enabled", "0", "スマホからの操作"],
    ])
      expect(await refused("POST", "/api/settings", { values: { [key as string]: value }, version: s.version })).toBe(
        `${what}の変更はPCで行います`,
      );
    // 表示の設定はスマホから変えられる
    expect(
      (await t.phone("POST", "/api/settings", { values: { "run.showCost": "0" }, version: s.version })).status,
    ).toBe(200);
  });

  it("別のサイトからの書き込みは断る", async () => {
    const res = await t.phone("POST", "/api/projects", { title: "x" }, { origin: "https://evil.example" });
    expect(res.status).toBe(403);
  });

  it("スマホからの操作を止めると、登録した端末からも操作できない。解除した端末は戻らない", async () => {
    const s = (await (await t.pc("GET", "/api/settings")).json()) as SettingsResponse;
    await t.pc("POST", "/api/settings", { values: { "mobile.enabled": "0" }, version: s.version });
    const off = await t.phone("GET", "/api/org");
    expect(off.status).toBe(403);
    expect(await off.json()).toMatchObject({ mobileOff: true });
    await t.pc("POST", "/api/settings", { values: { "mobile.enabled": "1" }, version: s.version + 1 });
    expect((await t.phone("GET", "/api/org")).status).toBe(200);

    const me = (await (await t.phone("GET", "/api/devices/me")).json()) as Device;
    const revoked = await t.pc("POST", `/api/devices/${me.id}/revoke`, { version: me.version });
    expect(await revoked.json()).toMatchObject({ status: "revoked" });
    expect((await t.phone("GET", "/api/org")).status).toBe(401);
    const h = t.store.db.prepare("SELECT kind FROM history WHERE kind LIKE 'settings_device_%' ORDER BY id").all();
    expect(h.map((r) => (r as { kind: string }).kind)).toEqual(["settings_device_added", "settings_device_revoked"]);
  });
});

describe("復元と端末の登録", () => {
  it("復元の直前の登録を引き継ぐ。分からなければ（ターミナルからの復元）すべて解除する", async () => {
    const t = setup();
    try {
      const { device } = await t.pair();
      await t.approve(device);
      const rows = t.store.db.prepare("SELECT * FROM devices").all() as Record<string, unknown>[];
      const info = (id: string, reason: string) => ({
        id,
        createdAt: new Date().toISOString(),
        reason,
        appVersion: "x",
        schemaVersion: 15,
        claudeCodeVersion: null,
        settingsVersion: 1,
        counts: { projects: 0, documents: 0, files: 0, bytes: 0 },
        folders: [],
      });
      const report = {
        backup: info("b", "manual"),
        before: info("c", "restore"),
        schemaVersion: 15,
        folders: [],
      } as never;
      // バックアップの時点では登録がなかったとしても、直前の登録が残る
      t.store.db.exec("DELETE FROM devices");
      afterRestore(t.engine.ctx, { report, devices: rows });
      expect((await t.phone("GET", "/api/org")).status).toBe(200);
      afterRestore(t.engine.ctx, { report });
      expect((await t.phone("GET", "/api/org")).status).toBe(401);
    } finally {
      t.done();
    }
  });
});

describe("スマホへの画面の配信と接続の準備", () => {
  const web = mkdtempSync(join(tmpdir(), "aidc-web-"));
  afterAll(() => rmSync(web, { recursive: true, force: true }));
  writeFileSync(join(web, "index.html"), "<!doctype html><title>AIDC</title>");
  writeFileSync(join(web, "sw.js"), "self;");
  mkdirSync(join(web, "assets"));
  writeFileSync(join(web, "assets", "a-123.js"), "export {};");
  const store = openStore(":memory:");
  const agent = new ReplayConnector(fixtures);
  const engine = new Engine({ seed: "sample", store, agent, dataDir: web, manual: true });
  let status: MobileStatus = { tailscale: "running", host: PHONE, https: false, served: false, url: null };
  const app = createApp({
    store,
    agent,
    engine,
    appVersion: "x",
    token: "secret",
    allowedHosts: () => ["127.0.0.1:1"],
    phoneHosts: () => [PHONE],
    webDir: web,
    mobile: { status: async () => status, prepare: async () => status },
  });
  const get = (host: string, path: string) => app.request(`http://${host}${path}`, { headers: { host } });

  it("スマホの Host にだけ画面を配る。入口と Service Worker は毎回確かめさせる", async () => {
    const top = await get(PHONE, "/");
    expect(top.status).toBe(200);
    expect(top.headers.get("content-type")).toContain("text/html");
    expect(top.headers.get("cache-control")).toBe("no-cache");
    expect(await (await get(PHONE, "/pair")).text()).toContain("<title>AIDC</title>");
    expect((await get(PHONE, "/sw.js")).headers.get("cache-control")).toBe("no-cache");
    expect((await get(PHONE, "/assets/a-123.js")).headers.get("cache-control")).toContain("immutable");
    expect((await get(PHONE, "/assets/none.js")).status).toBe(404);
    expect((await get(PHONE, "/..%2F..%2Fetc%2Fpasswd")).status).toBe(404);
    expect((await get("127.0.0.1:1", "/")).status).toBe(404);
    // API の道のりは画面を返さない
    expect((await get(PHONE, "/api/unknown")).status).toBe(401);
  });

  it("中継を準備できなければQRコードを出さず、理由を返す。準備できたら URL に使い捨ての値を付ける", async () => {
    const pc = (path: string) =>
      app.request(`http://127.0.0.1:1${path}`, {
        method: "POST",
        headers: { host: "127.0.0.1:1", authorization: "Bearer secret" },
      });
    const ng = await pc("/api/devices/pairings");
    expect(ng.status).toBe(409);
    expect(await ng.json()).toMatchObject({ error: "Tailscale の管理画面で HTTPS 証明書を有効にしてください" });
    status = { ...status, https: true, served: true, url: `https://${PHONE}/` };
    const ok = (await (await pc("/api/devices/pairings")).json()) as DevicePairing;
    expect(ok.url).toBe(`https://${PHONE}/#pair=${ok.code}`);
  });

  it("tailscale serve の設定から中継先を読む", () => {
    const json = {
      TCP: { "443": { HTTPS: true } },
      Web: { [`${PHONE}:443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:5000" } } } },
    };
    expect(proxyOf(json, PHONE)).toBe("http://127.0.0.1:5000");
    expect(proxyOf({}, PHONE)).toBeUndefined();
  });
});

import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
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
    mobile: {
      status: async () => status,
      prepare: async () => status,
      stop: async () => {
        status = { ...status, served: false };
        return status;
      },
    },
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

  it("受け付けをやめると中継を外し、出していたQRコードを取りやめる", async () => {
    const waiting = () =>
      engine.ctx.db.prepare("SELECT count(*) AS n FROM devices WHERE status IN ('waiting', 'pending')").get()?.n;
    const started = await app.request("http://127.0.0.1:1/api/devices/pairings", {
      method: "POST",
      headers: { host: "127.0.0.1:1", authorization: "Bearer secret" },
    });
    expect(started.status).toBe(201);
    expect(waiting()).toBeGreaterThan(0);
    const pc = await app.request("http://127.0.0.1:1/api/mobile/stop", {
      method: "POST",
      headers: { host: "127.0.0.1:1", authorization: "Bearer secret" },
    });
    expect(pc.status).toBe(200);
    expect(await pc.json()).toMatchObject({ served: false });
    expect(waiting()).toBe(0);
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

// ---------- 本人確認（M9⑥）：スマホの WebAuthn を、生成した鍵で同じ形に作って確かめる ----------

/** 試験用の最小限の CBOR の書き出し */
function enc(v: unknown): Buffer {
  const head = (mt: number, n: number) =>
    n < 24
      ? Buffer.from([(mt << 5) | n])
      : n < 256
        ? Buffer.from([(mt << 5) | 24, n])
        : Buffer.from([(mt << 5) | 25, n >> 8, n & 255]);
  if (typeof v === "number") return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (typeof v === "string") return Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)]);
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [enc(k), enc(x)])]);
  throw new Error("扱わない型");
}

function authenticator(rpId: string) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const credId = randomBytes(16);
  const b64u = (b: Buffer) => b.toString("base64url");
  const rpHash = createHash("sha256").update(rpId).digest();
  const data = (type: string, challenge: string, origin = `https://${rpId}`) =>
    Buffer.from(JSON.stringify({ type, challenge, origin }));
  return {
    id: b64u(credId),
    create(challenge: string, { uv = true } = {}) {
      const cose = new Map<number, unknown>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, Buffer.from(jwk.x as string, "base64url")],
        [-3, Buffer.from(jwk.y as string, "base64url")],
      ]);
      const len = Buffer.from([0, credId.length]);
      const ad = Buffer.concat([
        rpHash,
        Buffer.from([uv ? 0x45 : 0x41]),
        Buffer.alloc(4),
        Buffer.alloc(16),
        len,
        credId,
        enc(cose),
      ]);
      const att = enc(
        new Map<string, unknown>([
          ["fmt", "none"],
          ["attStmt", new Map()],
          ["authData", ad],
        ]),
      );
      return { clientDataJSON: b64u(data("webauthn.create", challenge)), attestationObject: b64u(att) };
    },
    get(challenge: string, { uv = true, origin = `https://${rpId}`, key = privateKey } = {}) {
      const cd = data("webauthn.get", challenge, origin);
      const ad = Buffer.concat([rpHash, Buffer.from([uv ? 0x05 : 0x01]), Buffer.alloc(4)]);
      const sig = sign("sha256", Buffer.concat([ad, createHash("sha256").update(cd).digest()]), key);
      const json = { id: b64u(credId), clientDataJSON: b64u(cd), authenticatorData: b64u(ad), signature: b64u(sig) };
      return Buffer.from(JSON.stringify(json)).toString("base64url");
    },
  };
}

describe("スマホの本人確認（Face ID など）", () => {
  const t = setup();
  afterAll(() => t.done());
  const face = authenticator(PHONE);
  const options = async () =>
    (await (await t.phone("GET", "/api/devices/me/passkey/options")).json()) as {
      mode: string;
      challenge: string;
      rpId: string;
      credentialId: string | null;
    };
  const cancel = (verify?: string) =>
    t.phone("POST", "/api/projects/none/cancel", {}, verify ? { "x-aidc-verify": verify } : {});

  it("影響の大きい操作は、鍵がなければ登録を、PCからは求めない", async () => {
    const { device } = await t.pair();
    const d = await t.approve(device);
    expect(d.hasPasskey).toBe(false);
    for (const path of [
      "/api/requests/x/decide",
      "/api/projects/x/approvals",
      "/api/projects/x/cancel",
      "/api/proposals/x/execute",
    ]) {
      const res = await t.phone("POST", path, {});
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ verify: "register" });
    }
    // 本人確認の要らない操作と、PCからの操作はそのまま通る（ここでは対象がないので 404）
    expect((await t.phone("POST", "/api/projects/x/pause", {})).status).not.toBe(401);
    expect((await t.pc("POST", "/api/projects/x/cancel", {})).status).toBe(404);
  });

  it("鍵を登録する。Face ID を通していない鍵、問いの違う鍵、2つめの鍵は受け付けない", async () => {
    let o = await options();
    expect(o).toMatchObject({ mode: "register", rpId: PHONE, credentialId: null });
    expect((await t.phone("POST", "/api/devices/me/passkey", face.create(o.challenge, { uv: false }))).status).toBe(
      400,
    );
    o = await options();
    expect((await t.phone("POST", "/api/devices/me/passkey", face.create("other"))).status).toBe(400);
    o = await options();
    const res = await t.phone("POST", "/api/devices/me/passkey", face.create(o.challenge));
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ hasPasskey: true });
    o = await options();
    expect(o).toMatchObject({ mode: "assert", credentialId: face.id });
    expect((await t.phone("POST", "/api/devices/me/passkey", face.create(o.challenge))).status).toBe(409);
    // PCからは鍵を登録できない
    expect((await t.pc("POST", "/api/devices/me/passkey", {})).status).toBe(403);
    const history = t.engine.ctx.db
      .prepare("SELECT summary, device FROM history WHERE kind = 'settings_device_passkey'")
      .all() as { summary: string; device: string }[];
    expect(history).toEqual([
      { summary: "スマホ「iPhone」で本人確認（Face ID など）の鍵を登録しました", device: "スマホ（iPhone）" },
    ]);
  });

  it("確認できた操作だけを通す。確認の結果は1回しか使えない", async () => {
    expect(await (await cancel()).json()).toMatchObject({ verify: "assert" });
    const ok = face.get((await options()).challenge);
    const res = await cancel(ok);
    expect(res.status).toBe(404); // 本人確認を通り、操作そのものに届いた
    expect((await cancel(ok)).status).toBe(401);
    // Face ID を通していない・ほかの接続元・ほかの鍵の署名は断る
    expect((await cancel(face.get((await options()).challenge, { uv: false }))).status).toBe(401);
    expect((await cancel(face.get((await options()).challenge, { origin: "https://evil.example" }))).status).toBe(401);
    const other = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
    const bad = await cancel(face.get((await options()).challenge, { key: other }));
    expect(bad.status).toBe(401);
    expect(await bad.json()).toMatchObject({ error: "本人確認の署名が正しくありません", verify: "assert" });
    expect((await cancel("not-json")).status).toBe(401);
  });

  it("PCで登録を解除すると鍵も消える", async () => {
    const [d] = (await (await t.pc("GET", "/api/devices")).json()) as Device[];
    await t.pc("POST", `/api/devices/${d?.id}/revoke`, { version: d?.version });
    const row = t.engine.ctx.db.prepare("SELECT credential_id, public_key FROM devices WHERE id = ?").get(d?.id ?? "");
    expect(row).toEqual({ credential_id: null, public_key: null });
  });
});

describe("スマホの通知の受け先", () => {
  const t = setup();
  afterAll(() => t.done());
  const sub = { endpoint: "https://web.push.apple.com/QQ", keys: { p256dh: "BPk", auth: "au" } };

  it("登録した端末だけが、自分の受け先を登録・解除できる。解除すると受け先も消える", async () => {
    const { device } = await t.pair();
    expect((await t.phone("PUT", "/api/devices/me/push", sub)).status).toBe(401);
    await t.approve(device);
    expect((await t.phone("PUT", "/api/devices/me/push", { endpoint: "http://x/", keys: sub.keys })).status).toBe(400);
    expect((await t.phone("PUT", "/api/devices/me/push", { endpoint: sub.endpoint, keys: {} })).status).toBe(400);
    const res = await t.phone("PUT", "/api/devices/me/push", sub);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ hasPush: true });
    expect((await t.pc("PUT", "/api/devices/me/push", sub)).status).toBe(403);
    expect(await (await t.phone("DELETE", "/api/devices/me/push")).json()).toMatchObject({ hasPush: false });
    await t.phone("PUT", "/api/devices/me/push", sub);
    const [d] = (await (await t.pc("GET", "/api/devices")).json()) as Device[];
    expect(d?.hasPush).toBe(true);
    await t.pc("POST", `/api/devices/${d?.id}/revoke`, { version: d?.version });
    const row = t.engine.ctx.db.prepare("SELECT push_endpoint FROM devices WHERE id = ?").get(d?.id ?? "");
    expect(row).toEqual({ push_endpoint: null });
  });
});

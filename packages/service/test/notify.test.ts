import { createDecipheriv, createECDH, createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ReplayConnector } from "@aidc/agent";
import { ChangeBus, Engine, updateSettings } from "@aidc/engine";
import { openStore } from "@aidc/store";
import { afterAll, describe, expect, it } from "vitest";
import { inQuietHours, startNotifier } from "../src/notifier.ts";
import { encryptPush, type PushMessage, sendPush, vapidKeys } from "../src/push.ts";

// スマホへの通知（M9⑦）：CEOへの依頼とメンションを、内容を載せずに登録した端末へ送る

const fixtures = fileURLToPath(new URL("../../agent/fixtures", import.meta.url));

describe("通知を控える時間帯", () => {
  const at = (iso: string) => new Date(iso);
  it("日をまたぐ時間帯と、タイムゾーンで判定する", () => {
    // 2026-12-09T14:30Z は東京で 23:30、ニューヨークで 9:30
    expect(inQuietHours("22:00", "07:00", "Asia/Tokyo", at("2026-12-09T14:30:00Z"))).toBe(true);
    expect(inQuietHours("22:00", "07:00", "America/New_York", at("2026-12-09T14:30:00Z"))).toBe(false);
    expect(inQuietHours("12:00", "13:00", "Asia/Tokyo", at("2026-12-09T03:30:00Z"))).toBe(true);
    expect(inQuietHours("12:00", "13:00", "Asia/Tokyo", at("2026-12-09T04:00:00Z"))).toBe(false);
    expect(inQuietHours("", "07:00", "Asia/Tokyo", at("2026-12-09T14:30:00Z"))).toBe(false);
    expect(inQuietHours("07:00", "07:00", "Asia/Tokyo", at("2026-12-09T14:30:00Z"))).toBe(false);
  });
});

describe("Web Push の暗号化と送り手の証明", () => {
  const dir = mkdtempSync(join(tmpdir(), "aidc-push-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("送り手の鍵はデータ領域に本人だけが読める形で作り、次からは同じ鍵を使う", () => {
    const a = vapidKeys(dir);
    expect(statSync(join(dir, "push-vapid.json")).mode & 0o777).toBe(0o600);
    expect(vapidKeys(dir).publicKey).toBe(a.publicKey);
    expect(Buffer.from(a.publicKey, "base64url")).toHaveLength(65);
  });

  it("受け手の鍵で暗号化した本文は、受け手だけが元に戻せる（RFC 8291）", () => {
    const ua = createECDH("prime256v1");
    const uaPublic = ua.generateKeys();
    const auth = randomBytes(16);
    const body = encryptPush({ p256dh: uaPublic.toString("base64url"), auth: auth.toString("base64url") }, "企画部");
    // 受け手の側の復号
    const salt = body.subarray(0, 16);
    const idLen = body[20] as number;
    const asPublic = body.subarray(21, 21 + idLen);
    const hmac = (k: Buffer, d: Buffer) => createHmac("sha256", k).update(d).digest();
    const ikm = hmac(
      hmac(auth, ua.computeSecret(asPublic)),
      Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic, Buffer.from([1])]),
    );
    const prk = hmac(salt, ikm);
    const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01", "binary")).subarray(0, 16);
    const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01", "binary")).subarray(0, 12);
    const rest = body.subarray(21 + idLen);
    const d = createDecipheriv("aes-128-gcm", cek, nonce);
    d.setAuthTag(rest.subarray(rest.length - 16));
    const plain = Buffer.concat([d.update(rest.subarray(0, rest.length - 16)), d.final()]);
    expect(plain.subarray(0, -1).toString()).toBe("企画部");
    expect(plain.at(-1)).toBe(2);
  });

  it("送り先が 410 を返したら、受け先が無効と分かる", async () => {
    const keys = vapidKeys(dir);
    const ua = createECDH("prime256v1");
    const sub = {
      endpoint: "https://web.push.apple.com/abc",
      p256dh: ua.generateKeys().toString("base64url"),
      auth: randomBytes(16).toString("base64url"),
    };
    const m: PushMessage = { title: "AIDC", body: "企画部・質問", tag: "t", url: "/" };
    let headers: Record<string, string> = {};
    const fake = (status: number) =>
      (async (_u: string, init: RequestInit) => {
        headers = init.headers as Record<string, string>;
        return new Response(null, { status });
      }) as unknown as typeof fetch;
    expect(await sendPush(keys, sub, m, fake(201))).toBe("sent");
    expect(headers.authorization).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/);
    expect(headers["content-encoding"]).toBe("aes128gcm");
    expect(await sendPush(keys, sub, m, fake(410))).toBe("gone");
    expect(await sendPush(keys, sub, m, fake(500))).toBe("failed");
  });
});

describe("CEOへの依頼とメンションを知らせる", () => {
  const dir = mkdtempSync(join(tmpdir(), "aidc-notify-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const store = openStore(":memory:");
  const bus = new ChangeBus();
  const engine = new Engine({
    seed: "sample",
    store,
    agent: new ReplayConnector(fixtures),
    dataDir: dir,
    manual: true,
    bus,
  });
  const db = store.db;
  const dept = db.prepare("SELECT id, name, manager_id FROM departments LIMIT 1").get() as {
    id: string;
    name: string;
    manager_id: string;
  };
  const ceo = (db.prepare("SELECT ceo_id FROM company").get() as { ceo_id: string }).ceo_id;
  let clock = new Date("2026-12-09T03:00:00Z"); // 東京で 12:00
  const sent: { device: string; m: PushMessage }[] = [];
  let gone = false;
  const n = startNotifier({
    db: () => db,
    subscribe: (fn) => bus.subscribe(fn),
    keys: vapidKeys(dir),
    now: () => clock,
    tickMs: 3_600_000,
    send: async (_k, t, m) => {
      sent.push({ device: t.deviceId, m });
      return gone ? "gone" : "sent";
    },
  });
  afterAll(() => n.stop());
  let seq = 0;
  const later = () => {
    clock = new Date(clock.getTime() + 1000);
    return clock.toISOString();
  };
  const request = (kind = "plan_review") =>
    db
      .prepare(
        "INSERT INTO ceo_requests (id, department_id, from_id, kind, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(`req_${++seq}`, dept.id, dept.manager_id, kind, "社外秘の題名", "社外秘の本文", later());
  const mention = (sender: string, body: string) =>
    db
      .prepare(
        "INSERT INTO messages (id, department_id, sender_id, kind, body, mentions, created_at) VALUES (?, ?, ?, 'text', ?, ?, ?)",
      )
      .run(`msg_${++seq}`, dept.id, sender, body, JSON.stringify([ceo]), later());
  const device = (id: string, endpoint: string | null) =>
    db
      .prepare(
        "INSERT INTO devices (id, name, status, push_endpoint, push_p256dh, push_auth) VALUES (?, 'iPhone', 'active', ?, 'k', 'a')",
      )
      .run(id, endpoint);
  const set = (values: Record<string, string>) => {
    const v = (db.prepare("SELECT max(version) AS v FROM settings_history").get() as { v: number | null }).v ?? 0;
    updateSettings(engine.ctx, { values, version: v });
  };

  it("登録した端末に、部署名と依頼の種類だけを送る。題名や本文は載せない", async () => {
    device("dev_a", "https://web.push.apple.com/a");
    device("dev_b", null); // 通知を受け取らない端末
    request();
    mention(dept.manager_id, "確認をお願いします");
    mention(ceo, "CEO自身の発言は知らせない");
    await n.scan();
    expect(sent).toEqual([
      {
        device: "dev_a",
        m: { title: "AIDC", body: `${dept.name}・計画書の確認`, tag: "req_1", url: "/#inbox=req_1" },
      },
      {
        device: "dev_a",
        m: { title: "AIDC", body: `${dept.name}・メンション`, tag: "msg_2", url: `/#room=${dept.id}` },
      },
    ]);
    expect(JSON.stringify(sent)).not.toMatch(/社外秘|確認をお願い/);
    // 同じものは2度送らない
    await n.scan();
    expect(sent).toHaveLength(2);
  });

  it("「アプリ内だけ」なら送らない", async () => {
    sent.length = 0;
    set({ "notify.method": "app" });
    request("question");
    await n.scan();
    expect(sent).toEqual([]);
    set({ "notify.method": "push" });
  });

  it("控える時間帯は送らず、明けたら件数だけを1回知らせる", async () => {
    sent.length = 0;
    set({ "notify.quietStart": "11:00", "notify.quietEnd": "13:00", "notify.timeZone": "Asia/Tokyo" });
    request("decision");
    request("report");
    await n.scan();
    expect(sent).toEqual([]);
    expect(n.held()).toBe(2);
    await n.flush();
    expect(sent).toEqual([]);
    clock = new Date("2026-12-09T04:30:00Z"); // 東京で 13:30
    await n.flush();
    expect(sent.map((s) => s.m.body)).toEqual(["通知を控えていた間に、CEOへの依頼・メンションが2件ありました"]);
    expect(n.held()).toBe(0);
  });

  it("送り先が受け先を無効と返したら、その端末の受け先を外す", async () => {
    sent.length = 0;
    gone = true;
    request("staffing");
    await n.scan();
    expect(sent).toHaveLength(1);
    expect(db.prepare("SELECT push_endpoint FROM devices WHERE id = 'dev_a'").get()).toEqual({ push_endpoint: null });
  });

  it("変化の知らせ（受信箱）で、自分で確かめて送る", async () => {
    gone = false;
    db.prepare("UPDATE devices SET push_endpoint = 'https://web.push.apple.com/a' WHERE id = 'dev_a'").run();
    sent.length = 0;
    request("question");
    bus.emit({ topic: "inbox" });
    await new Promise((r) => setTimeout(r, 400));
    await n.scan();
    expect(sent.map((s) => s.m.body)).toEqual([`${dept.name}・質問`]);
  });
});

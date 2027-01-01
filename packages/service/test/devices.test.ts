import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { get, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ReplayConnector } from "@aidc/agent";
import { afterRestore, createProject, Engine, fakeIos, queries, requestProject, type TryRelay } from "@aidc/engine";
import type {
  CommandUse,
  Device,
  DevicePairing,
  MobileStatus,
  OpConfirm,
  Org,
  PermissionRules,
  ProjectDetail,
  SettingsResponse,
  TryInfo,
} from "@aidc/shared";
import { openStore } from "@aidc/store";
import { afterAll, describe, expect, it } from "vitest";
import { createApp, DEVICE_COOKIE, proxyOf } from "../src/index.ts";

// スマホからの操作（M9②）：端末の登録と操作の入口。PCに出したQRコードで申し込み、PCで許可した端末だけが操作できる

const fixtures = fileURLToPath(new URL("../../agent/fixtures", import.meta.url));
const PHONE = "pc.tail1234.ts.net";
const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)";

const served = async (): Promise<MobileStatus> => ({
  tailscale: "running",
  host: PHONE,
  https: true,
  served: true,
  url: `https://${PHONE}/`,
});

function setup(tryRelay?: TryRelay) {
  const dir = mkdtempSync(join(tmpdir(), "aidc-devices-"));
  const store = openStore(":memory:");
  const agent = new ReplayConnector(fixtures);
  const engine = new Engine({ seed: "sample", store, agent, dataDir: dir, manual: true, ios: fakeIos() });
  const app = createApp({
    store,
    agent,
    engine,
    appVersion: "x",
    token: "secret",
    allowedHosts: () => ["127.0.0.1:1"],
    phoneHosts: () => [PHONE],
    ...(tryRelay && { mobile: { status: served, prepare: served, stop: served, tryRelay } }),
  });
  const root = mkdtempSync(join(tmpdir(), "aidc-devices-game-"));
  /** 依頼したプロジェクトと、その作業場所 */
  const project = (phase = "completed") => {
    const id = createProject(engine.ctx, {
      title: "ゲーム",
      body: "作る",
      goal: "遊べる",
      completionApproval: false,
      folder: root,
    });
    requestProject(engine.ctx, id, queries.org(store.db).departments[0]?.id, 1);
    const run = queries.project(store.db, id)?.run?.id ?? "";
    store.db.prepare("UPDATE project_runs SET phase = ? WHERE id = ?").run(phase, run);
    return { id, root };
  };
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
  const pair = async (name?: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) => {
    const p = (await (await pc("POST", "/api/devices/pairings")).json()) as DevicePairing;
    const res = await phone("POST", "/api/pair", { code: p.code, ...(name && { name }), ...extra }, headers);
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
    project,
    cookie: () => cookie,
    setCookie: (c: string) => (cookie = c),
    done: () => {
      for (const d of [dir, root]) rmSync(d, { recursive: true, force: true });
    },
  };
}

describe("実機での確かめの端末", () => {
  const t = setup();
  afterAll(() => t.done());

  it("実機を使う端末を変えるのはPCだけ（Q128。CEO の決定）", async () => {
    const { device } = await t.pair("実機の試験");
    await t.approve(device);
    const { id } = t.project();
    const key = "0123456789ab";
    const add = await t.phone("PUT", `/api/projects/${id}/devices`, { devices: [key] });
    expect(add.status).toBe(403);
    expect(((await add.json()) as { error: string }).error).toBe("実機を使う端末の変更はPCで行います");
    expect(
      ((await (await t.pc("PUT", `/api/projects/${id}/devices`, { devices: [key] })).json()) as ProjectDetail).devices,
    ).toEqual([key]);
    expect((await t.phone("PUT", `/api/projects/${id}/devices`, { devices: [] })).status).toBe(403);
    const off = await t.pc("PUT", `/api/projects/${id}/devices`, { devices: [] });
    expect(((await off.json()) as ProjectDetail).devices).toEqual([]);
    expect((await t.pc("PUT", `/api/projects/${id}/devices`, { devices: ["UDID-そのもの"] })).status).toBe(400);
  });
});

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

  it("許可ルールは、スマホからは制限を強める変更だけを受け付ける。標準で試す道具は PC で変える（Q135・Q137）", async () => {
    const t = setup();
    await t.approve((await t.pair("許可ルールの試験")).device);
    const { id } = t.project("running");
    const path = `/api/permission-rules/project?id=${id}`;
    const get = async () => (await (await t.pc("GET", path)).json()) as PermissionRules;
    const put = async (who: typeof t.pc, rules: unknown) => who("PUT", path, { rules, version: (await get()).version });
    const push = { pattern: "git push *", action: "ask", outside: true };
    expect((await put(t.phone, [push])).status).toBe(403);
    expect((await put(t.pc, [push])).status).toBe(200);
    expect((await put(t.phone, [{ ...push, action: "allow" }])).status).toBe(403);
    expect((await put(t.phone, [{ ...push, action: "deny", outside: false }])).status).toBe(200);
    expect((await get()).rules).toEqual([{ ...push, action: "deny", outside: false }]);
    // 古い一覧への保存は断る
    expect((await t.pc("PUT", path, { rules: [], version: "old" })).status).toBe(409);
    expect((await t.pc("GET", "/api/permission-rules/department")).status).toBe(404);
    expect((await t.phone("PUT", `/api/projects/${id}/trials`, { trials: ["ios"] })).status).toBe(403);
    const res = await t.pc("PUT", `/api/projects/${id}/trials`, { trials: ["ios"] });
    expect(((await res.json()) as ProjectDetail).standardTrials).toEqual(["ios"]);
    expect(((await (await t.pc("GET", "/api/command-uses")).json()) as CommandUse[])[0]?.commands).toContain(
      "git push *",
    );
  });

  it("確認に答えながら許可ルールに足せるのはPCだけ（Q135 (7)）", async () => {
    const t = setup();
    await t.approve((await t.pair("確認の試験")).device);
    const { id } = t.project("running");
    t.store.db.prepare("UPDATE projects SET fence = 'none' WHERE id = ?").run(id);
    const run = queries.project(t.store.db, id)?.run;
    const who = queries.org(t.store.db).departments[0]?.managerId ?? "";
    t.store.db
      .prepare(
        `INSERT INTO op_confirms (id, run_id, agent_run_id, employee_id, role, tool, op_key, label, detail, status)
         VALUES ('op-1', ?, 'ar-1', ?, 'manager', 'Bash', ?, 'コマンドを実行する', 'npm run build', 'paused')`,
      )
      .run(run?.id ?? "", who, createHash("sha256").update("Bash\0npm run build").digest("hex"));
    const body = {
      version: 1,
      allow: true,
      rule: { kind: "add", to: "employee", rules: [{ command: "npm run build", pattern: "npm run *" }] },
    };
    const path = "/api/op-confirms/op-1/answer";
    const no = await t.phone("POST", path, body);
    expect(no.status).toBe(403);
    expect(((await no.json()) as { error: string }).error).toBe("許可ルールへの追加はPCで行います");
    expect((await t.pc("POST", path, { ...body, rule: { kind: "x" } })).status).toBe(400);
    const ok = (await (await t.pc("POST", path, body)).json()) as OpConfirm;
    expect(ok).toMatchObject({ status: "allowed", ruleText: "npm run * を許可ルールに追加" });
    const rules = (await (await t.pc("GET", `/api/permission-rules/employee?id=${who}`)).json()) as PermissionRules;
    expect(rules.rules).toEqual([{ pattern: "npm run *", action: "allow", outside: false }]);
    t.done();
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

  it("スマホの接続元は https だけを受け付ける（http は試験用の *.localhost だけ）", async () => {
    for (const origin of [`http://${PHONE}`, "https://evil.example"]) {
      const res = await t.phone("POST", "/api/pair", { code: "x" }, { origin });
      expect(res.status).toBe(403);
    }
    expect((await t.phone("POST", "/api/pair", { code: "x" }, { origin: `https://${PHONE}` })).status).toBe(404);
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

describe("タブレットの登録", () => {
  const t = setup();
  afterAll(() => t.done());

  it("画面の短い辺で決めた端末の種類を残し、業務履歴には「タブレット（iPad）」と残す", async () => {
    // iPadOS の Safari は Mac と名乗る。端末名を送らなかったときも、タブレットなら iPad とする
    const MAC_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
    const { device } = await t.pair(undefined, { kind: "tablet" }, { "user-agent": MAC_UA });
    expect(device).toMatchObject({ name: "iPad", kind: "tablet", status: "pending" });
    await t.approve(device);
    expect(await (await t.phone("GET", "/api/devices/me")).json()).toMatchObject({ kind: "tablet" });
    const created = await t.phone("POST", "/api/projects", { title: "iPadから", body: "書く", goal: "1ページ" });
    expect(created.status).toBe(201);
    const rows = t.store.db
      .prepare("SELECT kind, summary, device FROM history WHERE kind IN ('project_created', 'settings_device_added')")
      .all() as { kind: string; summary: string; device: string }[];
    expect(rows.find((r) => r.kind === "settings_device_added")?.summary).toBe("タブレット「iPad」を登録しました");
    expect(rows.find((r) => r.kind === "project_created")?.device).toBe("タブレット（iPad）");
    // PCでだけ行う操作は、タブレットからも断る
    const res = await t.phone("POST", "/api/devices/pairings");
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "端末の登録はPCで行います" });
  });

  it("種類を送らない端末と、知らない種類はスマホとして登録する", async () => {
    const { device } = await t.pair("古い画面");
    expect(device.kind).toBe("phone");
    const { device: other } = await t.pair("x", { kind: "desktop" });
    expect(other.kind).toBe("phone");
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
    expect(await refused("GET", "/api/devices")).toBe("スマホ・タブレットからの操作の設定はPCで行います");
    expect(await refused("POST", "/api/devices/pairings")).toBe("端末の登録はPCで行います");
    expect(await refused("POST", `/api/devices/${device.id}/revoke`, { version: 2 })).toBe(
      "端末の登録の解除はPCで行います",
    );
    expect(await refused("POST", "/api/data/backups")).toBe("バックアップはPCで行います");
    expect(await refused("POST", "/api/data/history/delete", { before: "2026-01-01" })).toBe(
      "業務履歴の削除はPCで行います",
    );
    expect(await refused("POST", "/api/data/secrets", { label: "x", value: "y" })).toBe("機密値の登録はPCで行います");
    // Expo Go を取るのは PC だけ（Q119）。状態は見られる
    expect(await refused("POST", "/api/ios/expo-go")).toBe("Expo Go の取り込みはPCで行います");
    expect(await (await t.phone("GET", "/api/ios")).json()).toMatchObject({ sdk: 58, expoGo: { ok: false } });
    expect(await (await t.pc("POST", "/api/ios/expo-go")).json()).toMatchObject({ expoGo: { ok: true } });
    expect(t.store.db.prepare("SELECT summary FROM history WHERE kind LIKE '%ios_expo_go'").all()).toHaveLength(1);
    expect(await refused("GET", "/api/setup")).toBe("初回の案内はPCで行います");
    expect(await refused("POST", "/api/setup/done")).toBe("初回の案内はPCで行います");
    expect(await refused("GET", "/api/update/status")).toBe("アップデートはPCで行います");
    for (const path of ["check", "download", "install", "result/dismiss"])
      expect(await refused("POST", `/api/update/${path}`)).toBe("アップデートはPCで行います");
    const org = (await (await t.pc("GET", "/api/org")).json()) as Org;
    const member = org.employees.find((e) => e.position === "member");
    expect(await refused("POST", `/api/employees/${member?.id}/dismiss`, { version: 1 })).toBe(
      "社員の解雇はPCで行います",
    );
    const s = (await (await t.phone("GET", "/api/settings")).json()) as SettingsResponse;
    for (const [key, value, what] of [
      ["access.capabilities", "web", "社員に許可するツール"],
      ["data.historyDays", "30", "業務履歴の保存期間"],
      ["mobile.enabled", "0", "スマホ・タブレットからの操作"],
    ])
      expect(await refused("POST", "/api/settings", { values: { [key as string]: value }, version: s.version })).toBe(
        `「${what}」の変更はPCで行います`,
      );
    // 外部への送信を止めるのはスマホからもできる（Q114）
    expect(
      (await t.phone("POST", "/api/settings", { values: { "access.external": "none" }, version: s.version })).status,
    ).toBe(200);
    // 表示の設定はスマホから変えられる
    expect(
      (await t.phone("POST", "/api/settings", { values: { "run.showCost": "0" }, version: s.version + 1 })).status,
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

describe("動かしてみるをスマホから開く（Q122）", () => {
  const html = `<!DOCTYPE html><html><head><link rel="preconnect" href="https://x.example"><title>くらげ</title></head><body>本文</body></html>`;
  /** アプリの口への求め（Tailscale の中継を通って届いたように見せる） */
  const ask = (url: string, path: string, headers: Record<string, string> = {}) => {
    const u = new URL(url);
    return new Promise<{ status: number; headers: IncomingHttpHeaders; text: string }>((ok, ng) =>
      get({ host: "127.0.0.1", port: u.port, path, headers: { host: u.host, ...headers } }, (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (d) => (text += d));
        res.on("end", () => ok({ status: res.statusCode ?? 0, headers: res.headers, text }));
      }).on("error", ng),
    );
  };

  it("登録した端末にだけ、守りを付けて配る。登録を解くと返さず、終えると口も中継も残さない", async () => {
    let open = 0;
    let lost = () => {};
    const t = setup({
      open: async (port) => {
        open++;
        return {
          url: `http://phone.test:${port}/`,
          addresses: (ip) => (ip === "100.1.1.1" ? ["100.1.1.1", "fd7a::1"] : []),
          onClose: (fn) => (lost = fn),
          close: async () => void open--,
        };
      },
    });
    try {
      const { device } = await t.pair();
      const cookie = t.cookie();
      await t.approve(device);
      const { id, root } = t.project();
      mkdirSync(join(root, "js"));
      writeFileSync(join(root, "index.html"), html);
      writeFileSync(join(root, "js", "a.js"), "1");
      writeFileSync(join(root, "a.svg"), "<svg xmlns='http://www.w3.org/2000/svg'><script>1</script></svg>");
      const path = `/api/projects/${id}/try`;
      expect((await t.phone("POST", `${path}/open`)).status).toBe(409);
      expect((await t.phone("POST", path, { index: 0 })).status).toBe(201);
      for (let i = 0; i < 100; i++) {
        const r = (await (await t.phone("GET", path)).json()) as TryInfo;
        if (r.session?.state === "ready") break;
        await new Promise((ok) => setTimeout(ok, 50));
      }
      expect((await t.pc("POST", `${path}/open`)).status).toBe(404);
      const at = async () => ((await (await t.phone("POST", `${path}/open`)).json()) as { url: string }).url;
      const url = await at();
      expect(await at()).toBe(url);
      expect(open).toBe(1);

      const from = { "x-forwarded-for": "100.1.1.1" };
      const inPage = { ...from, referer: url };
      // 合言葉のない端末、枠の外で開くもの、ほかの名前で来たものには返さない
      expect((await ask(url, "/", inPage)).status).toBe(403);
      expect((await ask(url, "/", { cookie: `${DEVICE_COOKIE}=x`, ...from })).status).toBe(403);
      expect((await ask(url, "/", { cookie, ...from, "sec-fetch-dest": "document" })).status).toBe(403);
      expect((await ask(url, "/", { cookie, ...from, host: "example.com" })).status).toBe(403);

      const page = await ask(url, "/", { cookie, ...from, "sec-fetch-dest": "iframe" });
      expect(page.status).toBe(200);
      const csp = String(page.headers["content-security-policy"]);
      expect(csp).toContain("sandbox allow-scripts allow-forms;");
      expect(csp).not.toContain("allow-same-origin");
      // この形では 'self' が同じ名前の別のポート（AIDC の口）にも当たる
      expect(csp).not.toContain("'self'");
      expect(csp).toContain(`default-src ${new URL(url).origin} `);
      expect(page.text.startsWith("<!doctype html><script>")).toBe(true);
      expect(page.text).toContain("本文");
      expect(page.text).not.toContain("x.example");

      // 以後の部品は、合言葉が付かなくても、同じ端末（IPv6 でも）のこのアプリのページからなら返す
      expect((await ask(url, "/js/a.js", inPage)).text).toBe("1");
      expect((await ask(url, "/js/a.js", { ...inPage, "x-forwarded-for": "fd7a::1" })).status).toBe(200);
      expect((await ask(url, "/js/a.js", { ...inPage, "x-forwarded-for": "100.1.1.2" })).status).toBe(403);
      // 端末が付けた偽の番地は、Tailscale が後ろに足した番地に勝てない
      expect((await ask(url, "/js/a.js", { ...inPage, "x-forwarded-for": "100.1.1.1, 100.1.1.2" })).status).toBe(403);
      expect((await ask(url, "/js/a.js", { ...from, origin: "null" })).status).toBe(200);
      expect((await ask(url, "/js/a.js", { ...from, origin: "https://evil.example" })).status).toBe(403);
      expect((await ask(url, "/js/a.js", { ...from, referer: "https://evil.example/" })).status).toBe(403);
      // それだけで開いた SVG のスクリプトは動かさない
      expect((await ask(url, "/a.svg", inPage)).headers["content-security-policy"]).toMatch(
        /^sandbox; default-src 'none'/,
      );

      // 中継が切れたら、次に開くときに作り直す
      lost();
      const again = await at();
      expect(again).not.toBe(url);
      const mine = { cookie, ...from };
      expect((await ask(again, "/", mine)).status).toBe(200);

      const me = (await (await t.phone("GET", "/api/devices/me")).json()) as Device;
      await t.pc("POST", `/api/devices/${me.id}/revoke`, { version: me.version });
      expect((await ask(again, "/", mine)).status).toBe(403);
      expect((await ask(again, "/js/a.js", { ...from, referer: again })).status).toBe(403);

      open = 1;
      await t.pc("DELETE", path);
      expect(open).toBe(0);
      await expect(ask(again, "/")).rejects.toThrow();
    } finally {
      await t.engine.stop();
      t.done();
    }
  });

  it("差し戻して送るときだけ、スマホでは本人確認を求める", async () => {
    const t = setup();
    try {
      const { device } = await t.pair();
      await t.approve(device);
      const { id } = t.project("running");
      const path = `/api/projects/${id}/try`;
      expect((await t.phone("POST", `${path}/note`, { text: "題を大きく" })).status).toBe(201);
      const back = await t.phone("POST", `${path}/return`, { text: "x", approval: { id: "r", version: 1 } });
      expect(back.status).toBe(401);
      expect(await back.json()).toMatchObject({ verify: "register" });
      expect((await t.pc("POST", `${path}/return`, { text: "x" })).status).toBe(400);
    } finally {
      t.done();
    }
  });
});

describe("Expo Go に届ける（Q122 (8)）", () => {
  it("スマホから公開するときは本人確認を求める。公開をやめるのと、Expo の接続の設定は、それぞれ求めない・PCでだけ", async () => {
    const t = setup();
    try {
      const { device } = await t.pair();
      await t.approve(device);
      const { id } = t.project("running");
      const pub = await t.phone("POST", `/api/projects/${id}/expo/publish`, { preview: "x" });
      expect(pub.status).toBe(401);
      expect(await pub.json()).toMatchObject({ verify: "register" });
      // 公開をやめる（減らす操作）は本人確認なしで届く（ここでは届けていないので 409）
      expect((await t.phone("DELETE", `/api/projects/${id}/expo`)).status).toBe(409);
      const reg = await t.phone("POST", "/api/connections/expo", { token: "expo_0123456789abcdefghij", version: 0 });
      expect(reg.status).toBe(403);
      expect((await t.phone("GET", "/api/connections/expo")).status).toBe(200);
    } finally {
      t.done();
    }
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
  writeFileSync(
    join(web, "index.html"),
    `<!doctype html><meta content="default-src &#39;self&#39;; frame-src &#39;none&#39;"><title>AIDC</title>`,
  );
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
      tryOrigins: (host) => [`https://${host}:8443`],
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
    // 動かしてみるの枠が、ほかの住所へ移らないようにする
    expect(await top.clone().text()).toContain(`default-src &#39;self&#39;; frame-src https://${PHONE}:8443"`);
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
      { summary: "スマホ「iPhone」でパスキー（本人確認の鍵）を登録しました", device: "スマホ（iPhone）" },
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

describe("PCとスマホからの同時の操作", () => {
  const t = setup();
  afterAll(() => t.done());
  const face = authenticator(PHONE);
  let ready = false;
  /** スマホを登録し、Face ID の鍵も登録しておく */
  const phoneReady = async () => {
    if (ready) return;
    const { device } = await t.pair();
    await t.approve(device);
    const o = (await (await t.phone("GET", "/api/devices/me/passkey/options")).json()) as { challenge: string };
    expect((await t.phone("POST", "/api/devices/me/passkey", face.create(o.challenge))).status).toBe(201);
    ready = true;
  };
  const verified = async () => {
    const o = (await (await t.phone("GET", "/api/devices/me/passkey/options")).json()) as { challenge: string };
    return { "x-aidc-verify": face.get(o.challenge) };
  };
  /** 部署に依頼したプロジェクトの、CEOへの報告（確認するだけの依頼） */
  let runOf: { run: string; dept: string; manager: string } | undefined;
  const openRequest = async (id: string) => {
    if (!runOf) {
      const org = (await (await t.pc("GET", "/api/org")).json()) as Org;
      const dept = org.departments.find((d) => d.managerId);
      const p = (await (await t.pc("POST", "/api/projects", { title: "報告", body: "内容", goal: "目標" })).json()) as {
        id: string;
        version: number;
      };
      const res = await t.pc("POST", `/api/projects/${p.id}/request`, { departmentId: dept?.id, version: p.version });
      expect(res.status).toBe(200);
      const run = t.engine.ctx.db.prepare("SELECT id FROM project_runs WHERE project_id = ?").get(p.id) as {
        id: string;
      };
      runOf = { run: run.id, dept: dept?.id ?? "", manager: dept?.managerId ?? "" };
    }
    t.engine.ctx.db
      .prepare(
        "INSERT INTO ceo_requests (id, run_id, department_id, from_id, kind, title, body, created_at) VALUES (?, ?, ?, ?, 'report', '報告', '本文', ?)",
      )
      .run(id, runOf.run, runOf.dept, runOf.manager, new Date().toISOString());
    return id;
  };

  it("同じ依頼をPCとスマホで同時に確認すると、先に届いた方だけを反映し、後の方に対応した端末を示す", async () => {
    await phoneReady();
    const id = await openRequest("req_both");
    const headers = await verified();
    const [pc, phone] = await Promise.all([
      t.pc("POST", `/api/requests/${id}/decide`, { decision: "acknowledge", version: 1 }),
      t.phone("POST", `/api/requests/${id}/decide`, { decision: "acknowledge", version: 1 }, headers),
    ]);
    const statuses = [pc.status, phone.status].sort();
    expect(statuses).toEqual([200, 409]);
    const row = t.engine.ctx.db
      .prepare("SELECT status, decided_device, version FROM ceo_requests WHERE id = ?")
      .get(id) as { status: string; decided_device: string; version: number };
    expect(row).toMatchObject({ status: "acknowledged", version: 2 });
    const later = pc.status === 409 ? pc : phone;
    const body = (await later.json()) as { error: string; stale: boolean };
    expect(body).toMatchObject({ stale: true, error: `すでに対応済みです（${row.decided_device}で確認済み）` });
  });

  it("権限を広げる相談役の案は、本人確認を済ませたスマホからでも実行できず、キャンセルはできる（M28）", async () => {
    await phoneReady();
    const db = t.engine.ctx.db;
    const read = async <T>(res: Response | Promise<Response>) => (await (await res).json()) as T;
    type Rules = { rules: unknown[]; version: string };
    const pid = (
      await read<{ id: string }>(t.pc("POST", "/api/projects", { title: "権限", body: "内容", goal: "目標" }))
    ).id;
    const path = `/api/permission-rules/project?id=${pid}`;
    const { version } = await read<Rules>(t.pc("GET", path));
    const op = {
      kind: "edit_rules",
      scope: "project",
      id: pid,
      name: "権限",
      version,
      changes: [],
      keeps: [],
      patch: { rules: [{ pattern: "git push *", action: "allow", outside: true }], mcp: [] },
      widens: true,
    };
    const add = db.prepare("INSERT INTO proposals (id, title, ops, created_at) VALUES (?, '案', ?, '2027-01-01')");
    for (const id of ["prop_a", "prop_b"]) add.run(id, JSON.stringify([op]));
    const res = await t.phone("POST", "/api/proposals/prop_a/execute", { version: 1 }, await verified());
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "権限を広げる案の実行はPCで行います" });
    expect((await t.phone("POST", "/api/proposals/prop_b/withdraw", { version: 1 })).status).toBe(200);
    expect((await read<Rules>(t.pc("GET", path))).rules).toEqual([]);
    expect((await t.pc("POST", "/api/proposals/prop_a/execute", { version: 1 })).status).toBe(200);
    expect((await read<Rules>(t.pc("GET", path))).rules).toHaveLength(1);
  });

  it("PCで先に承認した依頼を、スマホで後から操作すると「PCで確認済み」と示す", async () => {
    await phoneReady();
    const id = await openRequest("req_later");
    expect((await t.pc("POST", `/api/requests/${id}/decide`, { decision: "acknowledge", version: 1 })).status).toBe(
      200,
    );
    const res = await t.phone(
      "POST",
      `/api/requests/${id}/decide`,
      { decision: "acknowledge", version: 1 },
      await verified(),
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "すでに対応済みです（PCで確認済み）" });
    // 受信箱にも、対応した端末が載る
    const inbox = (await (await t.phone("GET", "/api/inbox")).json()) as { id: string; decidedDevice: string | null }[];
    expect(inbox.find((r) => r.id === id)?.decidedDevice).toBe("PC");
  });

  it("作成の下書きをPCとスマホで同時に保存すると、古い版からの保存は断り、内容は戻らない（M8から持ち越し）", async () => {
    await phoneReady();
    const created = await t.pc("POST", "/api/form-drafts", { kind: "project", title: "早見表", data: { body: "PC" } });
    expect(created.status).toBe(201);
    const d = (await created.json()) as { id: string; version: number };
    // スマホからも同じ下書きが見える
    const seen = (await (await t.phone("GET", "/api/form-drafts?kind=project")).json()) as { id: string }[];
    expect(seen.map((x) => x.id)).toContain(d.id);
    const [a, b] = await Promise.all([
      t.pc("PUT", `/api/form-drafts/${d.id}`, {
        kind: "project",
        title: "早見表",
        data: { body: "PCの続き" },
        version: 1,
      }),
      t.phone("PUT", `/api/form-drafts/${d.id}`, {
        kind: "project",
        title: "早見表",
        data: { body: "スマホの続き" },
        version: 1,
      }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const won = a.status === 200 ? "PCの続き" : "スマホの続き";
    const lost = a.status === 409 ? a : b;
    expect(((await lost.json()) as { error: string }).error).toMatch(/ほかの端末/);
    const now = (await (await t.phone("GET", "/api/form-drafts?kind=project")).json()) as {
      id: string;
      version: number;
      data: { body: string };
    }[];
    expect(now.find((x) => x.id === d.id)).toMatchObject({ version: 2, data: { body: won } });
    // 古い版での削除も断る。新しい版なら、スマホからも削除できる
    expect((await t.phone("DELETE", `/api/form-drafts/${d.id}`, { version: 1 })).status).toBe(409);
    expect((await t.phone("DELETE", `/api/form-drafts/${d.id}`, { version: 2 })).status).toBe(200);
  });
});

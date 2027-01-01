import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { migrations, openStore } from "@aidc/store";
import { describe, expect, it, vi } from "vitest";
import {
  type BrowserCheckResult,
  BrowserInputError,
  checkInBrowser,
  chromePath,
  guardProxy,
  hostAllowed,
  keyInfo,
  movePath,
  normalizeInput,
  requestAllowed,
  resultText,
  serveFolder,
} from "../src/browser.ts";
import { createProject, Engine, queries, requestProject } from "../src/index.ts";
import { handleRpc } from "../src/mcp.ts";
import { workspaceDir } from "../src/ops.ts";
import { toolsFor } from "../src/permissions.ts";
import { ownTmpDir } from "../src/temp.ts";
import { type Caller, callTool, callToolAsync } from "../src/tools.ts";
import { TurnConnector } from "./turns.ts";

// ブラウザでの確認（要件 Q109）：作業フォルダの HTML を AIDC が sandbox の外の Chrome で開いて確かめる

async function listen(server: Server) {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  return { server, port: (server.address() as { port: number }).port };
}

/** WebSocket の握手だけに答えるサーバー（届いた住所を hits に残す） */
function acceptWebSockets(server: Server, hits: string[]) {
  server.on("upgrade", (req, sock) => {
    hits.push(req.url ?? "");
    const accept = createHash("sha1")
      .update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    sock.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
  });
  return server;
}

/** 届いた文字を、つながっている全員に配るサーバー（短い文字だけ。2人での確認の相手） */
function chatServer(page: string) {
  const all = new Set<Duplex>();
  const cookies: (string | undefined)[] = [];
  const server = createServer((q, res) => {
    if (q.url === "/") cookies.push(q.headers.cookie);
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(page);
  });
  acceptWebSockets(server, []);
  server.on("upgrade", (_q, sock) => {
    all.add(sock);
    sock.on("close", () => all.delete(sock));
    sock.on("error", () => all.delete(sock));
    sock.on("data", (d: Buffer) => {
      if (((d[0] ?? 0) & 15) !== 1) return;
      const n = (d[1] ?? 0) & 127;
      const mask = d.subarray(2, 6);
      const text = Buffer.from(d.subarray(6, 6 + n).map((b, i) => b ^ (mask[i % 4] ?? 0)));
      for (const s of all) s.write(Buffer.concat([Buffer.from([0x81, n]), text]));
    });
  });
  return { server, cookies, end: () => [...all].forEach((s) => void s.destroy()) };
}

function workspace() {
  const root = mkdtempSync(join(tmpdir(), "aidc-browser-"));
  mkdirSync(join(root, "game"));
  writeFileSync(join(root, "game", "index.html"), "<!doctype html><p id=out>0</p>");
  writeFileSync(join(root, "note.md"), "# メモ");
  return root;
}

describe("ブラウザでの確認：入力", () => {
  it("作業フォルダの中の HTML だけを開け、手順の誤りは直し方を返す", () => {
    const root = workspace();
    const ok = normalizeInput(root, {
      file: "game/index.html",
      suffix: "#debug",
      width: 99999,
      steps: [{ wait: 999 }, { key: "ArrowUp", action: "down" }, { screenshot: "a/../b.png" }, { reload: true }],
    });
    expect(ok).toMatchObject({ file: "game/index.html", suffix: "#debug", width: 2000, height: 800 });
    expect(ok.steps).toEqual([
      { wait: 60 },
      { key: "ArrowUp", action: "down", modifiers: [] },
      { screenshot: "b.png" },
      { reload: true },
    ]);
    const bad = (v: Record<string, unknown>) => () => normalizeInput(root, v);
    expect(bad({})).toThrow(BrowserInputError);
    expect(bad({ file: "../x.html" })).toThrow(/ありません|外/);
    expect(bad({ file: "note.md" })).toThrow(/HTML/);
    expect(bad({ file: "game/index.html", suffix: "debug" })).toThrow(/\? か #/);
    expect(bad({ file: "game/index.html", steps: [{ key: "F13" }] })).toThrow(/1 番目：使えないキー/);
    expect(bad({ file: "game/index.html", steps: [{ screenshot: "a.jpg" }] })).toThrow(/\.png/);
    expect(bad({ file: "game/index.html", steps: [{ jump: 1 }] })).toThrow(/どれか/);
  });

  it("2人分の画面では、待つ手順のほかは、どちらの画面かを必ず書かせる。1人のときの形は変えない", () => {
    const root = workspace();
    const go = (v: Record<string, unknown>) => normalizeInput(root, { file: "game/index.html", ...v });
    const two = go({ people: 2, steps: [{ who: "A", text: "#out" }, { wait: 1 }, { who: "B", reload: true }] });
    expect(two.people).toBe(2);
    expect(two.steps).toEqual([{ text: "#out", who: "A" }, { wait: 1 }, { reload: true, who: "B" }]);
    expect(go({ people: 1, steps: [{ reload: true }] })).toEqual(go({ steps: [{ reload: true }] }));
    expect(go({})).not.toHaveProperty("people");
    expect(() => go({ people: 3 })).toThrow(/people は 1 か 2/);
    expect(() => go({ people: 2, steps: [{ wait: 1 }, { text: "#out" }] })).toThrow(/2 番目：.*who/);
    expect(() => go({ people: 2, steps: [{ who: "C", text: "#out" }] })).toThrow(/"A" か "B"/);
    expect(() => go({ steps: [{ who: "A", text: "#out" }] })).toThrow(/people を 2/);
  });

  it("ドラッグは2点以上、タッチは1点以上で、かける時間は既定500ミリ秒（1点のタッチは0）・上限10秒", () => {
    const root = workspace();
    const steps = (s: unknown[]) => normalizeInput(root, { file: "game/index.html", steps: s }).steps;
    expect(
      steps([
        {
          drag: [
            [10, 20],
            [30, 40],
          ],
        },
        { touch: [[5, 6]] },
        {
          touch: [
            [1, 1],
            [9, 9],
            [9, 9],
          ],
          ms: 99_999,
        },
        {
          drag: [
            [0, 0],
            [1, 1],
          ],
          ms: 120.4,
        },
      ]),
    ).toEqual([
      {
        drag: [
          [10, 20],
          [30, 40],
        ],
        ms: 500,
      },
      { touch: [[5, 6]], ms: 0 },
      {
        touch: [
          [1, 1],
          [9, 9],
          [9, 9],
        ],
        ms: 10_000,
      },
      {
        drag: [
          [0, 0],
          [1, 1],
        ],
        ms: 120,
      },
    ]);
    const bad = (s: unknown) => () => steps([s]);
    expect(bad({ drag: [[1, 2]] })).toThrow(/1 番目：drag は \[\[x, y\]/);
    expect(bad({ touch: [] })).toThrow(/touch は/);
    expect(bad({ touch: [[1, "2"]] })).toThrow(/touch は/);
    expect(bad({ drag: Array.from({ length: 21 }, () => [0, 0]) })).toThrow(/20点/);
    expect(
      bad({
        drag: [
          [0, 0],
          [1, 1],
        ],
        ms: -1,
      }),
    ).toThrow(/ms は/);
  });

  it("ドラッグとタッチの通り道は、点と点の間を画面の書き換え1回ぶんずつ区切る", () => {
    // 1点は動かさず、かける時間だけ待つ（長押し）
    expect(movePath([[5, 5]], 300)).toEqual({ path: [], pause: 300 });
    const { path, pause } = movePath(
      [
        [0, 0],
        [100, 0],
        [100, 50],
      ],
      320,
    );
    expect(path).toHaveLength(20);
    expect(path[9]).toEqual([100, 0]);
    expect(path.at(-1)).toEqual([100, 50]);
    expect(pause).toBe(16);
    // 時間が0でも、通る点は1区間に1つは送る
    expect(
      movePath(
        [
          [0, 0],
          [10, 10],
        ],
        0,
      ),
    ).toEqual({ path: [[10, 10]], pause: 0 });
  });

  it("社員のサーバーは、この Mac の中だけの住所で、その社員のサーバーが待ち受けているポートだけを開ける", () => {
    const root = workspace();
    expect(normalizeInput(root, { url: "http://127.0.0.1:5173/" }, [5173])).toMatchObject({
      file: "",
      url: "http://127.0.0.1:5173/",
    });
    expect(normalizeInput(root, { url: "http://localhost:3000/app?x=1" }, [3000]).url).toBe(
      "http://localhost:3000/app?x=1",
    );
    const bad =
      (v: Record<string, unknown>, ports = [5173]) =>
      () =>
        normalizeInput(root, v, ports);
    expect(bad({ url: "http://127.0.0.1:9999/" })).toThrow(/見つかりません。いま開けるのは 5173/);
    expect(bad({ url: "http://127.0.0.1:9999/" }, [])).toThrow(/裏で動かしてから/);
    expect(bad({ url: "http://192.168.0.2:5173/" })).toThrow(/この Mac の中だけ/);
    expect(bad({ url: "https://example.com/" })).toThrow(/この Mac の中だけ/);
    expect(bad({ url: "file:///etc/hosts" })).toThrow(/この Mac の中だけ/);
    expect(bad({ url: "http://127.0.0.1:5173/", file: "game/index.html" })).toThrow(/どちらか一方/);
  });

  it("開いてよい通信は、配る住所と社員のサーバーのポート（この Mac の中だけ）と data:・blob: だけ", () => {
    expect(requestAllowed("http://127.0.0.1:5173/src/main.ts", [5173])).toBe(true);
    expect(requestAllowed("http://localhost:5173/", [5173])).toBe(true);
    expect(requestAllowed("http://[::1]:5173/", [5173])).toBe(true);
    expect(requestAllowed("data:image/png;base64,AA", [])).toBe(true);
    expect(requestAllowed("http://127.0.0.1:8080/api/settings", [5173])).toBe(false);
    expect(requestAllowed("https://127.0.0.1:5173/", [5173])).toBe(false);
    expect(requestAllowed("http://example.com:5173/", [5173])).toBe(false);
    expect(requestAllowed("http://127.0.0.1/", [5173])).toBe(false);
  });

  it("中継でつないでよい相手は、この Mac の中の住所の、許したポートだけ（WebSocket も。技術検証 M18 t5）", () => {
    expect(hostAllowed("127.0.0.1:5173", [5173])).toBe(true);
    expect(hostAllowed("localhost:5173", [5173])).toBe(true);
    expect(hostAllowed("[::1]:5173", [5173])).toBe(true);
    expect(hostAllowed("127.0.0.1:8081", [5173])).toBe(false);
    expect(hostAllowed("example.com:443", [5173])).toBe(false);
    expect(hostAllowed("10.0.0.2:5173", [5173])).toBe(false);
  });

  it("中継は、許したポートへの CONNECT だけをつなぎ、ほかは断って知らせる", async () => {
    const target = await listen(createServer((_q, res) => res.end("ok")));
    const other = await listen(createServer((_q, res) => res.end("other")));
    const blocked: string[] = [];
    const proxy = await guardProxy([target.port], (t) => blocked.push(t));
    const tunnel = (dest: string) =>
      new Promise<string>((ok) => {
        const sock = connect(proxy.port, "127.0.0.1", () =>
          sock.write(`CONNECT ${dest} HTTP/1.1\r\nHost: ${dest}\r\n\r\n`),
        );
        let got = "";
        sock.on("data", (d) => {
          got += d;
          if (got.includes("\r\n\r\n")) {
            sock.destroy();
            ok(got.split("\r\n")[0] ?? "");
          }
        });
        sock.on("error", () => ok("error"));
      });
    try {
      expect(await tunnel(`127.0.0.1:${target.port}`)).toContain("200");
      expect(await tunnel(`127.0.0.1:${other.port}`)).toContain("403");
      expect(await tunnel("example.com:443")).toContain("403");
      expect(blocked).toEqual([`127.0.0.1:${other.port}`, "example.com:443"]);
    } finally {
      proxy.close();
      target.server.close();
      other.server.close();
    }
  });

  it("中継は、止まっているサーバーにつながらないことを、待たせずに知らせる（M25 段階E）", async () => {
    const gone = await listen(createServer());
    await new Promise((ok) => gone.server.close(ok));
    const proxy = await guardProxy([gone.port], () => {});
    const at = `127.0.0.1:${gone.port}`;
    /** 最初の行を返し、閉じられるまで待つ。閉じられなければ「待ったまま」 */
    const ask = (head: string) =>
      new Promise<string>((ok) => {
        let got = "";
        const sock = connect(proxy.port, "127.0.0.1", () => sock.write(`${head}\r\nHost: ${at}\r\n\r\n`));
        const timer = setTimeout(() => {
          sock.destroy();
          ok("待ったまま");
        }, 2_000);
        sock.on("data", (d) => {
          got += d;
        });
        sock.on("error", () => {});
        sock.on("close", () => {
          clearTimeout(timer);
          ok(got.split("\r\n")[0] ?? "");
        });
      });
    try {
      expect(await ask(`CONNECT ${at} HTTP/1.1`)).toContain("502");
      expect(await ask(`GET ws://${at}/ws HTTP/1.1\r\nConnection: Upgrade\r\nUpgrade: websocket`)).toContain("502");
    } finally {
      proxy.close();
    }
  });

  it("作業フォルダを配る仕組みは、作業フォルダの中のファイルだけを返す", async () => {
    const root = workspace();
    mkdirSync(join(root, "dist"));
    writeFileSync(join(root, "dist", "index.html"), "<p>dist</p>");
    writeFileSync(join(root, "dist", "main.js"), "export const x = 1;");
    const outside = mkdtempSync(join(tmpdir(), "aidc-outside-"));
    writeFileSync(join(outside, "secret.txt"), "secret");
    symlinkSync(join(outside, "secret.txt"), join(root, "link.txt"));
    const { server, port } = await serveFolder(root);
    try {
      const get = async (p: string) => {
        const r = await fetch(`http://127.0.0.1:${port}${p}`);
        return { status: r.status, type: r.headers.get("content-type"), text: await r.text() };
      };
      expect(await get("/dist/")).toMatchObject({ status: 200, text: "<p>dist</p>" });
      expect(await get("/dist/main.js")).toMatchObject({ status: 200, type: "text/javascript; charset=utf-8" });
      expect((await get("/link.txt")).status).toBe(404);
      expect((await get("/%2e%2e/%2e%2e/etc/hosts")).status).toBe(404);
      expect((await get("/nothing.html")).status).toBe(404);
      const post = await fetch(`http://127.0.0.1:${port}/dist/index.html`, { method: "POST" });
      expect(post.status).toBe(405);
    } finally {
      server.close();
    }
  });

  it("キーは矢印・空白・Enter・修飾キー・英数字1文字を扱う", () => {
    expect(keyInfo("Space")).toMatchObject({ key: " ", code: "Space", keyCode: 32 });
    expect(keyInfo("Meta")).toMatchObject({ code: "MetaLeft", keyCode: 91 });
    expect(keyInfo("a")).toMatchObject({ code: "KeyA", keyCode: 65, text: "a" });
    expect(keyInfo("7")).toMatchObject({ code: "Digit7", text: "7" });
    expect(keyInfo("F1")).toBeUndefined();
  });

  it("結果の文章に、版・エラー・止めた通信・スクリーンショットを入れる", () => {
    const r: BrowserCheckResult = {
      version: "Chrome 158.0.0.0",
      url: "file:///w/game/index.html",
      steps: ["開いた：game/index.html"],
      console: [],
      errors: ["例外：Error: boom"],
      blocked: ["https://example.com/"],
      shots: ["browser-check/a.png"],
      timedOut: false,
    };
    const t = resultText(r);
    expect(t).toContain("Chrome 158.0.0.0");
    expect(t).toContain("【ページのエラー】1件");
    expect(t).toContain("【コンソールの出力（エラー以外）】0件");
    expect(t).toContain("https://example.com/");
    expect(t).toContain("browser-check/a.png");
  });
});

describe("ブラウザでの確認：権限と道具", () => {
  function setup() {
    const store = openStore(":memory:");
    const calls: string[] = [];
    const engine = new Engine({
      seed: "sample",
      store,
      agent: new TurnConnector({}),
      dataDir: mkdtempSync(join(tmpdir(), "aidc-browser-e-")),
      replayScenario: "t",
      manual: true,
      checkInBrowser: async (_root, input) => {
        calls.push(input.file);
        return {
          version: "Chrome 1.0",
          url: `file://${input.path}`,
          steps: ["開いた"],
          console: [],
          errors: [],
          blocked: [],
          shots: [],
          timedOut: false,
        };
      },
    });
    const dept = queries.org(store.db).departments[0];
    const id = createProject(engine.ctx, { title: "ゲーム", body: "作る", goal: "遊べる", completionApproval: false });
    requestProject(engine.ctx, id, dept?.id, 1);
    const runId = queries.project(store.db, id)?.run?.id ?? "";
    const root = workspaceDir(engine.ctx, runId);
    writeFileSync(join(root, "index.html"), "<p>x</p>");
    const member = queries.org(store.db).employees.find((e) => e.position === "member");
    const caller = (browser: boolean): Caller => ({
      role: "member",
      employeeId: member?.id ?? "",
      runId,
      agentRunId: "",
      browser,
    });
    return { db: store.db, ctx: engine.ctx, runId, caller, calls };
  }

  it("権限があるときだけ道具の一覧に出し、ないときは申請を案内する", async () => {
    const s = setup();
    const names = async (browser: boolean) => {
      const r = await handleRpc(s.ctx, s.caller(browser), { jsonrpc: "2.0", id: 1, method: "tools/list" });
      return ((r?.result as { tools?: { name: string }[] } | undefined)?.tools ?? []).map((t) => t.name);
    };
    expect(await names(true)).toContain("check_in_browser");
    expect(await names(false)).not.toContain("check_in_browser");
    const no = await callToolAsync(s.ctx, s.caller(false), "check_in_browser", { file: "index.html" });
    expect(no).toMatchObject({ isError: true });
    expect(no.text).toMatch(/request_permission で browser/);
    expect(s.calls).toEqual([]);
    // 同期の入口からは呼べない（Chrome を待つため）
    expect(callTool(s.ctx, s.caller(true), "check_in_browser", { file: "index.html" })).toMatchObject({
      isError: true,
    });
  });

  it("サーバーを立てるのと同時に頼まれたら、立ち上がるまで少し待ってから開く（M25 段階E）", async () => {
    vi.useFakeTimers();
    try {
      const s = setup();
      const open = (port: number, up: () => number[], signal?: AbortSignal) =>
        callToolAsync(s.ctx, { ...s.caller(true), serverPorts: up, signal }, "check_in_browser", {
          url: `http://127.0.0.1:${port}/`,
        });
      // 1秒後に立ち上がる
      const at = Date.now();
      const late = open(5173, () => (Date.now() - at >= 1_000 ? [5173] : []));
      await vi.advanceTimersByTimeAsync(1_500);
      expect(await late).not.toMatchObject({ isError: true });
      expect(s.calls).toHaveLength(1);
      // 立ち上がらなければ、待つのをやめて知らせる
      const never = open(5173, () => [4000]);
      await vi.advanceTimersByTimeAsync(6_000);
      expect(await never).toMatchObject({ isError: true, text: expect.stringContaining("いま開けるのは 4000 です") });
      // 中断されたら待たない
      const stop = new AbortController();
      const cut = open(5173, () => [], stop.signal);
      stop.abort();
      await vi.advanceTimersByTimeAsync(300);
      expect(await cut).toMatchObject({ isError: true });
      expect(s.calls).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("権限があれば作業フォルダの HTML を開き、業務履歴に残す。作業フォルダの外は開かない", async () => {
    const s = setup();
    const r = await handleRpc(s.ctx, s.caller(true), {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "check_in_browser", arguments: { file: "index.html" } },
    });
    const res = r?.result as { content: { text: string }[]; isError: boolean };
    expect(res.isError).toBe(false);
    expect(res.content[0]?.text).toContain("Chrome 1.0");
    expect(s.calls).toEqual(["index.html"]);
    const h = s.db.prepare("SELECT summary FROM history WHERE kind = 'tool:check_in_browser'").all() as {
      summary: string;
    }[];
    expect(h[0]?.summary).toMatch(/ブラウザで確認した：index.html/);
    await callToolAsync(s.ctx, s.caller(true), "check_in_browser", { file: "index.html", people: 2 });
    const last = s.db.prepare("SELECT summary FROM history WHERE kind = 'tool:check_in_browser'").all().at(-1);
    expect(last?.summary).toMatch(/index.html（2人分の画面、エラー/);
    s.calls.pop();
    const out = await callToolAsync(s.ctx, s.caller(true), "check_in_browser", { file: "../../x.html" });
    expect(out.isError).toBe(true);
    expect(s.calls).toHaveLength(1);
  });

  it("権限 browser は道具を渡す印になり、アプリ全体で止めると渡さない", () => {
    const s = setup();
    expect(toolsFor(s.db, ["browser"])).toMatchObject({ browser: true, sandbox: false, tools: [] });
    s.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('access.capabilities', 'web,command')").run();
    expect(toolsFor(s.db, ["browser"]).browser).toBe(false);
  });

  it("データの移行：Bash を許していた部署・部長・アプリ全体の設定に、ブラウザでの確認を足す", () => {
    const store = openStore(":memory:");
    const db = store.db;
    const m = migrations.find((x) => x.version === 19);
    if (!m) throw new Error("移行がありません");
    new Engine({
      seed: "sample",
      store,
      agent: new TurnConnector({}),
      dataDir: mkdtempSync(join(tmpdir(), "aidc-browser-m-")),
      manual: true,
    });
    const dept = queries.org(db).departments[0];
    db.prepare("UPDATE departments SET allowed = ? WHERE id = ?").run('["web","command"]', dept?.id ?? "");
    db.prepare("UPDATE employees SET decision_range = ? WHERE id = ?").run('["web","command"]', dept?.managerId ?? "");
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('access.capabilities', 'web,command')").run();
    db.exec(m.sql);
    db.exec(m.sql); // 2回行っても重ならない
    const row = db.prepare("SELECT allowed FROM departments WHERE id = ?").get(dept?.id ?? "") as { allowed: string };
    expect(JSON.parse(row.allowed)).toEqual(["web", "command", "browser"]);
    const mgr = db.prepare("SELECT decision_range FROM employees WHERE id = ?").get(dept?.managerId ?? "") as {
      decision_range: string;
    };
    expect(JSON.parse(mgr.decision_range)).toEqual(["web", "command", "browser"]);
    const set = db.prepare("SELECT value FROM settings WHERE key = 'access.capabilities'").get() as { value: string };
    expect(set.value).toBe("web,command,browser");
    // Bash を許していないところには足さない
    db.prepare("UPDATE departments SET allowed = ? WHERE id = ?").run('["web"]', dept?.id ?? "");
    db.prepare("UPDATE settings SET value = 'web' WHERE key = 'access.capabilities'").run();
    db.exec(m.sql);
    expect(
      (db.prepare("SELECT allowed FROM departments WHERE id = ?").get(dept?.id ?? "") as { allowed: string }).allowed,
    ).toBe('["web"]');
    expect(
      (db.prepare("SELECT value FROM settings WHERE key = 'access.capabilities'").get() as { value: string }).value,
    ).toBe("web");
  });
});

// 実際の Chrome を起動する（この Mac に Chrome があるときだけ。配布物を作る CI では行わない）
describe.skipIf(!chromePath() || process.env.CI)("ブラウザでの確認：実際の Chrome", () => {
  it("キー・クリック・保存・読み込み直しを行い、エラーと止めた通信を返し、スクリーンショットを作業フォルダに置く", async () => {
    // 同じ利用者の AIDC が並んで動いていることがあるので、この試験で増えたものだけを見る
    const profiles = () => readdirSync(ownTmpDir()).filter((f) => f.startsWith("aidc-chrome-"));
    const before = new Set(profiles());
    const root = workspace();
    writeFileSync(
      join(root, "game", "index.html"),
      `<!doctype html><html><body style="margin:0;background:#123">
<p id="out">-</p><img src="https://example.com/x.png"><img src="file:///etc/hosts">
<script>
const keys = [];
addEventListener("keydown", (e) => { keys.push(e.key + (e.metaKey ? "+meta" : "")); out.textContent = keys.join(","); });
addEventListener("click", (e) => { out.textContent += " click" + e.clientX; });
localStorage.setItem("n", String((Number(localStorage.getItem("n")) || 0) + 1));
console.log("hash", location.hash);
setTimeout(() => { throw new Error("boom"); }, 50);
</script></body></html>`,
    );
    const input = normalizeInput(root, {
      file: "game/index.html",
      suffix: "#debug",
      width: 400,
      height: 300,
      steps: [
        { wait: 0.2 },
        { key: "ArrowUp" },
        { key: "Meta", action: "down" },
        { key: "a" },
        { key: "Meta", action: "up" },
        { click: [100, 100] },
        { text: "#out" },
        { reload: true },
        { eval: "localStorage.getItem('n')" },
        { screenshot: "first.png" },
      ],
    });
    const r = await checkInBrowser(root, input);
    expect(r.version).toMatch(/^Chrome \d+\./);
    expect(r.steps.join("\n")).toContain("#out の文字：ArrowUp,Meta,a+meta click100");
    expect(r.steps.join("\n")).toContain("式の結果：2");
    expect(r.errors.join("\n")).toContain("boom");
    expect(r.console.join("\n")).toContain("hash #debug");
    expect(r.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/game\/index\.html#debug$/);
    expect(r.blocked).toEqual(expect.arrayContaining(["https://example.com/x.png"]));
    expect(r.errors.join("\n")).toContain("file:///etc/hosts");
    expect(r.shots).toEqual([".aidc-cache/browser-check/first.png"]);
    const png = readFileSync(join(root, ".aidc-cache", "browser-check", "first.png"));
    // Git に入れないよう、一時ファイルの置き場に「すべて無視」を置く
    expect(readFileSync(join(root, ".aidc-cache", ".gitignore"), "utf8")).toBe("*\n");
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    // 使い捨てのプロフィールは消える
    expect(profiles().filter((f) => !before.has(f))).toEqual([]);
  }, 60_000);

  it("ドラッグとタッチを、ページの出来事ではなく本物の入力として届ける", async () => {
    const root = workspace();
    writeFileSync(
      join(root, "game", "index.html"),
      `<!doctype html><html><body style="margin:0;height:100vh">
<p id="out"></p>
<script>
const log = [];
const add = (s) => { if (log.at(-1) !== s) log.push(s); out.textContent = log.join(","); };
for (const t of ["mousedown", "pointermove", "mouseup", "touchstart", "touchmove", "touchend"])
  addEventListener(t, (e) => {
    if (!e.isTrusted) return add("untrusted");
    if (t === "pointermove" && !e.buttons && e.pointerType === "mouse") return;
    add(t + (t === "pointermove" ? ":" + e.pointerType : ""));
  }, { passive: true });
addEventListener("touchend", (e) => add("end@" + Math.round(e.changedTouches[0].clientX)));
add("touch:" + ("ontouchstart" in window));
</script></body></html>`,
    );
    const r = await checkInBrowser(
      root,
      normalizeInput(root, {
        file: "game/index.html",
        steps: [
          {
            drag: [
              [10, 100],
              [200, 100],
            ],
            ms: 100,
          },
          {
            touch: [
              [50, 150],
              [250, 150],
            ],
            ms: 100,
          },
          { touch: [[60, 60]] },
          { text: "#out" },
        ],
      }),
    );
    const out = r.steps.join("\n");
    expect(out).toContain("(10, 100) から (200, 100) までドラッグした（100ミリ秒）");
    expect(out).toContain("指で (50, 150) から (250, 150) までなぞった（100ミリ秒）");
    expect(out).toContain("指で (60, 60) を押した");
    const seen = out.match(/#out の文字：(.*)/)?.[1] ?? "";
    expect(seen).not.toContain("untrusted");
    // タッチの手順があるときは、開く前に指で触れる画面として見せる
    // 指でなぞると、ポインターの出来事（touch）も届く。指で押して離すと、ブラウザが続けてマウスの押す・離すも送る
    expect(seen).toMatch(
      /^touch:true,mousedown,pointermove:mouse,mouseup,touchstart,(pointermove:touch,)?touchmove,touchend,end@250,/,
    );
    expect(seen).toMatch(/touchstart,touchend,end@60(,mousedown,mouseup)?$/);
  }, 60_000);

  it('ビルドした結果のフォルダ（<script type="module">）を開ける', async () => {
    const root = workspace();
    mkdirSync(join(root, "dist", "assets"), { recursive: true });
    writeFileSync(
      join(root, "dist", "index.html"),
      '<!doctype html><p id="out">-</p><script type="module" src="./assets/main.js"></script>',
    );
    writeFileSync(
      join(root, "dist", "assets", "main.js"),
      'import { word } from "./word.js"; document.getElementById("out").textContent = word;',
    );
    writeFileSync(join(root, "dist", "assets", "word.js"), 'export const word = "module ok";');
    const r = await checkInBrowser(root, normalizeInput(root, { file: "dist/index.html", steps: [{ text: "#out" }] }));
    expect(r.errors).toEqual([]);
    expect(r.steps.join("\n")).toContain("#out の文字：module ok");
  }, 60_000);

  it("矢印キーを押し続けても、1人分の画面の描画が止まらない", async () => {
    const root = workspace();
    writeFileSync(
      join(root, "loop.html"),
      "<!doctype html><p>loop</p><script>window.n = 0; (function f() { n++; requestAnimationFrame(f); })();</script>",
    );
    const r = await checkInBrowser(
      root,
      normalizeInput(root, {
        file: "loop.html",
        width: 1280,
        steps: [
          { wait: 0.3 },
          { key: "ArrowRight", action: "down" },
          { wait: 0.3 },
          { eval: "window.at = n" },
          { wait: 1 },
          { eval: "n - at > 10" },
          { key: "ArrowRight", action: "up" },
        ],
      }),
    );
    expect(r.steps.join("\n")).toContain("式の結果：true");
  }, 60_000);

  it("社員のサーバーを開け、ほかのポートとこの Mac の外への通信は止める", async () => {
    const other = createServer((_q, res) => res.end("other")).listen(0, "127.0.0.1");
    await new Promise((r) => other.once("listening", r));
    const otherPort = (other.address() as { port: number }).port;
    const server = createServer((_q, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(
        `<!doctype html><p id="out">-</p><script>fetch("http://127.0.0.1:${otherPort}/").then(() => out.textContent = "leak", () => out.textContent = "blocked");</script>`,
      );
    }).listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const port = (server.address() as { port: number }).port;
    try {
      const root = workspace();
      const input = normalizeInput(
        root,
        { url: `http://127.0.0.1:${port}/`, steps: [{ wait: 0.5 }, { text: "#out" }] },
        [port],
      );
      const r = await checkInBrowser(root, input, { ports: [port] });
      expect(r.steps.join("\n")).toContain("#out の文字：blocked");
      expect(r.blocked).toEqual([`http://127.0.0.1:${otherPort}/`]);
    } finally {
      server.close();
      other.close();
    }
  }, 60_000);

  it("WebSocket とリダイレクトも、社員のサーバーのポートにだけつなぐ（技術検証 M18 t5）", async () => {
    const otherHits: string[] = [];
    const ownHits: string[] = [];
    const other = await listen(
      acceptWebSockets(
        createServer((q, res) => {
          otherHits.push(q.url ?? "");
          res.end("other");
        }),
        otherHits,
      ),
    );
    const own = await listen(
      acceptWebSockets(
        createServer((q, res) => {
          if (q.url === "/redirect") {
            res.writeHead(302, { location: `http://127.0.0.1:${other.port}/via-redirect` });
            return res.end();
          }
          res.writeHead(200, { "content-type": "text/html" });
          res.end("<!doctype html><p>own</p>");
        }),
        ownHits,
      ),
    );
    const ws = (url: string) =>
      `new Promise(r => { const w = new WebSocket("${url}"); w.onopen = () => r("open"); w.onerror = () => r("error"); setTimeout(() => r("timeout"), 3000); })`;
    try {
      const root = workspace();
      const input = normalizeInput(
        root,
        {
          url: `http://127.0.0.1:${own.port}/`,
          steps: [
            { eval: ws(`ws://127.0.0.1:${own.port}/hmr`) },
            { eval: ws(`ws://127.0.0.1:${other.port}/leak`) },
            { eval: `fetch("/redirect").then(() => "leak", () => "blocked")` },
          ],
        },
        [own.port],
      );
      const r = await checkInBrowser(root, input, { ports: [own.port] });
      const steps = r.steps.join("\n");
      expect(steps).toContain("1. 式の結果：open");
      expect(steps).toContain("2. 式の結果：error");
      expect(steps).toContain("3. 式の結果：blocked");
      expect(ownHits).toEqual(["/hmr"]);
      expect(otherHits).toEqual([]);
      expect(r.blocked).toContain(`中継で断った（WebSocket など）：127.0.0.1:${other.port}`);
    } finally {
      own.server.close();
      other.server.close();
    }
  }, 60_000);

  it("2人分の画面を開くと、互いの操作が届き、保存領域とログインは分かれ、結果にどちらの画面かが付く（Q109、v0.139）", async () => {
    const chat = chatServer(`<!doctype html><body style="margin:0">
<form><input id="say" style="position:absolute;left:0;top:0;width:200px;height:30px"></form><p id="log" style="margin-top:40px">-</p>
<script>
const me = localStorage.me;
console.log("前の名前", me || "なし");
localStorage.me = Math.random();
document.cookie = "who=" + localStorage.me;
const w = new WebSocket("ws://" + location.host + "/ws");
w.onmessage = (e) => { log.textContent += e.data + ";"; };
document.forms[0].onsubmit = (e) => { e.preventDefault(); w.send(say.value); say.value = ""; };
addEventListener("touchend", () => { throw new Error("さわった"); });
</script>`);
    const { port } = await listen(chat.server);
    try {
      const root = workspace();
      const type = (who: "A" | "B", ...keys: string[]) => [
        { who, click: [50, 15] },
        ...[...keys, "Enter"].map((key) => ({ who, key })),
        { wait: 0.3 },
      ];
      const input = normalizeInput(
        root,
        {
          url: `http://127.0.0.1:${port}/`,
          width: 400,
          height: 300,
          people: 2,
          steps: [
            ...type("A", "h", "i"),
            ...type("B", "y", "o"),
            { who: "A", text: "#log" },
            { who: "B", text: "#log" },
            { who: "B", reload: true },
            { wait: 0.3 },
            ...type("A", "z"),
            { who: "B", text: "#log" },
            { who: "A", eval: "document.hasFocus() + ' ' + document.visibilityState" },
            { who: "B", eval: "document.hasFocus() + ' ' + document.visibilityState" },
            { who: "B", touch: [[100, 200]] },
            { who: "A", eval: "'ontouchstart' in window" },
            { who: "A", screenshot: "end.png" },
            { who: "B", screenshot: "end.png" },
          ],
        },
        [port],
      );
      const r = await checkInBrowser(root, input, { ports: [port] });
      const steps = r.steps.join("\n");
      expect(r.steps.slice(0, 2)).toEqual([
        `A：開いた：http://127.0.0.1:${port}/（400×300）`,
        `B：開いた：http://127.0.0.1:${port}/（400×300）`,
      ]);
      // 両方向に届き、読み込み直したあとも続きが届く
      expect(steps).toMatch(/\d+\. A：#log の文字：-hi;yo;\n\d+\. B：#log の文字：-hi;yo;/);
      expect(steps).toMatch(/B：読み込み直した[\s\S]*B：#log の文字：-z;/);
      // 保存したものとクッキーは、相手に見えない。読み込み直した自分のものは残る
      expect(r.console.filter((x) => x.startsWith("A："))).toEqual(["A：console.log: 前の名前 なし"]);
      expect(r.console.filter((x) => x.startsWith("B："))).toEqual([
        "B：console.log: 前の名前 なし",
        expect.stringMatching(/^B：console\.log: 前の名前 0\.\d+$/),
      ]);
      expect(chat.cookies.map((c) => /who=/.test(c ?? ""))).toEqual([false, false, true]);
      // どちらも手前の画面として動く
      expect(steps).toMatch(/A：式の結果：true visible\n\d+\. B：式の結果：true visible/);
      // エラーは起きた画面のもの。タッチの画面にするのは、タッチの手順がある人だけ
      expect(r.errors).toEqual([expect.stringMatching(/^B：例外：Error: さわった/)]);
      expect(steps).toContain("A：式の結果：false");
      expect(r.shots).toEqual([".aidc-cache/browser-check/A-end.png", ".aidc-cache/browser-check/B-end.png"]);
      expect(r.blocked).toEqual([]);
    } finally {
      chat.end();
      chat.server.close();
    }
  }, 60_000);

  it("2人分のどちらの画面からも、社員のサーバーのポートのほかへはつながらない（WebSocket とリダイレクトも）", async () => {
    const hits: string[] = [];
    const count = (q: { url?: string }, res: { end(s: string): void }) => {
      hits.push(q.url ?? "");
      res.end("other");
    };
    const other = await listen(acceptWebSockets(createServer(count), hits));
    const own = await listen(
      createServer((q, res) => {
        if (q.url === "/redirect") {
          res.writeHead(302, { location: `http://127.0.0.1:${other.port}/via-redirect` });
          return res.end();
        }
        res.writeHead(200, { "content-type": "text/html" });
        res.end("<!doctype html><p>own</p>");
      }),
    );
    const at = `127.0.0.1:${other.port}`;
    const tries = [
      `new Promise(r => { const w = new WebSocket("ws://${at}/ws"); w.onopen = () => r("leak"); w.onerror = () => r("blocked"); setTimeout(() => r("timeout"), 3000); })`,
      `fetch("/redirect").then(() => "leak", () => "blocked")`,
      `fetch("http://${at}/fetch").then(() => "leak", () => "blocked")`,
      `fetch("https://example.com/").then(() => "leak", () => "blocked")`,
    ];
    try {
      const root = workspace();
      const steps = (["A", "B"] as const).flatMap((who) => tries.map((e) => ({ who, eval: e })));
      const url = `http://127.0.0.1:${own.port}/`;
      const input = normalizeInput(root, { url, people: 2, steps }, [own.port]);
      const r = await checkInBrowser(root, input, { ports: [own.port] });
      expect(r.steps.slice(2)).toEqual(steps.map((s, i) => `${i + 1}. ${s.who}：式の結果：blocked`));
      expect(hits).toEqual([]);
      for (const who of ["A", "B"])
        expect(r.blocked).toEqual(
          expect.arrayContaining([`${who}：http://${at}/fetch`, `${who}：https://example.com/`]),
        );
      expect(r.blocked).toContain(`中継で断った（WebSocket など）：${at}`);
    } finally {
      own.server.close();
      other.server.close();
    }
  }, 60_000);

  it("サーバーが止まって戻ると、画面は自分でつなぎ直せる（M25 段階E）", async () => {
    const page = `<!doctype html><script>
window.log = [];
const go = () => {
  const w = new WebSocket("ws://" + location.host + "/ws");
  w.onopen = () => log.push("open");
  w.onclose = () => { log.push("close"); setTimeout(go, 100); };
};
go();
</script>`;
    let chat = chatServer(page);
    const { port } = await listen(chat.server);
    const stop = () => {
      chat.end();
      chat.server.closeAllConnections();
      chat.server.close();
    };
    // 開いてから1秒ほどで止め、2秒ほどで戻す
    const timer = setInterval(() => {
      if (!chat.cookies.length) return;
      clearInterval(timer);
      setTimeout(stop, 1_000);
      setTimeout(() => {
        chat = chatServer(page);
        chat.server.listen(port, "127.0.0.1");
      }, 2_000);
    }, 50);
    try {
      const root = workspace();
      const steps = [{ wait: 4 }, { eval: "[log[0], log.filter((x) => x === 'close').length > 1, log.at(-1)].join()" }];
      const input = normalizeInput(root, { url: `http://127.0.0.1:${port}/`, steps }, [port]);
      const r = await checkInBrowser(root, input, { ports: [port] });
      expect(r.steps.at(-1)).toBe("2. 式の結果：open,true,open");
    } finally {
      clearInterval(timer);
      stop();
    }
  }, 60_000);
});

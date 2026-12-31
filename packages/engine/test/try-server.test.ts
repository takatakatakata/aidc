import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "@aidc/store";
import { afterEach, describe, expect, it } from "vitest";
import { fenceProfile, realNode } from "../src/fence.ts";
import { createProject, Engine, queries, requestProject } from "../src/index.ts";
import { workspaceDir } from "../src/ops.ts";
import { managerSystem } from "../src/prompts.ts";
import { ownTmpDir } from "../src/temp.ts";
import { type Caller, callToolAsync } from "../src/tools.ts";
import { fromOwnPage, relayTo, startServer, TryError } from "../src/try-server.ts";
import {
  endTry,
  findLaunches,
  launchCheckText,
  normalizeLaunch,
  openTry,
  sendTryNote,
  startTry,
  Tryouts,
  tryInfo,
} from "../src/tryout.ts";
import { TurnConnector } from "./turns.ts";

// サーバーが要るアプリのプレビュー（要件 Q122 (13)、v0.139）

const temp = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `aidc-${name}-`)));
const node = async () => (await realNode()) ?? process.execPath;
const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
/** 条件がそろうまで待つ */
const until = async (f: () => boolean | Promise<boolean>, ms = 8_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(50)) if (await f()) return;
  throw new Error("待っても、そうなりませんでした");
};
const processes = (mark: string) =>
  execFileSync("/bin/ps", ["-axo", "command"], { encoding: "utf8" })
    .split("\n")
    .filter((l) => l.includes(mark));

/** 部品を使わない小さなチャットのサーバー（届いた文字を全員に配る。/crash で落ち、/open で外からつながる住所に替える） */
const CHAT = `
const http = require("node:http"), crypto = require("node:crypto"), fs = require("node:fs");
const all = new Set();
const before = fs.existsSync("log.txt") ? fs.readFileSync("log.txt", "utf8") : "";
const server = http.createServer((q, r) => {
  if (q.url === "/crash") { console.error("部屋がありません"); process.exit(3); }
  if (q.url === "/open") { r.end("x"); server.close(); server.closeAllConnections(); server.listen(process.env.PORT, "0.0.0.0"); return; }
  if (q.url === "/post") { let b = ""; q.on("data", (d) => (b += d)); q.on("end", () => { r.setHeader("set-cookie", ["a=1", "b=2"]); r.end(q.method + b); }); return; }
  r.setHeader("content-type", "text/html; charset=utf-8");
  r.end("<title>チャット</title>前の記録:" + (before || "無い"));
});
server.on("upgrade", (q, s) => {
  s.write("HTTP/1.1 101 Switching Protocols\\r\\nupgrade: websocket\\r\\nconnection: Upgrade\\r\\nsec-websocket-accept: " +
    crypto.createHash("sha1").update(q.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64") + "\\r\\n\\r\\n");
  all.add(s); s.on("close", () => all.delete(s)); s.on("error", () => {});
  s.on("data", (d) => {
    if ((d[0] & 15) === 8) return s.end(Buffer.from([0x88, 0]));
    if ((d[0] & 15) !== 1) return;
    const n = d[1] & 127, m = d.subarray(2, 6), t = Buffer.from(d.subarray(6, 6 + n).map((b, i) => b ^ m[i % 4]));
    fs.appendFileSync("log.txt", t);
    for (const x of all) x.write(Buffer.concat([Buffer.from([0x81, n]), t]));
  });
});
server.listen(process.env.PORT, "127.0.0.1", () => console.log("始めました"));
`;

/** サーバーを1つ、サンドボックスの中で始める */
const boot = async (js: string, o: { readyMs?: number; command?: string; signal?: AbortSignal } = {}) => {
  const work = temp("srv");
  const cwd = join(work, "app");
  mkdirSync(cwd);
  writeFileSync(join(cwd, "server.js"), js);
  return startServer({ work, cwd, command: o.command ?? "node server.js", node: await node(), ...o });
};
const page = (body = `"<p>ok</p>"`) => `(q, r) => { r.setHeader("content-type", "text/html"); r.end(${body}); }`;

const status = (port: number, headers: Record<string, string>, path = "/") =>
  new Promise<number>((ok, ng) =>
    request({ port, host: "127.0.0.1", path, headers, agent: false }, (r) => {
      r.resume();
      ok(r.statusCode ?? 0);
    })
      .on("error", ng)
      .end(),
  );

/** WebSocket でつなぐ。Node.js の WebSocket は、ブラウザと違って Origin を書ける */
const socket = (port: number, origin?: string, path = "/ws") => {
  const Ws = WebSocket as unknown as new (u: string, o: object) => WebSocket;
  const ws = new Ws(`ws://127.0.0.1:${port}${path}`, { headers: origin ? { origin } : {} });
  const got: string[] = [];
  let closed = false;
  ws.onmessage = (e) => got.push(String(e.data));
  ws.onclose = () => {
    closed = true;
  };
  const opened = new Promise<boolean>((ok) => {
    ws.onopen = () => ok(true);
    ws.onerror = () => ok(false);
  });
  return { ws, got, opened, closed: () => closed };
};

describe("サーバー付きプレビュー：サンドボックスの中のサーバー", () => {
  it("待ち受けを許すのは決めた1つの番号だけ。番号がなければ通信の決まりは変わらない", () => {
    const p = fenceProfile({ work: "/w", readable: [], port: 4567 });
    expect(p.match(/\(allow network[^\n]*/g)).toEqual([
      '(allow network* (local unix (subpath "/w")) (remote unix (subpath "/w")))',
      '(allow network-bind network-inbound (local tcp "localhost:4567"))',
    ]);
    expect(p).not.toContain("network-outbound");
    expect(fenceProfile({ work: "/w", readable: [] })).not.toContain("tcp");
    expect(() => fenceProfile({ work: "/w", readable: [], port: 0 })).toThrow();
  });

  it("ほかの番号で待ち受けられず、外にも、この Mac の中のほかのサーバーにもつなげない", async () => {
    let hits = 0;
    const other = createServer((_q, r) => {
      hits++;
      r.end();
    });
    await new Promise<void>((ok) => other.listen(0, "127.0.0.1", ok));
    const at = (other.address() as AddressInfo).port;
    const s = await boot(`
const net = require("node:net"), http = require("node:http"), dgram = require("node:dgram");
const code = (e) => new Promise((ok) => { e.once("error", (x) => ok(x.code)); for (const k of ["listening", "connect"]) e.once(k, () => ok("できた")); });
(async () => {
  const seen = [await code(net.createServer().listen(Number(process.env.PORT) + 1, "127.0.0.1")), await code(net.createServer().listen(0, "127.0.0.1")),
    await code(net.connect(${at}, "127.0.0.1")), await code(net.connect(443, "1.1.1.1")), await code(dgram.createSocket("udp4").bind(Number(process.env.PORT)))];
  http.createServer(${page("seen.join()")}).listen(process.env.PORT, "127.0.0.1");
})();`);
    try {
      const text = await (await fetch(`http://127.0.0.1:${s.port}/`)).text();
      expect(text).toBe("EPERM,EPERM,EPERM,EPERM,EPERM");
      expect(hits).toBe(0);
    } finally {
      await s.stop();
      other.close();
    }
  }, 30_000);

  it("この Mac の外からつながる住所で待ち受けると、開く前でも、動いている間でも止め、理由を示す", async () => {
    await expect(
      boot(`require("node:http").createServer(${page()}).listen(process.env.PORT, "0.0.0.0")`),
    ).rejects.toThrow(/外からもつながる住所.*127\.0\.0\.1/);
    const s = await boot(CHAT);
    await fetch(`http://127.0.0.1:${s.port}/open`);
    expect((await s.over)?.reason).toMatch(/外からもつながる住所/);
    await expect(fetch(`http://127.0.0.1:${s.port}/`)).rejects.toThrow();
  }, 40_000);

  it("始まらないときは、理由と出力を返す", async () => {
    const why = async (js: string, readyMs?: number) => {
      const e = await boot(js, { readyMs }).catch((x) => x);
      expect(e).toBeInstanceOf(TryError);
      return e as TryError;
    };
    const [ended, silent, notPage] = await Promise.all([
      why(`console.error("設定がありません"); process.exit(2)`),
      why(`console.log("待っています"); setInterval(() => {}, 1000)`, 1_500),
      why(
        `require("node:http").createServer((q, r) => { r.statusCode = 404; r.end("x"); }).listen(process.env.PORT, "127.0.0.1")`,
      ),
    ]);
    expect(ended.message).toContain("終了コード 2");
    expect(ended.log).toContain("設定がありません");
    expect(silent.message).toMatch(/画面が返りませんでした.*PORT/);
    expect(silent.log).toContain("待っています");
    expect(notPage.message).toMatch(/HTML が返りませんでした（HTTP 404）/);
  }, 40_000);

  it("localhost（::1 のこともある）で待ち受けるもの、最初に別の場所へ移すものも開ける。ほかの住所へは移らない", async () => {
    const js = (to: string) => `require("node:http").createServer((q, r) => {
  if (q.url === "/") { r.writeHead(302, { location: "${to}" }); return r.end(); }
  r.setHeader("content-type", "text/html"); r.end("x"); }).listen(process.env.PORT, "::1")`;
    const s = await boot(js("/login"));
    expect(s.host).toBe("::1");
    await s.stop();
    await expect(boot(js("https://example.com/"))).rejects.toThrow(/HTML が返りませんでした/);
  }, 40_000);

  it("止めると、別のグループにして裏に回したものも残さない", async () => {
    const mark = `aidc-srv-${process.pid}-bg`;
    const s = await boot(`
require("node:child_process").spawn(process.execPath, ["-e", "process.chdir('/usr'); setInterval(()=>{},1000)", "${mark}"], { detached: true, stdio: "ignore" }).unref();
require("node:http").createServer(${page()}).listen(process.env.PORT, "127.0.0.1")`);
    expect(processes(mark)).toHaveLength(1);
    await s.stop();
    expect(await s.over).toBeUndefined();
    await until(() => processes(mark).length === 0);
  }, 30_000);

  it("AIDC が突然落ちても、サーバーは一緒に止まる", async () => {
    const mark = `aidc-srv-${process.pid}-dead`;
    const work = temp("srv-dead");
    const src = (f: string) => JSON.stringify(join(import.meta.dirname, "..", "src", f));
    const js = `const { runFenced } = await import(${src("fence.ts")});
void runFenced({ work: ${JSON.stringify(work)}, cwd: ${JSON.stringify(work)}, command: 'node -e "setInterval(()=>{},1000)" ${mark}', node: ${JSON.stringify(await node())} });`;
    const file = join(temp("srv-aidc"), "aidc.mts");
    writeFileSync(file, js);
    const aidc: ChildProcess = spawn(process.execPath, ["--experimental-transform-types", file], { stdio: "ignore" });
    try {
      await until(() => processes(mark).length > 0, 15_000);
      aidc.kill("SIGKILL");
      await until(() => processes(mark).length === 0);
    } finally {
      aidc.kill("SIGKILL");
    }
  }, 40_000);
});

describe("サーバー付きプレビュー：中継", () => {
  it("自分のページからの求めだけを通す", () => {
    const own = "127.0.0.1:5000";
    const ok = (h: Record<string, string>, ws = false) => fromOwnPage({ host: own, ...h }, own, ws);
    expect(ok({})).toBe(true);
    expect(ok({ "sec-fetch-site": "none" })).toBe(true);
    // helmet などの指定で Origin が null になる、自分のページからのフォームの送信
    expect(ok({ "sec-fetch-site": "same-origin", origin: "null" })).toBe(true);
    expect(ok({ "sec-fetch-site": "cross-site" })).toBe(false);
    // この Mac の別のポートのページは same-site になる
    expect(ok({ "sec-fetch-site": "same-site" })).toBe(false);
    expect(ok({ origin: "http://127.0.0.1:3000" })).toBe(false);
    expect(ok({ host: "example.com:5000" })).toBe(false);
    expect(ok({ origin: `http://${own}` }, true)).toBe(true);
    expect(ok({}, true)).toBe(false);
    expect(ok({ origin: "null" }, true)).toBe(false);
    expect(ok({ origin: "https://example.com" }, true)).toBe(false);
  });

  it("画面と WebSocket を1つの住所で渡し、ほかのサイトのページからの接続を断り、閉じると切る", async () => {
    const s = await boot(CHAT);
    const r = await relayTo(s);
    const own = `http://127.0.0.1:${r.port}`;
    try {
      const res = await fetch(`${own}/`);
      expect(await res.text()).toContain("前の記録:無い");
      expect(res.headers.get("permissions-policy")).toContain("camera=()");
      const post = await fetch(`${own}/post`, { method: "POST", body: "こんにちは" });
      expect(await post.text()).toBe("POSTこんにちは");
      expect(post.headers.getSetCookie()).toEqual(["a=1", "b=2"]);
      expect(await status(r.port, { host: `example.com:${r.port}` })).toBe(403);
      expect(await status(r.port, { origin: "https://example.com" })).toBe(403);
      expect(await status(r.port, { "sec-fetch-site": "same-site" })).toBe(403);
      const a = socket(r.port, own);
      const b = socket(r.port, own);
      expect(await Promise.all([a.opened, b.opened])).toEqual([true, true]);
      a.ws.send("hi");
      await until(() => b.got.length === 1);
      b.ws.send("yo");
      await until(() => a.got.length === 2);
      expect([a.got, b.got]).toEqual([
        ["hi", "yo"],
        ["hi", "yo"],
      ]);
      expect(await Promise.all([socket(r.port).opened, socket(r.port, "https://example.com").opened])).toEqual([
        false,
        false,
      ]);
      r.close();
      await until(() => a.closed() && b.closed());
      await expect(fetch(own)).rejects.toThrow();
    } finally {
      r.close();
      await s.stop();
    }
  }, 30_000);
});

describe("サーバー付きプレビュー：動かし方", () => {
  it("始めるコマンドを受け取り、できたものの場所は求めない", () => {
    expect(normalizeLaunch({ title: "チャット", folder: "app", server: " npm start ", output: "dist" })).toEqual({
      title: "チャット",
      folder: "app",
      command: "",
      output: ".",
      device: "pc",
      from: "manager",
      server: "npm start",
    });
    expect(normalizeLaunch({ title: "x", command: "npm run build", server: "npm start" }).command).toBe(
      "npm run build",
    );
    expect(() => normalizeLaunch({ title: "x", server: "a\nb" })).toThrow(/1行/);
    expect(() => normalizeLaunch({ title: "x", folder: "a.xcodeproj", kind: "ios", server: "x" })).toThrow(/server/);
  });

  it("成果から見分けるのは、サーバーの部品を使い、始めるコマンドがあるものだけ", () => {
    const at = (pkg: object) => {
      const root = temp("srv-find");
      writeFileSync(join(root, "package.json"), JSON.stringify({ name: "s", ...pkg }));
      return findLaunches(root);
    };
    const scripts = { start: "node server.js", build: "vite build" };
    expect(at({ scripts, dependencies: { ws: "8" }, devDependencies: { vite: "1" } }).launches).toMatchObject([
      { title: "s", server: "npm start", command: "npm run build", from: "found" },
    ]);
    const vite = at({ scripts: { start: "vite", build: "x" }, devDependencies: { vite: "1", express: "1" } });
    expect(vite.launches[0]).toMatchObject({ output: "dist" });
    expect(vite.launches[0]).not.toHaveProperty("server");
    expect(at({ dependencies: { express: "1" } }).note).toMatch(/サーバーが要る.*start/);
  });

  it("部長への返事は、2人で動くかを確かめていないことを伝える", () => {
    const l = normalizeLaunch({ title: "チャット", server: "npm start" });
    expect(launchCheckText(l)).toMatch(/サーバーが動いて最初の画面が返ること.*2人がつながって動くかは確認していません/);
    expect(launchCheckText(l)).not.toContain("ビルド");
  });
});

describe("サーバー付きプレビュー：プロジェクトで動かす", () => {
  const engines: Engine[] = [];
  afterEach(async () => {
    for (const e of engines.splice(0)) await e.stop();
  });

  function setup(js = CHAT) {
    const store = openStore(":memory:");
    const engine = new Engine({
      seed: "sample",
      store,
      agent: new TurnConnector({}),
      dataDir: temp("srv-data"),
      replayScenario: "t",
      manual: true,
    });
    engines.push(engine);
    const dept = queries.org(store.db).departments[0];
    const id = createProject(engine.ctx, {
      title: "チャット",
      body: "作る",
      goal: "話せる",
      completionApproval: false,
    });
    requestProject(engine.ctx, id, dept?.id, 1);
    const runId = queries.project(store.db, id)?.run?.id ?? "";
    const root = workspaceDir(engine.ctx, runId);
    mkdirSync(join(root, "app"), { recursive: true });
    writeFileSync(join(root, "app", "server.js"), js);
    const manager: Caller = { agentRunId: "a", employeeId: dept?.managerId ?? "", runId, role: "manager" };
    const add = (server = "node server.js") =>
      callToolAsync(engine.ctx, manager, "set_launch", {
        items: [{ title: "みんなのチャット", folder: "app", device: "pc", server }],
      });
    const session = () => tryInfo(engine.ctx, id).session;
    const run = async () => {
      startTry(engine.ctx, id, 0);
      await until(() => ["ready", "failed"].includes(session()?.state ?? ""), 30_000);
      return String(session()?.url);
    };
    return { store, engine, id, root, add, session, run };
  }
  const left = () => readdirSync(ownTmpDir()).filter((f) => f.startsWith(`aidc-try-${process.pid}-`));

  it("添えるときに実際に始めて確かめ、動かすと1つの住所で開け、終えると何も残さず、次も同じ住所で最初から始まる", async () => {
    const s = setup();
    const r = await s.add();
    expect(r.text).toContain("サーバーが動いて最初の画面が返ること");
    expect(left()).toEqual([]);
    const url = await s.run();
    expect(s.session()).toMatchObject({ state: "ready", crashed: false });
    const a = socket(Number(new URL(url).port), new URL(url).origin);
    expect(await a.opened).toBe(true);
    a.ws.send("hi");
    await until(() => a.got.length === 1);
    await endTry(s.engine.ctx, s.id);
    await until(a.closed);
    expect(left()).toEqual([]);
    // 成果の側には書かれていない
    expect(existsSync(join(s.root, "app", "log.txt"))).toBe(false);
    expect(await s.run()).toBe(url);
    expect(await (await fetch(url)).text()).toContain("前の記録:無い");
    await s.engine.stop();
    expect(left()).toEqual([]);
    await expect(fetch(url)).rejects.toThrow();
  }, 60_000);

  it("始まらない動かし方は、理由と出力を返し、記録しない", async () => {
    const s = setup(`console.error("部品がありません"); process.exit(1)`);
    const r = await s.add();
    expect(r.isError).toBe(true);
    expect(r.text).toContain("サーバーが止まりました");
    expect(r.text).toContain("部品がありません");
    expect(tryInfo(s.engine.ctx, s.id).launches).toEqual([]);
    writeFileSync(join(s.root, "app", "package.json"), JSON.stringify({ dependencies: { ws: "8" } }));
    expect((await s.add()).text).toContain("ライブラリ（node_modules）が入っていません");
    expect(left()).toEqual([]);
  }, 40_000);

  it("途中でサーバーが落ちると、理由と出力を残して片付け、出力を添えて部長に送れる", async () => {
    const s = setup();
    await s.add();
    const url = await s.run();
    await fetch(`${url}crash`).catch(() => {});
    await until(() => s.session()?.state === "failed");
    expect(s.session()).toMatchObject({ crashed: true, url: null });
    expect(s.session()?.error).toContain("終了コード 3");
    expect(s.session()?.log).toContain("部屋がありません");
    await until(() => left().length === 0);
    await expect(fetch(url)).rejects.toThrow();
    const last = () =>
      (s.store.db.prepare("SELECT body FROM messages ORDER BY rowid DESC LIMIT 1").get() as { body: string }).body;
    sendTryNote(s.engine.ctx, s.id, { text: "直してください" });
    expect(last()).not.toContain("部屋がありません");
    sendTryNote(s.engine.ctx, s.id, { text: "直してください", log: true });
    expect(last()).toContain("サーバーの出力の終わりの部分");
    expect(last()).toContain("部屋がありません");
    // もう一度始められる
    expect(await s.run()).toBe(url);
  }, 60_000);

  it("始めている途中で中止でき、触らないまま時間がたつと止まる", async () => {
    const s = setup(`setInterval(() => {}, 1000)`);
    s.store.db
      .prepare("UPDATE project_runs SET launches = ?")
      .run(JSON.stringify([normalizeLaunch({ title: "x", folder: "app", server: "node server.js" })]));
    startTry(s.engine.ctx, s.id, 0);
    await until(() => s.session()?.state === "starting");
    await endTry(s.engine.ctx, s.id);
    expect(s.session()).toBeNull();
    expect(left()).toEqual([]);

    const tmp = temp("srv-idle");
    writeFileSync(join(s.root, "app", "server.js"), CHAT);
    const t = new Tryouts({ tmp, onChange: () => {}, idleMs: 700 });
    const launch = normalizeLaunch({ title: "x", folder: "app", server: "node server.js" });
    t.start(s.store.db, { projectId: s.id, projectTitle: "x", source: s.root, launch });
    await until(() => t.session()?.state === "ready", 20_000);
    await until(() => !t.session() && readdirSync(tmp).length === 0);
    await t.stop();
  }, 60_000);

  /** スマホに中継する代わり。住所は、この Mac の中の番号のまま */
  const phone = (device = "iphone") => {
    const state = { closed: 0 };
    return {
      state,
      device,
      aidc: "http://phone.test",
      relay: {
        open: async (port: number) => ({
          url: `http://127.0.0.1:${port}/`,
          addresses: () => [],
          onClose: () => {},
          close: async () => {
            state.closed++;
          },
        }),
      },
      gate: { device: (c: string | undefined) => c, active: () => true },
      cookieOf: () => device,
    };
  };
  const talk = (url: string, key?: string) =>
    new Promise<{ say(t: string): void; heard: string[]; closed(): boolean }>((ok, ng) => {
      const ws = new WebSocket(`${url.replace(/^http/, "ws")}ws${key ? `?aidc-try=${key}` : ""}`, {
        headers: { origin: new URL(url).origin },
      } as never);
      const heard: string[] = [];
      let closed = false;
      ws.onmessage = (e) => heard.push(String(e.data));
      ws.onclose = () => {
        closed = true;
      };
      ws.onopen = () => ok({ say: (t) => ws.send(t), heard, closed: () => closed });
      ws.onerror = () => ng(new Error("つながりません"));
    });

  it("スマホ・タブレットからも始められ、PC と同じサーバーで互いの発言が届き、口だけを閉じても PC は続く", async () => {
    const s = setup();
    await s.add();
    startTry({ ...s.engine.ctx, device: "スマホ（iPhone）" }, s.id, 0);
    await until(() => s.session()?.state === "ready", 30_000);
    expect(s.session()?.by).toBe("スマホ（iPhone）");
    const o = phone();
    const at = await openTry(s.engine.ctx, s.id, o);
    expect(at.key).toMatch(/^[\w-]{30,}$/);
    const mac = await talk(String(s.session()?.url));
    const mobile = await talk(at.url, at.key);
    mac.say("a");
    await until(() => mobile.heard.includes("a"));
    mobile.say("b");
    await until(() => mac.heard.includes("b"));

    await s.engine.ctx.tryouts?.closeRemote();
    await until(() => mobile.closed());
    expect(mac.closed()).toBe(false);
    expect(s.session()?.state).toBe("ready");
    // 開き直せる
    const again = await openTry(s.engine.ctx, s.id, o);
    const back = await talk(again.url, again.key);
    await endTry(s.engine.ctx, s.id);
    await until(() => back.closed() && mac.closed());
    expect(o.state.closed).toBe(2);
    expect(left()).toEqual([]);
  }, 60_000);

  it("アプリがつながっている間は、触っていなくても上限まで動かし続け、切れると止める", async () => {
    const tmp = temp("srv-app");
    const s = setup();
    writeFileSync(join(s.root, "app", "server.js"), CHAT);
    const launch = normalizeLaunch({ title: "x", folder: "app", server: "node server.js" });
    const begin = async (appMs: number) => {
      const t = new Tryouts({ tmp, onChange: () => {}, idleMs: 400, appMs });
      t.start(s.store.db, { projectId: s.id, projectTitle: "x", source: s.root, launch });
      await until(() => t.session()?.state === "ready", 20_000);
      const at = await t.openRemote(s.id, phone());
      const to = new URL(String(at.app));
      const app = socket(Number(to.port), to.origin, `${to.pathname}/ws`);
      expect(await app.opened).toBe(true);
      return { t, app };
    };
    const long = await begin(60_000);
    long.app.ws.send("アプリから");
    await until(() => long.app.got.includes("アプリから"));
    await new Promise((ok) => setTimeout(ok, 1_500));
    expect(long.t.session()?.state).toBe("ready");
    long.app.ws.close();
    await until(() => !long.t.session());
    await long.t.stop();
    const short = await begin(800);
    await until(() => !short.t.session() && short.app.closed());
    await short.t.stop();
    await until(() => readdirSync(tmp).length === 0);
  }, 60_000);

  it("サーバーが落ちると、スマホに配る口も閉じる", async () => {
    const s = setup();
    await s.add();
    const url = await s.run();
    const o = phone();
    await openTry(s.engine.ctx, s.id, o);
    await fetch(`${url}crash`).catch(() => {});
    await until(() => s.session()?.crashed === true);
    await until(() => o.state.closed === 1);
    await expect(openTry(s.engine.ctx, s.id, o)).rejects.toThrow(/動かしていません/);
  }, 60_000);

  it("部長に、登録したスマホ・タブレットも入れることと、クッキーを使えないことを伝える", () => {
    const s = setup();
    const dept = queries.org(s.engine.ctx.db).departments[0];
    const text = managerSystem(s.engine.ctx.db, dept?.managerId ?? "", dept?.id ?? "").text;
    expect(text).toContain("CEOが登録したスマホ・タブレットは、AIDC を通して同じサーバーに入れます");
    expect(text).toContain("スマホ・タブレットのプレビューではクッキーを使えない");
    expect(text).toContain("開いたリンクの # の後ろの aidc= から受け取る");
    expect(text).toContain("Expo のアプリは、プロジェクトの「Expo に公開」で公開する");
  });
});

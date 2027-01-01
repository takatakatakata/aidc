import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  commandEnv,
  freePort,
  isLoopback,
  type Listener,
  type ProcessInfo,
  type ProcessSource,
  parseLsof,
  ServerWatch,
  splitAddress,
} from "../src/devenv.ts";

// 開発の環境（M15 段階A、Q117）：コマンドに渡す環境の値と、ローカルサーバーの見張り

describe("コマンドに渡す環境の値", () => {
  it("道具の一時ファイルを作業フォルダの .aidc-cache に置かせ、git には commit させない", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "aidc-env-"));
    const port = await freePort();
    const env = commandEnv(cwd, port);
    expect(env).toMatchObject({
      npm_config_cache: join(cwd, ".aidc-cache", "npm"),
      PNPM_HOME: join(cwd, ".aidc-cache", "pnpm"),
      PIP_CACHE_DIR: join(cwd, ".aidc-cache", "pip"),
      GEM_HOME: join(cwd, ".aidc-cache", "gem"),
      GOCACHE: join(cwd, ".aidc-cache", "go-build"),
      CARGO_HOME: join(cwd, ".aidc-cache", "cargo"),
      NODE_USE_ENV_PROXY: "1",
      PIP_USE_DEPRECATED: "legacy-certs",
      PORT: String(port),
    });
    expect(readFileSync(join(cwd, ".aidc-cache", ".gitignore"), "utf8")).toBe("*\n");
    expect(commandEnv(cwd).PORT).toBeUndefined();
  });
});

describe("待ち受けの読み取り", () => {
  it("lsof の出力から、プロセスと住所・ポートを読む", () => {
    const out = "p10\nf3\nn127.0.0.1:5173\np11\nf4\nn*:3000\nf5\nn[::1]:3001\n";
    expect(parseLsof(out)).toEqual([
      { pid: 10, names: ["127.0.0.1:5173"] },
      { pid: 11, names: ["*:3000", "[::1]:3001"] },
    ]);
    expect(splitAddress("[::1]:3001")).toEqual({ host: "::1", port: 3001 });
    expect(splitAddress("*:3000")).toEqual({ host: "*", port: 3000 });
    expect(splitAddress("x")).toBeUndefined();
    expect(["127.0.0.1", "::1", "localhost"].every(isLoopback)).toBe(true);
    expect(["*", "0.0.0.0", "192.168.0.3", "::"].some(isLoopback)).toBe(false);
  });
});

/** 試験用の OS：プロセスと待ち受けを書き換えて、止めたものを記録する */
function fakeOs(cwds: Record<number, string> = {}) {
  const os = {
    procs: [] as ProcessInfo[],
    listening: [] as Listener[],
    killed: [] as number[],
  };
  const source: ProcessSource = {
    processes: () => os.procs,
    listeners: () => os.listening,
    cwd: (pids) => new Map(pids.flatMap((p) => (cwds[p] ? [[p, cwds[p]] as [number, string]] : []))),
    kill: (pid) => {
      os.killed.push(pid);
      os.procs = os.procs.filter((p) => p.pid !== pid);
      os.listening = os.listening.filter((l) => l.pid !== pid);
    },
  };
  return { os, source };
}

describe("ローカルサーバーの見張り", () => {
  const T = 1_000_000;
  it("社員のプロセスのサーバーは 127.0.0.1 なら開けるポートにし、外からつながる住所なら止めて知らせる", () => {
    const { os, source } = fakeOs();
    const blocked: Listener[] = [];
    os.procs = [
      { pid: 100, ppid: 1, started: T },
      { pid: 101, ppid: 100, started: T + 5_000 },
      { pid: 102, ppid: 101, started: T + 6_000 },
      { pid: 103, ppid: 101, started: T + 7_000 },
      { pid: 500, ppid: 1, started: T - 60_000 },
    ];
    os.listening = [
      { pid: 102, host: "127.0.0.1", port: 5173 },
      { pid: 103, host: "*", port: 3000 },
      { pid: 500, host: "127.0.0.1", port: 8080 },
    ];
    const w = new ServerWatch({ rootPid: 100, cwd: "/w", onBlocked: (l) => blocked.push(l), source, startedAt: T });
    w.tick();
    expect(w.ports()).toEqual([5173]);
    expect(blocked).toEqual([{ pid: 103, host: "*", port: 3000 }]);
    expect(os.killed).toEqual([103]);
  });

  it("CEO が外で動くと決めたコマンドの本体だけは、外からつながる住所で待ち受けても止めない", () => {
    const { os, source } = fakeOs();
    const exe: Record<number, string> = { 101: "/A/Unity", 102: "/w/Unity" };
    source.exe = (pid) => exe[pid];
    os.procs = [
      { pid: 100, ppid: 1, started: T },
      { pid: 101, ppid: 100, started: T + 5_000 },
      { pid: 102, ppid: 100, started: T + 5_000 },
    ];
    os.listening = [
      { pid: 101, host: "*", port: 55505 },
      { pid: 102, host: "*", port: 3000 },
    ];
    const o = { rootPid: 100, cwd: "/w", onBlocked: () => {}, source, startedAt: T };
    const w = new ServerWatch({ ...o, allowed: ["/A/Unity"] });
    w.tick();
    expect(os.killed).toEqual([102]);
    // ブラウザで開けるポートには入れず、実行が終われば残りとして止める
    expect(w.ports()).toEqual([]);
    w.stop();
    expect(os.killed).toEqual([102, 101]);
  });

  it("親から外れたサーバーも、覚えたものと、実行の間に作業フォルダで始まったものは追い、終わったら止める", () => {
    const { os, source } = fakeOs({ 201: "/w/app", 300: "/other" });
    os.procs = [
      { pid: 100, ppid: 1, started: T },
      { pid: 150, ppid: 100, started: T + 1_000 },
    ];
    const w = new ServerWatch({ rootPid: 100, cwd: "/w", onBlocked: () => {}, source, startedAt: T });
    w.tick();
    // 150 は親（claude）が終わって外れた。201 は裏で動かしたまま親が先に終わった（1度も見ていない）
    os.procs = [
      { pid: 150, ppid: 1, started: T + 1_000 },
      { pid: 201, ppid: 1, started: T + 2_000 },
      { pid: 300, ppid: 1, started: T + 3_000 },
    ];
    os.listening = [
      { pid: 150, host: "127.0.0.1", port: 4000 },
      { pid: 201, host: "::1", port: 5173 },
      { pid: 300, host: "127.0.0.1", port: 9000 },
    ];
    w.tick();
    expect(w.ports().sort()).toEqual([4000, 5173]);
    w.stop();
    expect(os.killed.sort()).toEqual([150, 201]);
    expect(w.ports()).toEqual([]);
  });

  it("CEO がターミナルから同じフォルダで起動したサーバーは、実行の間に始まっても社員のものとして止めない", () => {
    // ターミナル 50 → シェル 150（どちらも実行より前から）。実行の間に、作業フォルダで npx expo start（200）と vite（300）を起動した。
    // 社員が裏で動かしたもの（400 → 401。親が終わって launchd の子になった）は追う。実行の間に始まったターミナル 60 の子 600 は追わない
    const { os, source } = fakeOs({
      50: "/",
      60: "/",
      150: "/w",
      200: "/w",
      300: "/w/app",
      400: "/w",
      401: "/w/app",
      600: "/w",
    });
    const blocked: Listener[] = [];
    os.procs = [
      { pid: 50, ppid: 1, started: T - 3_600_000 },
      { pid: 150, ppid: 50, started: T - 600_000 },
      { pid: 100, ppid: 1, started: T },
      { pid: 200, ppid: 150, started: T + 5_000 },
      { pid: 300, ppid: 150, started: T + 6_000 },
      { pid: 400, ppid: 1, started: T + 7_000 },
      { pid: 401, ppid: 400, started: T + 8_000 },
      { pid: 60, ppid: 1, started: T + 9_000 },
      { pid: 600, ppid: 60, started: T + 10_000 },
    ];
    os.listening = [
      { pid: 200, host: "*", port: 8081 },
      { pid: 300, host: "127.0.0.1", port: 5173 },
      { pid: 401, host: "127.0.0.1", port: 4000 },
      { pid: 600, host: "127.0.0.1", port: 3000 },
    ];
    const w = new ServerWatch({ rootPid: 100, cwd: "/w", onBlocked: (l) => blocked.push(l), source, startedAt: T });
    w.tick();
    expect(blocked).toEqual([]);
    expect(w.ports()).toEqual([4000]);
    w.stop();
    expect(os.killed).toEqual([401]);
  });

  it("同じフォルダで同時に動くほかの社員のサーバーは、自分のものとして止めない", () => {
    const { os, source } = fakeOs({ 101: "/w/app", 201: "/w/app" });
    const watch = (rootPid: number) =>
      new ServerWatch({ rootPid, cwd: "/w", onBlocked: () => {}, source, startedAt: T }).start(60_000);
    os.procs = [
      { pid: 100, ppid: 1, started: T },
      { pid: 200, ppid: 1, started: T },
    ];
    const [a, b] = [watch(100), watch(200)];
    os.procs.push({ pid: 101, ppid: 100, started: T + 1_000 }, { pid: 201, ppid: 200, started: T + 1_000 });
    os.listening = [
      { pid: 101, host: "127.0.0.1", port: 4000 },
      { pid: 201, host: "127.0.0.1", port: 5000 },
    ];
    a.tick();
    b.tick();
    expect([a.ports(), b.ports()]).toEqual([[4000], [5000]]);
    a.stop();
    expect(os.killed).toEqual([101]);
    b.stop();
    expect(os.killed).toEqual([101, 201]);
  });

  it("見張りの付かない社員の実行（Claude Code が通信の中継で待ち受ける）と、その子も、自分のものとして止めない", () => {
    const { os, source } = fakeOs({ 200: "/w", 201: "/w/app", 300: "/w" });
    os.procs = [
      { pid: 100, ppid: 1, started: T },
      { pid: 200, ppid: 1, started: T + 1_000 },
      { pid: 201, ppid: 200, started: T + 2_000 },
      { pid: 300, ppid: 1, started: T + 2_000 },
    ];
    os.listening = [
      { pid: 200, host: "127.0.0.1", port: 4000 },
      { pid: 201, host: "127.0.0.1", port: 5000 },
      { pid: 300, host: "127.0.0.1", port: 6000 },
    ];
    const done = ServerWatch.running(200);
    const w = new ServerWatch({ rootPid: 100, cwd: "/w", onBlocked: () => {}, source, startedAt: T });
    w.tick();
    expect(w.ports()).toEqual([6000]);
    w.stop();
    expect(os.killed).toEqual([300]);
    done();
  });

  it("ポートを指定して、この実行のサーバーだけを止められる", () => {
    const { os, source } = fakeOs();
    os.procs = [
      { pid: 100, ppid: 1, started: T },
      { pid: 101, ppid: 100, started: T + 1_000 },
      { pid: 500, ppid: 1, started: T - 60_000 },
    ];
    os.listening = [
      { pid: 101, host: "127.0.0.1", port: 8081 },
      { pid: 500, host: "127.0.0.1", port: 8080 },
    ];
    const w = new ServerWatch({ rootPid: 100, cwd: "/w", onBlocked: () => {}, source, startedAt: T });
    expect(w.stopPort(8080)).toBe(false);
    expect(w.stopPort(9999)).toBe(false);
    expect(os.killed).toEqual([]);
    expect(w.stopPort(8081)).toBe(true);
    expect(os.killed).toEqual([101]);
    expect(w.ports()).toEqual([]);
  });

  it("番号が別のプロセスに使い回されていれば止めない", () => {
    const { os, source } = fakeOs();
    os.procs = [
      { pid: 100, ppid: 1, started: T },
      { pid: 101, ppid: 100, started: T + 1_000 },
    ];
    const w = new ServerWatch({ rootPid: 100, cwd: "/w", onBlocked: () => {}, source, startedAt: T });
    w.tick();
    os.procs = [{ pid: 101, ppid: 1, started: T - 3_600_000 }];
    w.stop();
    expect(os.killed).toEqual([]);
  });
});

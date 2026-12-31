import { type ChildProcess, execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import { CLEAN_ENV, userPath } from "./mac-tools.ts";

// AIDC が自分でかけるサンドボックス（Q122。技術検証 spikes/m17/t1-fence.mjs）。社員のサンドボックスは Claude Code が付けるもので、
// CEO の操作で社員の成果を組み立てるときには使えないため、macOS の sandbox-exec を直接使う。
// 決まりは「すべて断り、要るものだけ許す」。許す側から書くと、番号の住所への通信や、ほかのアプリを通した抜け道が残る

export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

export const quote = (p: string) => {
  // 決まりの文に入れられない文字がある場所では動かさない（取り違えて緩めないため）
  if (/["\\\n\r]/.test(p)) throw new Error("動かす場所の名前に、使えない文字があります");
  return `"${p}"`;
};

/** OS の部品と、Homebrew の道具 */
const SYSTEM = `(literal "/") (literal "/var") (literal "/tmp") (literal "/etc") (subpath "/usr") (subpath "/bin")
  (subpath "/sbin") (subpath "/System") (subpath "/Library/Apple") (subpath "/opt/homebrew") (subpath "/private/etc")
  (subpath "/private/var/db/timezone") (subpath "/private/var/select") (subpath "/dev")`;

/** 上のフォルダ（自分は含まない） */
const ancestors = (p: string): string[] => {
  const up = dirname(p);
  return up === p ? [] : [up, ...ancestors(up)];
};

/**
 * サンドボックスの決まり。書けるのは work の中だけ、読めるのはそれと OS の部品・道具の置き場（readable）だけ。通信はすべて断る。
 * port があれば、その番号での待ち受けだけを許す（つなぎに行くことは、この Mac の中へもできない。Q122 (13)）。
 * 「localhost」と書いても 0.0.0.0 での待ち受けは止まらない（macOS のサンドボックスの限り）。try-server.ts が見張って止める
 */
export function fenceProfile(o: { work: string; readable: string[]; port?: number }): string {
  const work = quote(o.work);
  if (o.port !== undefined && !(Number.isInteger(o.port) && o.port > 0 && o.port < 65_536))
    throw new Error("待ち受けるポートの番号が正しくありません");
  // 場所をたどるため、上のフォルダは有ることだけを見せる
  const above = [...new Set([o.work, ...o.readable].flatMap(ancestors))].map((p) => `(literal ${quote(p)})`).join(" ");
  return `(version 1)
(deny default)
(allow process-fork)
(allow process-exec)
(allow process-info* (target same-sandbox))
(allow signal (target same-sandbox))
(allow sysctl-read)
(allow system-socket (socket-domain AF_UNIX))
(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo") (global-name "com.apple.system.logger"))
(allow ipc-posix-shm ipc-posix-sem)
(allow file-read-metadata ${above})
(allow file-read* ${SYSTEM}
  ${o.readable.map((p) => `(subpath ${quote(p)})`).join(" ")})
(allow file-read* file-write* (subpath ${work}))
(allow file-write* (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper"))
(allow file-ioctl (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper"))
(allow network* (local unix (subpath ${work})) (remote unix (subpath ${work})))
${o.port === undefined ? "" : `(allow network-bind network-inbound (local tcp "localhost:${o.port}"))\n`}`;
}

/** node のために読ませる場所。道具の置き場が広すぎる（ホームフォルダを含む）ときは、node と npm だけにする */
export function nodeReadable(node: string, home = homedir()): string[] {
  const bin = dirname(node);
  const prefix = dirname(bin);
  const r = relative(prefix, home);
  const wide = prefix === "/" || r === "" || (!r.startsWith("..") && !isAbsolute(r));
  return wide ? [node, join(prefix, "lib", "node_modules")] : [prefix];
}

let nodeAt: Promise<string | undefined> | undefined;

/**
 * この Mac の node の実体。Volta・nvm などの仲介役はホームフォルダの設定を読むため、サンドボックスの中では動かない。
 * サンドボックスの外で一度だけ実体の場所を聞き、サンドボックスの中ではそれを直接使う（動かすのは利用者の node だけで、社員のコードは動かさない）
 */
export function realNode(fresh = false): Promise<string | undefined> {
  if (!nodeAt || fresh)
    nodeAt = userPath(fresh).then(
      (PATH) =>
        new Promise((done) => {
          execFile(
            "/usr/bin/env",
            ["node", "-p", "process.execPath"],
            { cwd: homedir(), timeout: 10_000, env: { ...process.env, ...CLEAN_ENV, PATH } },
            (e, out) => {
              const p = out?.trim();
              if (e || !p || !existsSync(p)) nodeAt = undefined;
              done(!e && p && existsSync(p) ? realpathSync(p) : undefined);
            },
          );
        }),
    );
  return nodeAt;
}

export interface FencedResult {
  /** 終わりの番号。時間切れ・中止なら null */
  code: number | null;
  /** 出力の終わりの部分 */
  output: string;
  timedOut: boolean;
}

/**
 * AIDC が落ちたときに、動かしているものも止める仕掛け。AIDC が握る口（3番）が閉じたら、グループごと止める。
 * コマンドは文に混ぜず引数で渡し、口は引き継がせない
 */
const LIFELINE = '(/bin/cat <&3 >/dev/null 2>&1; kill -9 0) & exec 3<&-; exec /bin/sh -c "$1"';

/** 出力を残す量 */
const TAIL = 8_000;

/** サンドボックスの中でコマンドを動かす。環境の値は引き継がない。終わったら、残ったプロセスも止める */
export async function runFenced(o: {
  /** 書き込み先（実際の場所）。中に home と tmp を作る */
  work: string;
  cwd: string;
  command: string;
  node: string;
  /** 時間の上限（なければ、止めるまで動かす） */
  timeoutMs?: number;
  /** 待ち受けてよいポート（サーバーを動かすとき） */
  port?: number;
  env?: Record<string, string>;
  signal?: AbortSignal;
  onStart?(pid: number): void;
  /** 出力が増えるたびに、終わりの部分を渡す */
  onOutput?(tail: string): void;
}): Promise<FencedResult> {
  const home = join(o.work, "home");
  const tmp = join(o.work, "tmp");
  for (const d of [home, tmp]) mkdirSync(d, { recursive: true });
  const nodeBin = dirname(o.node);
  const profile = fenceProfile({ work: o.work, readable: nodeReadable(o.node), port: o.port });
  return new Promise((done, fail) => {
    const child: ChildProcess = spawn(SANDBOX_EXEC, ["-p", profile, "/bin/sh", "-c", LIFELINE, "sh", o.command], {
      cwd: o.cwd,
      detached: true,
      stdio: ["ignore", "pipe", "pipe", "pipe"],
      env: {
        PATH: [join(o.cwd, "node_modules", ".bin"), nodeBin, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
        HOME: home,
        TMPDIR: tmp,
        LANG: "ja_JP.UTF-8",
        CI: "1",
        NO_COLOR: "1",
        npm_config_update_notifier: "false",
        ...o.env,
      },
    });
    let output = "";
    let timedOut = false;
    const add = (d: Buffer) => {
      output = (output + d.toString("utf8")).slice(-TAIL);
      o.onOutput?.(output);
    };
    child.stdio[3]?.on("error", () => {});
    child.stdout?.on("data", add);
    child.stderr?.on("data", add);
    const kill = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        // すでに終わっている
      }
    };
    const timer =
      o.timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            timedOut = true;
            kill();
          }, o.timeoutMs);
    o.signal?.addEventListener("abort", kill, { once: true });
    if (o.signal?.aborted) kill();
    if (child.pid) o.onStart?.(child.pid);
    const end = (code: number | null) => {
      clearTimeout(timer);
      o.signal?.removeEventListener("abort", kill);
      kill();
      const r = { code: timedOut || o.signal?.aborted ? null : code, output: output.trim(), timedOut };
      void killInside(o.work).then(() => done(r));
    };
    child.on("error", (e) => {
      clearTimeout(timer);
      fail(e);
    });
    // 裏に残ったものが出力を握っていても待たないよう、close ではなく exit で終わりとする
    child.on("exit", (code) => setTimeout(() => end(code), 50));
  });
}

/** その場所を作業フォルダにしているプロセスを止める（組み立てが裏に残したもの。親から外れても場所で見分けられる） */
export async function killInside(dir: string) {
  const out = await new Promise<string>((done) =>
    execFile(
      "/usr/sbin/lsof",
      ["-a", "-d", "cwd", "-u", String(process.getuid?.() ?? ""), "-Fpn"],
      { timeout: 10_000, maxBuffer: 10_000_000 },
      // 見えないプロセスがあると失敗の番号で終わるが、出力は使える
      (_e, text) => done(text ?? ""),
    ),
  );
  let pid = 0;
  for (const line of out.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid && pid !== process.pid) {
      const at = line.slice(1);
      if (at !== dir && !at.startsWith(`${dir}/`)) continue;
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // すでに終わっている
      }
    }
  }
}

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { isAbsolute, join, relative } from "node:path";

// 開発の環境（M15 段階A、要件 Q117）：社員のコマンドに渡す環境の値と、ローカルサーバーの見張り。
// コマンドは sandbox の中で動き、作業フォルダの外へは書けない。ライブラリの道具の一時ファイル（キャッシュ）は
// 既定ではホームフォルダに置かれ書けずに失敗するため、作業フォルダの .aidc-cache に向ける（技術検証 spikes/m15）

/** 道具の一時ファイルを置く場所（作業フォルダからの相対）。資料室・成果物の写し・バックアップには含めない */
export const CACHE_DIR = ".aidc-cache";

/**
 * CEO が入れた Playwright の MCP を、社員が使うときの設定（Playwright の公式の変数。技術検証 M27 t6）。
 * 窓を出さない（既定では CEO の画面に窓が開く）。プロフィールを残さない（同じフォルダで2人目が使うと失敗するため）。
 * 画像などは、Git に入らない置き場に出す
 */
export const playwrightEnv = (cwd: string): Record<string, string> => ({
  PLAYWRIGHT_MCP_HEADLESS: "true",
  PLAYWRIGHT_MCP_ISOLATED: "true",
  PLAYWRIGHT_MCP_OUTPUT_DIR: join(cwd, CACHE_DIR, "playwright"),
});

/**
 * コマンドに渡す環境の値。キャッシュを作業フォルダの中に置かせ、sandbox の中継（HTTPS_PROXY）を通るようにする。
 * - pip：macOS の証明書の確認が sandbox の中で使えないため、Python 同梱の証明書で確かめる（legacy-certs）
 * - Node.js の fetch と corepack：中継の環境の値を読ませる（NODE_USE_ENV_PROXY）
 * - gem：入れる先を作業フォルダに向ける（ホームフォルダの .gem に書けないため）
 * - Expo：設定の置き場をホームフォルダの .expo から移し、Expo への通信（版の確かめ・利用の統計）を止める（Q119）
 * 作業フォルダが git のリポジトリでも .aidc-cache を commit しないよう、中に「すべて無視」の .gitignore を置く
 */
export function commandEnv(cwd: string, port?: number): Record<string, string> {
  const c = join(cwd, CACHE_DIR);
  try {
    mkdirSync(c, { recursive: true });
    const ignore = join(c, ".gitignore");
    if (!existsSync(ignore)) writeFileSync(ignore, "*\n");
  } catch {
    // 作れなくても、道具がそれぞれ作る
  }
  return {
    npm_config_cache: join(c, "npm"),
    // pnpm の置き場。npm_config_store_dir で渡すと、npm が「知らない設定」と毎回知らせる
    PNPM_HOME: join(c, "pnpm"),
    npm_config_update_notifier: "false",
    YARN_CACHE_FOLDER: join(c, "yarn"),
    YARN_GLOBAL_FOLDER: join(c, "yarn-global"),
    YARN_ENABLE_TELEMETRY: "0",
    BUN_INSTALL_CACHE_DIR: join(c, "bun"),
    COREPACK_HOME: join(c, "corepack"),
    COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
    NODE_USE_ENV_PROXY: "1",
    PIP_CACHE_DIR: join(c, "pip"),
    PIP_USE_DEPRECATED: "legacy-certs",
    PIP_DISABLE_PIP_VERSION_CHECK: "1",
    UV_CACHE_DIR: join(c, "uv"),
    POETRY_CACHE_DIR: join(c, "poetry"),
    GEM_HOME: join(c, "gem"),
    GEM_SPEC_CACHE: join(c, "gem-specs"),
    BUNDLE_USER_HOME: join(c, "bundle"),
    GOPATH: join(c, "go"),
    GOMODCACHE: join(c, "go", "pkg", "mod"),
    GOCACHE: join(c, "go-build"),
    GOTELEMETRY: "off",
    CARGO_HOME: join(c, "cargo"),
    GRADLE_USER_HOME: join(c, "gradle"),
    __UNSAFE_EXPO_HOME_DIRECTORY: join(c, "expo"),
    EXPO_OFFLINE: "1",
    EXPO_NO_TELEMETRY: "1",
    MAVEN_OPTS: `-Dmaven.repo.local=${join(c, "m2")}`,
    ...(port && { PORT: String(port) }),
  };
}

/** いま空いているポート（社員のサーバーに使わせる。社員ごとに別にして、並んで動く社員とぶつからないようにする） */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const a = s.address();
      const port = typeof a === "object" && a ? a.port : 0;
      s.close(() => resolve(port));
    });
  });
}

/** 待ち受けているソケット */
export interface Listener {
  pid: number;
  host: string;
  port: number;
}

export interface ProcessInfo {
  pid: number;
  ppid: number;
  /** 始まった時刻（ミリ秒）。番号が別のプロセスに使い回されたかを見分ける */
  started: number;
}

/** OS から、プロセスの一覧・待ち受け・作業フォルダを読む（試験では差し替える） */
export interface ProcessSource {
  processes(): ProcessInfo[];
  listeners(): Listener[];
  cwd(pids: number[]): Map<number, string>;
  /** 実行ファイルの実際の場所（名前は動かす側が偽れるため、OS が読み込んだファイルで見る） */
  exe?(pid: number): string | undefined;
  kill(pid: number, signal: NodeJS.Signals): void;
}

const run = (cmd: string, args: string[]) => {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", timeout: 5_000, stdio: ["ignore", "pipe", "ignore"] });
  } catch (e) {
    // lsof は見つからないものがあると 1 で終わるが、見つかった分は出力する
    return (e as { stdout?: string }).stdout ?? "";
  }
};

/** lsof の -F の出力（p<pid> の行に続けて n<名前> の行）を読む */
export function parseLsof(out: string): { pid: number; names: string[] }[] {
  const list: { pid: number; names: string[] }[] = [];
  for (const line of out.split("\n")) {
    if (line.startsWith("p")) list.push({ pid: Number(line.slice(1)), names: [] });
    else if (line.startsWith("n")) list.at(-1)?.names.push(line.slice(1));
  }
  return list;
}

/** 「127.0.0.1:3000」「*:3000」「[::1]:3000」を住所とポートに分ける */
export function splitAddress(name: string): { host: string; port: number } | undefined {
  const i = name.lastIndexOf(":");
  if (i < 0) return undefined;
  const port = Number(name.slice(i + 1));
  if (!Number.isInteger(port)) return undefined;
  return { host: name.slice(0, i).replace(/^\[|\]$/g, ""), port };
}

/** この Mac の中だけの住所か（外の端末からはつながらない） */
export const isLoopback = (host: string) => host === "127.0.0.1" || host === "::1" || host === "localhost";

export const osProcesses: ProcessSource = {
  processes() {
    return run("ps", ["-axo", "pid=,ppid=,lstart="])
      .split("\n")
      .flatMap((line) => {
        const m = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
        if (!m) return [];
        const started = Date.parse(m[3] ?? "");
        return [{ pid: Number(m[1]), ppid: Number(m[2]), started: Number.isNaN(started) ? 0 : started }];
      });
  },
  listeners() {
    return parseLsof(run("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpn"])).flatMap((p) =>
      p.names.flatMap((n) => {
        const a = splitAddress(n);
        return a ? [{ pid: p.pid, ...a }] : [];
      }),
    );
  },
  cwd(pids) {
    const map = new Map<number, string>();
    if (!pids.length) return map;
    for (const p of parseLsof(run("lsof", ["-a", "-d", "cwd", "-p", pids.join(","), "-Fpn"]))) {
      if (p.names[0]) map.set(p.pid, p.names[0]);
    }
    return map;
  },
  exe: (pid) => parseLsof(run("lsof", ["-a", "-d", "txt", "-p", String(pid), "-Fpn"]))[0]?.names[0],
  kill(pid, signal) {
    try {
      process.kill(pid, signal);
    } catch {
      // すでに終わっている
    }
  },
};

const inside = (dir: string, p: string) => {
  const r = relative(dir, p);
  return r === "" || (!r.startsWith("..") && !isAbsolute(r));
};

/**
 * 社員の作業で動いているサーバーの見張り（Q117）。
 * - 社員の実行（claude のプロセス）から生まれたプロセスと、実行の間に作業フォルダで始まったプロセスを、その実行のものとみなす
 *   （裏で動かしたサーバーは親が終わると親から外れるため、作業フォルダと始まった時刻でも見分ける）。
 *   このとき、親をたどった先まですべてが実行の間に作業フォルダで始まったものに限る。CEO がターミナルから同じフォルダで
 *   起動したもの（実行より前からあるシェルやターミナルにたどり着く）を、社員のものとして止めないため
 *   同じフォルダで動いているほかの社員の実行と、そこから生まれたプロセスは除く
 * - この Mac の外からつながる住所（0.0.0.0 など）で待ち受けたものは止める（sandbox ではこれを止められないため）。
 *   ただし、CEO がサンドボックスの外で動くと決めたコマンドの本体は止めない（Q136 (7)。Unity は、起動すると必ず
 *   こうした待ち受けを開き、閉じる設定がない）
 * - 実行が終わったら、その実行のプロセスをすべて止める
 */
export class ServerWatch {
  private readonly mine = new Map<number, number>();
  private readonly loopbackPorts = new Set<number>();
  /** 止めない実行ファイルか（番号と始まった時刻ごと。毎秒調べ直さないため） */
  private readonly known = new Map<string, boolean>();
  private timer?: NodeJS.Timeout;
  private readonly since: number;
  /** いま見張っているもの（同じフォルダで同時に動くほかの社員のサーバーを、自分のものと取り違えないため） */
  private static readonly active = new Set<ServerWatch>();
  /** いま動いている社員の実行（見張りの付かないものも含む）。Claude Code 自身も、sandbox の通信の中継で待ち受けるため */
  private static readonly runs = new Map<number, number>();

  /** 社員の実行が始まったことを知らせる。終わったら返した関数を呼ぶ */
  static running(pid: number): () => void {
    const { runs } = ServerWatch;
    runs.set(pid, (runs.get(pid) ?? 0) + 1);
    return () => {
      const n = (runs.get(pid) ?? 0) - 1;
      if (n > 0) runs.set(pid, n);
      else runs.delete(pid);
    };
  }

  constructor(
    private readonly o: {
      rootPid: number;
      cwd: string;
      onBlocked(l: Listener): void;
      source?: ProcessSource;
      /** 実行が始まった時刻（ミリ秒）。ps の時刻は秒単位のため、1秒前からを対象にする */
      startedAt?: number;
      /** 外からつながる住所で待ち受けても止めない実行ファイル（実際の場所） */
      allowed?: readonly string[];
      /** rootPid そのものも見張る（社員の実行では、Claude Code 自身の待ち受けを除くため見ない） */
      ownRoot?: boolean;
    },
  ) {
    this.since = (o.startedAt ?? Date.now()) - 1_000;
  }

  private get src() {
    return this.o.source ?? osProcesses;
  }

  /** ほかの社員の実行から生まれたプロセスか（覚えているものか、親をたどるとその実行に着くもの） */
  private others(pid: number, byPid: Map<number, ProcessInfo>): boolean {
    const rest = [...ServerWatch.active].filter((w) => w !== this);
    for (let q = byPid.get(pid), n = 0; q && n < 64; q = byPid.get(q.ppid), n++) {
      const { pid: id, started } = q;
      if (id !== this.o.rootPid && ServerWatch.runs.has(id)) return true;
      if (rest.some((w) => w.o.rootPid === id || w.mine.get(id) === started)) return true;
      if (q.ppid <= 1) break;
    }
    return false;
  }

  /** 親から外れたプロセスの、launchd の子までの並び（どれかが実行より前からあれば undefined） */
  private orphanChain(pid: number, byPid: Map<number, ProcessInfo>): number[] | undefined {
    const chain: number[] = [];
    for (let q = byPid.get(pid), n = 0; q && n < 64; q = byPid.get(q.ppid), n++) {
      if (q.started < this.since) return undefined;
      chain.push(q.pid);
      if (q.ppid <= 1) return chain;
    }
    return undefined;
  }

  start(intervalMs = 1_000) {
    ServerWatch.active.add(this);
    this.tick();
    this.timer = setInterval(() => this.tick(), intervalMs);
    this.timer.unref();
    return this;
  }

  /** この実行のサーバーが待ち受けているこの Mac の中だけのポート（ブラウザでの確認で開いてよいもの） */
  ports(): number[] {
    return [...this.loopbackPorts];
  }

  /** この実行のサーバーのうち、そのポートで待ち受けているものを止める（止めたら true） */
  stopPort(port: number): boolean {
    this.tick();
    if (!this.loopbackPorts.has(port)) return false;
    const pids = new Set(
      this.src
        .listeners()
        .filter((l) => l.port === port && l.pid !== this.o.rootPid && this.mine.has(l.pid))
        .map((l) => l.pid),
    );
    for (const pid of pids) this.src.kill(pid, "SIGKILL");
    this.loopbackPorts.delete(port);
    return pids.size > 0;
  }

  tick() {
    const procs = this.src.processes();
    const byPid = new Map(procs.map((p) => [p.pid, p]));
    // 生まれたプロセスを覚える（親が終わって親から外れても、覚えたものは追い続ける）
    for (const p of procs) {
      if (this.mine.has(p.pid) && this.mine.get(p.pid) !== p.started) this.mine.delete(p.pid);
      if (this.mine.has(p.pid) || p.started < this.since) continue;
      for (let q: ProcessInfo | undefined = p, n = 0; q && n < 64; q = byPid.get(q.ppid), n++) {
        if (q.pid === this.o.rootPid || (q.pid !== p.pid && this.mine.get(q.pid) === q.started)) {
          this.mine.set(p.pid, p.started);
          break;
        }
        if (q.ppid <= 1) break;
      }
    }
    const listeners = this.src.listeners();
    // 親から外れたプロセスは、作業フォルダと始まった時刻で見分ける。親をたどった先（launchd の子）まで、
    // すべてが実行の間に始まり、作業フォルダの中にあるものだけ（ターミナルから起動したものは、前からあるシェルに着く）
    const chains = new Map<number, number[]>();
    for (const pid of new Set(listeners.map((l) => l.pid))) {
      if (this.mine.has(pid) || pid === process.pid || this.others(pid, byPid)) continue;
      const chain = this.orphanChain(pid, byPid);
      if (chain) chains.set(pid, chain);
    }
    const dirs = this.src.cwd([...new Set([...chains.values()].flat())]);
    for (const [pid, chain] of chains) {
      if (chain.every((id) => inside(this.o.cwd, dirs.get(id) ?? "/")))
        this.mine.set(pid, byPid.get(pid)?.started ?? 0);
    }
    this.loopbackPorts.clear();
    for (const l of listeners) {
      if (!this.mine.has(l.pid) || (l.pid === this.o.rootPid && !this.o.ownRoot)) continue;
      if (isLoopback(l.host)) {
        this.loopbackPorts.add(l.port);
      } else if (!this.isAllowed(l.pid)) {
        this.src.kill(l.pid, "SIGKILL");
        this.mine.delete(l.pid);
        this.o.onBlocked(l);
      }
    }
  }

  private isAllowed(pid: number): boolean {
    const { allowed } = this.o;
    if (!allowed?.length) return false;
    const key = `${pid}:${this.mine.get(pid)}`;
    let ok = this.known.get(key);
    if (ok === undefined) {
      ok = allowed.includes(this.src.exe?.(pid) ?? "");
      this.known.set(key, ok);
    }
    return ok;
  }

  /** 見張りをやめ、この実行のプロセスで残っているものを止める（番号が使い回されたものは止めない） */
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    ServerWatch.active.delete(this);
    try {
      this.tick();
    } catch {
      // 読めなくても、覚えているものは止める
    }
    const alive = new Map(this.src.processes().map((p) => [p.pid, p.started]));
    for (const [pid, started] of this.mine) {
      if (pid !== this.o.rootPid && alive.get(pid) === started) this.src.kill(pid, "SIGKILL");
    }
    this.mine.clear();
    this.loopbackPorts.clear();
  }
}

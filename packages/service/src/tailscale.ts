import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { TryRelay } from "@aidc/engine";
import type { MobileStatus } from "@aidc/shared";

// スマホからの接続（要件「スマホからの操作」、方式A）。自分のPCの Tailscale の tailscale serve で、
// 127.0.0.1 で待ち受ける実行サービスを、tailnet の中だけに HTTPS で中継する（インターネットには公開しない）。
// Tailscale のアカウントとログインは利用者が行い、AIDC はその状態を読むことと中継の設定だけを行う。

const CANDIDATES = [
  "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
  "/opt/homebrew/bin/tailscale",
  "/usr/local/bin/tailscale",
  "/usr/bin/tailscale",
];

/** tailscale のコマンドを探す（AIDC_TAILSCALE で指定できる） */
export function findTailscale(env = process.env): string | undefined {
  if (env.AIDC_TAILSCALE) return existsSync(env.AIDC_TAILSCALE) ? env.AIDC_TAILSCALE : undefined;
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    const p = dir && join(dir, "tailscale");
    if (p && existsSync(p)) return p;
  }
  return CANDIDATES.find((p) => existsSync(p));
}

// Tailscale のアプリ本体（/Applications/Tailscale.app/Contents/MacOS/Tailscale）は、端末（TERM）なしで呼ぶと
// コマンドではなくアプリとして起動しようとして失敗する。Finder から開いたインストール版には TERM がないため、
// TAILSCALE_BE_CLI=1 でコマンドとして動かす
const exec = (cmd: string, args: string[], timeout = 15_000) =>
  new Promise<string>((ok, ng) =>
    execFile(
      cmd,
      args,
      { timeout, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, TAILSCALE_BE_CLI: "1" } },
      (err, stdout, stderr) => (err ? ng(new Error(String(stderr || err.message).trim())) : ok(stdout)),
    ),
  );

/** tailscale serve の設定から、その名前の 443 の「/」の中継先を読む */
export function proxyOf(serveJson: unknown, host: string): string | undefined {
  const web = (serveJson as { Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }> })?.Web;
  return web?.[`${host}:443`]?.Handlers?.["/"]?.Proxy;
}

export interface Tailscale {
  /** いまの状態（PCの設定 › スマホからの操作に出す）。served は中継先がこの実行サービスか */
  status(port: number): Promise<MobileStatus>;
  /** この実行サービスへの中継を設定する（ほかの用途で 443 を使っていれば断る） */
  serve(port: number, ownedBefore: boolean): Promise<MobileStatus>;
  /** この実行サービスへの中継をやめる（ほかの用途の中継には触れない） */
  unserve(port: number): Promise<MobileStatus>;
  /** 動かしてみる（Q122）のアプリを、開いている間だけ別のポートに中継する */
  tryRelay: TryRelay;
  /** そのアプリを AIDC の画面の枠で開いてよい住所（画面の守りの指定に書く） */
  tryOrigins(host: string): string[];
}

/** 動かしてみるのアプリを中継するポートの候補。ほかの用途で使っていないものを使う */
export const TRY_PORTS = [8443, 8444, 8445, 8446];

/** tailscale serve の設定から、使っているポートを読む（前で動かしているものも含む） */
export function usedPorts(serveJson: unknown): Set<number> {
  type Conf = { TCP?: Record<string, unknown>; Foreground?: Record<string, Conf> };
  const conf = (serveJson ?? {}) as Conf;
  return new Set([conf, ...Object.values(conf.Foreground ?? {})].flatMap((c) => Object.keys(c.TCP ?? {}).map(Number)));
}

// AIDC が落ちても中継を残さないための見張り。AIDC とつながる入力（3番）が閉じたら、中継を止める
const WATCHED = `exec 3<&0
"$0" "$@" </dev/null 3<&- &
p=$!
( while read -r _ <&3; do :; done; kill "$p" 2>/dev/null ) &
wait "$p"
code=$?
kill $! 2>/dev/null
exit $code`;

/** 前で動かす tailscale serve。設定としては残らず、止めると消える */
async function relayTo(cli: string, localPort: number) {
  const json = async (args: string[]) => JSON.parse((await exec(cli, args)) || "{}") as unknown;
  const s = (await json(["status", "--json"])) as {
    BackendState?: string;
    Self?: { DNSName?: string };
    Peer?: Record<string, { TailscaleIPs?: string[] }>;
  };
  const host = (s.Self?.DNSName ?? "").replace(/\.$/, "");
  if (s.BackendState !== "Running" || !host) throw new Error("Tailscale が動いていません");
  const used = usedPorts(await json(["serve", "status", "--json"]));
  const port = TRY_PORTS.find((p) => !used.has(p));
  if (!port) throw new Error(`Tailscale の中継のポート（${TRY_PORTS.join("・")}）がすべて使われています`);
  const proc = spawn("/bin/sh", ["-c", WATCHED, cli, "serve", `--https=${port}`, `http://127.0.0.1:${localPort}`], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, TAILSCALE_BE_CLI: "1" },
  });
  proc.stdin.on("error", () => {});
  let closed = false;
  const listeners: (() => void)[] = [];
  const gone = new Promise<void>((ok) =>
    proc.once("close", () => {
      closed = true;
      for (const l of listeners) l();
      ok();
    }),
  );
  let out = "";
  const ready = new Promise<void>((ok, ng) => {
    const read = (d: Buffer) => {
      out = (out + d).slice(-2000);
      if (out.includes(`:${port}`) && /proxy/.test(out)) ok();
    };
    proc.stdout.on("data", read);
    proc.stderr.on("data", read);
    proc.once("error", ng);
    void gone.then(() => ng(new Error(out.trim() || "Tailscale の中継が終わりました")));
    setTimeout(() => ng(new Error("Tailscale の中継を始められませんでした")), 20_000).unref();
  });
  const close = async () => {
    proc.stdin.end();
    await Promise.race([gone, new Promise((ok) => setTimeout(ok, 3000).unref())]);
    if (!closed) proc.kill("SIGKILL");
  };
  try {
    await ready;
  } catch (e) {
    await close();
    throw e;
  }
  const peers = Object.values(s.Peer ?? {}).map((p) => p.TailscaleIPs ?? []);
  return {
    url: `https://${host}:${port}/`,
    addresses: (ip: string) => peers.find((ips) => ips.includes(ip)) ?? [],
    onClose: (fn: () => void) => {
      if (closed) fn();
      else listeners.push(fn);
    },
    close,
  };
}

export function tailscale(cli = findTailscale()): Tailscale {
  const status = async (port: number): Promise<MobileStatus> => {
    if (!cli) return { tailscale: "missing", host: null, https: false, served: false, url: null };
    let s: { BackendState?: string; Self?: { DNSName?: string; Online?: boolean }; CertDomains?: string[] | null };
    try {
      s = JSON.parse(await exec(cli, ["status", "--json"]));
    } catch {
      return { tailscale: "stopped", host: null, https: false, served: false, url: null };
    }
    const host = (s.Self?.DNSName ?? "").replace(/\.$/, "") || null;
    if (s.BackendState !== "Running" || !host)
      return { tailscale: "stopped", host, https: false, served: false, url: null };
    const https = Boolean(s.CertDomains?.includes(host));
    let proxy: string | undefined;
    try {
      proxy = proxyOf(JSON.parse((await exec(cli, ["serve", "status", "--json"])) || "{}"), host);
    } catch {
      proxy = undefined;
    }
    const served = proxy === `http://127.0.0.1:${port}`;
    return {
      tailscale: "running",
      host,
      https,
      served,
      url: `https://${host}/`,
      ...(proxy && !served ? { otherProxy: proxy } : {}),
    };
  };
  return {
    status,
    tryRelay: {
      open: (port) => {
        if (!cli) return Promise.reject(new Error("Tailscale が入っていません"));
        return relayTo(cli, port);
      },
    },
    tryOrigins: (host) => TRY_PORTS.map((p) => `https://${host}:${p}`),
    async serve(port, ownedBefore) {
      const s = await status(port);
      if (s.tailscale !== "running" || !cli) return s;
      if (!s.https) return { ...s, problem: "Tailscale の管理画面で HTTPS 証明書を有効にしてください" };
      if (s.served) return s;
      // ほかの用途の中継を上書きしない（以前に AIDC が設定したものなら、起動ごとに変わる待ち受けの番号に合わせ直す）
      if (s.otherProxy && !(ownedBefore && /^http:\/\/127\.0\.0\.1:\d+$/.test(s.otherProxy)))
        return { ...s, problem: `Tailscale の中継（HTTPS）がほかの用途で使われています（${s.otherProxy}）` };
      try {
        await exec(cli, ["serve", "--bg", "--https=443", `http://127.0.0.1:${port}`], 60_000);
      } catch (e) {
        return { ...s, problem: `Tailscale の中継を設定できませんでした：${(e as Error).message}` };
      }
      return status(port);
    },
    async unserve(port) {
      const s = await status(port);
      if (!s.served || !cli) return s;
      try {
        await exec(cli, ["serve", "--https=443", "off"], 30_000);
      } catch (e) {
        return { ...s, problem: `Tailscale の中継をやめられませんでした：${(e as Error).message}` };
      }
      return status(port);
    },
  };
}

/**
 * 試験用（e2e）：Tailscale の代わりに、このPCの aidc-phone.localhost をスマホからの接続先にする。
 * ブラウザーは *.localhost を 127.0.0.1 につなぐため、同じPCのブラウザーをスマホに見立てられる。
 * http のため本人確認（パスキー）は通らない（単体試験と実機で確かめる）
 */
export function fakeTailscale(): Tailscale {
  let served = false;
  const status = async (port: number): Promise<MobileStatus> => {
    const host = `aidc-phone.localhost:${port}`;
    return { tailscale: "running", host, https: true, served, url: `http://${host}/` };
  };
  return {
    status,
    tryRelay: {
      open: async (port) => ({
        url: `http://aidc-phone.localhost:${port}/`,
        addresses: () => [],
        onClose: () => {},
        close: async () => {},
      }),
    },
    tryOrigins: () => ["http://aidc-phone.localhost:*"],
    async serve(port) {
      served = true;
      return status(port);
    },
    async unserve(port) {
      served = false;
      return status(port);
    },
  };
}

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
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

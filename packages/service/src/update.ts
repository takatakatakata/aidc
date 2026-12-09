// 新しい版のお知らせ（要件定義書 Q011・開発計画 M10）。起動したときと1日に1回、GitHub の最新リリースの版番号だけを確かめる。
// 送るのは決まった問い合わせだけで、利用者の情報は送らない。設定 › 実行管理の「新しい版を確かめる」で止められる
import { compareVersions, type UpdateInfo } from "@aidc/shared";

export const RELEASES_PAGE = "https://github.com/takatakatakata/aidc/releases/latest";
const RELEASES_API = "https://api.github.com/repos/takatakatakata/aidc/releases/latest";

/** 最新リリースの版番号とページ。分からなければ undefined */
export type LatestRelease = () => Promise<{ version: string; url: string } | undefined>;

export const githubLatest: LatestRelease = async () => {
  const res = await fetch(RELEASES_API, {
    headers: { accept: "application/vnd.github+json", "user-agent": "AIDC" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) return undefined;
  const body = (await res.json()) as { tag_name?: unknown; html_url?: unknown };
  if (typeof body.tag_name !== "string" || !/^v?\d+\.\d+/.test(body.tag_name)) return undefined;
  const url =
    typeof body.html_url === "string" && body.html_url.startsWith("https://github.com/takatakatakata/aidc/")
      ? body.html_url
      : RELEASES_PAGE;
  return { version: body.tag_name.replace(/^v/, ""), url };
};

/** 試験用：決まった版を最新として返す */
export const fixedLatest =
  (version: string): LatestRelease =>
  async () => ({ version, url: RELEASES_PAGE });

const HOUR_MS = 60 * 60_000;

export interface UpdateCheck {
  /** 新しい版があればその情報（確かめるのを止めていれば null） */
  current(): UpdateInfo | null;
  /** 確かめる（直近1時間に確かめていれば何もしない） */
  check(): Promise<void>;
  stop(): void;
}

export function startUpdateCheck(opts: {
  appVersion: string;
  latest: LatestRelease;
  enabled(): boolean;
  /** お知らせが変わったとき */
  onChange(): void;
  intervalMs?: number;
}): UpdateCheck {
  let found: UpdateInfo | null = null;
  let lastAttempt = 0;
  const check = async () => {
    if (!opts.enabled() || Date.now() - lastAttempt < HOUR_MS) return;
    lastAttempt = Date.now();
    try {
      const r = await opts.latest();
      if (!r) return;
      const next =
        compareVersions(r.version, opts.appVersion) > 0
          ? { current: opts.appVersion, latest: r.version, url: r.url, checkedAt: new Date().toISOString() }
          : null;
      const changed = next?.latest !== found?.latest;
      found = next;
      if (changed) opts.onChange();
    } catch {
      // つながらないときは、次の機会に確かめる
    }
  };
  void check();
  const timer = setInterval(() => void check(), opts.intervalMs ?? 24 * HOUR_MS);
  timer.unref();
  return {
    current: () => (opts.enabled() ? found : null),
    check,
    stop: () => clearInterval(timer),
  };
}

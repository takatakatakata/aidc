// 新しい版の確かめ（要件定義書 Q011・開発計画 M10）。起動したときと1日に1回、GitHub の最新リリースだけを確かめる。
// 送るのは決まった問い合わせだけで、利用者の情報は送らない。設定 › 実行管理の「新しい版を確かめる」で止められる
// （止めていても、利用者が「アップデートを確認…」を押したときは確かめる）
import { compareVersions, type UpdateInfo } from "@aidc/shared";

const REPO = "https://github.com/takatakatakata/aidc/";
export const RELEASES_PAGE = `${REPO}releases/latest`;
const RELEASES_API = "https://api.github.com/repos/takatakatakata/aidc/releases/latest";
/** リリースに載せる Mac 版のファイル（版によらない同じ名前） */
const ASSET_NAME = "AIDC-mac-arm64.dmg";

/** リリースに載っている Mac 版のファイル。照合値は GitHub が示す SHA-256 */
export interface ReleaseAsset {
  url: string;
  size: number;
  sha256: string;
}

export interface Release {
  version: string;
  /** リリースページ */
  url: string;
  /** 変更点（リリースの説明の「変更点」の箇条書き） */
  changes: string[];
  /** 取り込めるファイル。ファイルか照合値がなければ undefined（手でダウンロードしてもらう） */
  asset?: ReleaseAsset;
}

/** 最新リリース。分からなければ undefined */
export type LatestRelease = () => Promise<Release | undefined>;

/** リリースの説明から「変更点」の見出しの箇条書きを読む */
export function changesOf(body: unknown): string[] {
  if (typeof body !== "string") return [];
  const out: string[] = [];
  let inside = false;
  for (const line of body.split(/\r?\n/)) {
    const heading = /^#+\s*(.+?)\s*$/.exec(line);
    if (heading) inside = heading[1] === "変更点";
    else if (inside) {
      const item = /^[-*]\s+(.+?)\s*$/.exec(line)?.[1];
      if (item) out.push(item);
    }
  }
  return out;
}

/** GitHub の API の応答を読む。downloads で始まらない場所のファイルは取り込まない */
export function releaseOf(body: unknown, downloads = `${REPO}releases/download/`): Release | undefined {
  const b = body as { tag_name?: unknown; html_url?: unknown; body?: unknown; assets?: unknown };
  if (typeof b?.tag_name !== "string" || !/^v?\d+\.\d+/.test(b.tag_name)) return undefined;
  const found = (Array.isArray(b.assets) ? b.assets : []).find((a) => a?.name === ASSET_NAME) as
    | { browser_download_url?: unknown; size?: unknown; digest?: unknown }
    | undefined;
  const sha256 = typeof found?.digest === "string" ? /^sha256:([0-9a-f]{64})$/.exec(found.digest)?.[1] : undefined;
  const asset =
    sha256 &&
    typeof found?.browser_download_url === "string" &&
    found.browser_download_url.startsWith(downloads) &&
    typeof found.size === "number" &&
    found.size > 0
      ? { url: found.browser_download_url, size: found.size, sha256 }
      : undefined;
  return {
    version: b.tag_name.replace(/^v/, ""),
    url: typeof b.html_url === "string" && b.html_url.startsWith(REPO) ? b.html_url : RELEASES_PAGE,
    changes: changesOf(b.body),
    ...(asset ? { asset } : {}),
  };
}

const latestFrom =
  (api: string, downloads?: string): LatestRelease =>
  async () => {
    const res = await fetch(api, {
      headers: { accept: "application/vnd.github+json", "user-agent": "AIDC" },
      signal: AbortSignal.timeout(10_000),
    });
    return res.ok ? releaseOf(await res.json(), downloads) : undefined;
  };

export const githubLatest: LatestRelease = latestFrom(RELEASES_API);

/** 試験用：このPCの中（http://127.0.0.1:番号/）に置いた応答を、GitHub の代わりに読む */
export function localLatest(feed: string): LatestRelease {
  const u = new URL(feed);
  if (u.protocol !== "http:" || u.hostname !== "127.0.0.1")
    throw new Error("更新の試験に使えるのは 127.0.0.1 だけです");
  return latestFrom(u.href, `${u.origin}/`);
}

/** 試験用：決まった版を最新として返す */
export const fixedLatest =
  (version: string): LatestRelease =>
  async () => ({
    version,
    url: RELEASES_PAGE,
    changes: ["試験用の変更点"],
    asset: { url: `${REPO}releases/download/v${version}/${ASSET_NAME}`, size: 1, sha256: "0".repeat(64) },
  });

const HOUR_MS = 60 * 60_000;

export interface UpdateCheck {
  /** 新しい版があればその情報（自動で確かめるのを止めていれば null。画面のお知らせに使う） */
  current(): UpdateInfo | null;
  /** 新しい版のリリース（自動で確かめるのを止めていても、確かめた結果があれば返す） */
  release(): Release | null;
  /** 最後に確かめられた時刻 */
  checkedAt(): string | null;
  /** 最後に確かめられなかった理由 */
  error(): string | undefined;
  /** 確かめる（直近1時間に確かめていれば何もしない）。force は利用者が押したとき */
  check(opts?: { force?: boolean }): Promise<void>;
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
  let found: Release | null = null;
  let checkedAt: string | null = null;
  let error: string | undefined;
  let lastAttempt = 0;
  let checking: Promise<void> | undefined;
  const run = async () => {
    lastAttempt = Date.now();
    try {
      const r = await opts.latest();
      if (!r) throw new Error("最新の版を読み取れませんでした");
      error = undefined;
      checkedAt = new Date().toISOString();
      const next = compareVersions(r.version, opts.appVersion) > 0 ? r : null;
      const changed = next?.version !== found?.version;
      found = next;
      if (changed) opts.onChange();
    } catch {
      // つながらないときは、次の機会に確かめる
      error = "最新の版を確かめられませんでした。インターネットにつながっているか確かめて、もう一度お試しください";
    }
  };
  const check = async ({ force = false } = {}) => {
    if (!checking) {
      if (!force && (!opts.enabled() || Date.now() - lastAttempt < HOUR_MS)) return;
      checking = run().finally(() => {
        checking = undefined;
      });
    }
    await checking;
  };
  void check();
  const timer = setInterval(() => void check(), opts.intervalMs ?? 24 * HOUR_MS);
  timer.unref();
  return {
    current: () =>
      found && checkedAt && opts.enabled()
        ? { current: opts.appVersion, latest: found.version, url: found.url, checkedAt }
        : null,
    release: () => found,
    checkedAt: () => checkedAt,
    error: () => error,
    check,
    stop: () => clearInterval(timer),
  };
}

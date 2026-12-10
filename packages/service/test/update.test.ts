import { describe, expect, it, vi } from "vitest";
import {
  type AppInstaller,
  changesOf,
  createUpdater,
  type LatestRelease,
  localLatest,
  RELEASES_PAGE,
  releaseOf,
  startUpdateCheck,
} from "../src/index.ts";

// 新しい版のお知らせ（M10⑥・要件定義書 Q011）：最新リリースの版番号だけを確かめ、新しければ示す。設定で止められる

const latestOf =
  (version: string | undefined): LatestRelease =>
  async () =>
    version ? { version, url: RELEASES_PAGE, changes: [] } : undefined;

/** 起動して、最初の問い合わせが終わるまで待つ */
const started = async (latest: LatestRelease) => {
  const onChange = vi.fn();
  let settled = false;
  const watched: LatestRelease = () =>
    latest().finally(() => {
      settled = true;
    });
  const u = startUpdateCheck({ appVersion: "0.1.0", latest: watched, enabled: () => true, onChange });
  await vi.waitFor(() => expect(settled).toBe(true));
  await new Promise((r) => setTimeout(r, 0));
  u.stop();
  return { u, onChange };
};

describe("新しい版のお知らせ", () => {
  it("新しい版があれば、版とリリースページを示し、画面に知らせる", async () => {
    const onChange = vi.fn();
    const u = startUpdateCheck({ appVersion: "0.1.0", latest: latestOf("0.2.0"), enabled: () => true, onChange });
    await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    expect(u.current()).toMatchObject({ current: "0.1.0", latest: "0.2.0", url: RELEASES_PAGE });
    u.stop();
  });

  it("同じ版や古い版、分からないとき、つながらないときは示さない", async () => {
    for (const latest of [
      latestOf("0.1.0"),
      latestOf("0.0.9"),
      latestOf(undefined),
      async () => {
        throw new Error("offline");
      },
    ]) {
      const { u, onChange } = await started(latest);
      expect(u.current()).toBeNull();
      expect(onChange).not.toHaveBeenCalled();
    }
  });

  it("設定で止めていれば確かめず、示さない。入れ直したら確かめる", async () => {
    let on = false;
    const latest = vi.fn(latestOf("0.2.0"));
    const onChange = vi.fn();
    const u = startUpdateCheck({ appVersion: "0.1.0", latest, enabled: () => on, onChange });
    await u.check();
    expect(latest).not.toHaveBeenCalled();
    expect(u.current()).toBeNull();
    on = true;
    await u.check();
    expect(latest).toHaveBeenCalledTimes(1);
    expect(u.current()?.latest).toBe("0.2.0");
    // 直近1時間に確かめていれば、問い合わせを重ねない
    await u.check();
    expect(latest).toHaveBeenCalledTimes(1);
    // 止めると示さない
    on = false;
    expect(u.current()).toBeNull();
    u.stop();
  });
});

describe("リリースの読み取り", () => {
  const asset = (over: object = {}) => ({
    name: "AIDC-mac-arm64.dmg",
    browser_download_url: "https://github.com/takatakatakata/aidc/releases/download/v0.2.0/AIDC-mac-arm64.dmg",
    size: 10,
    digest: `sha256:${"a".repeat(64)}`,
    ...over,
  });
  const body = (over: object = {}) => ({
    tag_name: "v0.2.0",
    html_url: "https://evil.example/",
    assets: [asset(over)],
  });

  it("版・ファイル・照合値を読む。リリースページは AIDC のもの以外を使わない", () => {
    expect(releaseOf(body())).toEqual({
      version: "0.2.0",
      url: RELEASES_PAGE,
      changes: [],
      asset: { url: asset().browser_download_url, size: 10, sha256: "a".repeat(64) },
    });
  });

  it("別の場所のファイルや、照合値のないファイルは取り込まない", () => {
    for (const over of [
      { browser_download_url: "https://evil.example/AIDC-mac-arm64.dmg" },
      { digest: null },
      { digest: "md5:abc" },
      { name: "other.dmg" },
    ])
      expect(releaseOf(body(over))?.asset).toBeUndefined();
    expect(releaseOf({ tag_name: "latest" })).toBeUndefined();
  });

  it("説明の「変更点」の箇条書きだけを読む", () => {
    expect(
      changesOf("## AIDC 0.2.0\r\n\r\n### 変更点\r\n\r\n- 一つめ\r\n- 二つめ\r\n\r\n### 入れ方\r\n- 入れる"),
    ).toEqual(["一つめ", "二つめ"]);
    expect(changesOf(undefined)).toEqual([]);
  });

  it("試験用の確かめ先は、このPCの中だけ", () => {
    expect(() => localLatest("https://evil.example/latest.json")).toThrow();
    expect(() => localLatest("http://127.0.0.1:1234/latest.json")).not.toThrow();
  });
});

describe("アプリの中からの更新", () => {
  const release = (version = "0.2.0") => ({
    version,
    url: RELEASES_PAGE,
    changes: ["直した"],
    asset: { url: "https://example.invalid/a.dmg", size: 1, sha256: "0".repeat(64) },
  });
  const setup = (over: Partial<AppInstaller> = {}) => {
    let latest: Awaited<ReturnType<LatestRelease>> = release();
    let fail = false;
    const onChange = vi.fn();
    const installer: AppInstaller = {
      blocked: () => undefined,
      prepare: vi.fn(async (_v, _a, progress) => {
        progress(0.5);
        progress(1);
      }),
      restart: vi.fn(),
      started: () => {},
      result: () => null,
      clearResult: () => {},
      ...over,
    };
    const check = startUpdateCheck({
      appVersion: "0.1.0",
      latest: async () => {
        if (fail) throw new Error("offline");
        return latest;
      },
      // 自動で確かめるのを止めていても、押せば確かめる
      enabled: () => false,
      onChange,
    });
    check.stop();
    const u = createUpdater({
      appVersion: "0.1.0",
      check,
      installer,
      running: () => 2,
      onChange,
      restartDelayMs: 0,
    });
    return {
      u,
      check,
      installer,
      setLatest: (r: typeof latest) => {
        latest = r;
      },
      offline: () => {
        fail = true;
      },
    };
  };

  it("確かめる → 取り込む → 再起動。自動の確かめを止めていても、押せば確かめる", async () => {
    const t = setup();
    expect(t.u.status()).toMatchObject({ latest: null, phase: "idle" });
    expect(await t.u.check()).toMatchObject({ latest: { version: "0.2.0", changes: ["直した"] }, running: 2 });
    // お知らせは、止めている間は出さない
    expect(t.check.current()).toBeNull();
    expect(() => t.u.install("0.2.0")).toThrow("先に");
    expect(t.u.download("0.2.0").phase).toBe("downloading");
    await vi.waitFor(() => expect(t.u.status().phase).toBe("ready"));
    expect(t.u.status().progress).toBe(1);
    // 取り込み終えていれば、取り込み直さない
    t.u.download("0.2.0");
    expect(t.installer.prepare).toHaveBeenCalledTimes(1);
    expect(t.u.install("0.2.0").phase).toBe("installing");
    t.u.install("0.2.0");
    await vi.waitFor(() => expect(t.installer.restart).toHaveBeenCalledWith("0.2.0"));
    expect(t.installer.restart).toHaveBeenCalledTimes(1);
  });

  it("取り込みに失敗したら理由を示し、もう一度取り込める", async () => {
    const prepare = vi.fn().mockRejectedValueOnce(new Error("一致しません")).mockResolvedValueOnce(undefined);
    const t = setup({ prepare });
    await t.u.check();
    t.u.download("0.2.0");
    await vi.waitFor(() => expect(t.u.status()).toMatchObject({ phase: "idle", error: "一致しません" }));
    t.u.download("0.2.0");
    await vi.waitFor(() => expect(t.u.status().phase).toBe("ready"));
    expect(t.u.status().error).toBeUndefined();
  });

  it("見ていた版と違う版は取り込まない。取り込んだあとに新しい版が出たら取り込み直す", async () => {
    const t = setup();
    await t.u.check();
    expect(() => t.u.download("0.3.0")).toThrow("確かめ直して");
    t.u.download("0.2.0");
    await vi.waitFor(() => expect(t.u.status().phase).toBe("ready"));
    t.setLatest(release("0.3.0"));
    expect((await t.u.check()).phase).toBe("idle");
    expect(() => t.u.install("0.2.0")).toThrow("先に");
  });

  it("入れ替えられない場所や、ファイルのないリリースでは取り込まない", async () => {
    const t = setup({ blocked: () => "権限がありません" });
    expect((await t.u.check()).blocked).toBe("権限がありません");
    expect(() => t.u.download("0.2.0")).toThrow("権限がありません");
    const n = setup();
    n.setLatest({ ...release(), asset: undefined });
    await n.u.check();
    expect(() => n.u.download("0.2.0")).toThrow("ファイルがありません");
  });

  it("つながらないときは、その旨を示す", async () => {
    const t = setup();
    t.offline();
    expect((await t.u.check()).checkError).toContain("インターネット");
  });
});

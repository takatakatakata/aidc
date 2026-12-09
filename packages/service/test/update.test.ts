import { describe, expect, it, vi } from "vitest";
import { type LatestRelease, RELEASES_PAGE, startUpdateCheck } from "../src/index.ts";

// 新しい版のお知らせ（M10⑥・要件定義書 Q011）：最新リリースの版番号だけを確かめ、新しければ示す。設定で止められる

const latestOf =
  (version: string | undefined): LatestRelease =>
  async () =>
    version ? { version, url: RELEASES_PAGE } : undefined;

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

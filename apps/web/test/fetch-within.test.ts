import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchWithin } from "../src/fetch-within.ts";

// スマホ・タブレットからPCへの要求の待ち方。PCの Tailscale が止まっていると、要求が失敗せずに返事を待ち続け、
// 画面が「つないでいます…」や真っ白のままになるため、決まった時間で見切る

/** 返事をしない（中断されたら失敗する）PC */
const silent = () =>
  vi.fn(
    (_: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      }),
  );

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("PCへの要求を待つ時間", () => {
  it("返事が決まった時間で届かなければ、届かなかったものとして失敗する", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", silent());
    const res = fetchWithin("/api/devices/me", {}, 1000);
    const failed = expect(res).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(1000);
    await failed;
  });

  it("時間内に返事が届けば、そのまま返す", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 200 })),
    );
    const res = await fetchWithin("/api/health", {}, 1000);
    expect(res.status).toBe(200);
  });

  it("0 なら見切らずに待ち続ける（時間のかかる操作）", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", silent());
    let settled = false;
    void fetchWithin("/api/projects", { method: "POST" }, 0).then(
      () => (settled = true),
      () => (settled = true),
    );
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).toBe(false);
  });
});

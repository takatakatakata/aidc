import { afterEach, describe, expect, it, vi } from "vitest";
import { scriptOf } from "../src/new-screen.ts";

const page = (name: string) =>
  `<!doctype html><link rel="icon" href="./icon.png"><script type="module" crossorigin src="./assets/${name}"></script>`;

/** 開いている画面を mine、PCが配る画面を latest にして確かめ、古いと知らせた回数を数える */
async function check(mine: string, latest: string | Error, times: number[] = [100_000]) {
  vi.resetModules();
  const m = await import("../src/new-screen.ts");
  const fetched = vi.fn(async () => {
    if (latest instanceof Error) throw latest;
    return new Response(latest);
  });
  vi.stubGlobal("fetch", fetched);
  vi.stubGlobal("document", { querySelector: () => ({ outerHTML: mine }) });
  for (const t of times) await m.checkScreen(t);
  return { asked: fetched.mock.calls.length, m };
}

describe("開いたままの画面が古くなったことの見分け", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("入口の HTML から、印の付いたスクリプトの名前を取り出す", () => {
    expect(scriptOf(page("index-AbC_1-x.js"))).toBe("assets/index-AbC_1-x.js");
    expect(scriptOf('<script type="module" src="/src/main.tsx"></script>')).toBeUndefined();
    expect(scriptOf("")).toBeUndefined();
  });

  it("続けては確かめず、違うと分かったらもう確かめない。同じ・届かないときは、次の機会に確かめる", async () => {
    const times = [100_000, 110_000, 140_000];
    expect((await check(page("index-a.js"), page("index-a.js"), times)).asked).toBe(2);
    expect((await check(page("index-a.js"), new Error("届かない"), times)).asked).toBe(2);
    expect((await check(page("index-a.js"), page("index-b.js"), times)).asked).toBe(1);
    // 開発用の画面では確かめない
    expect((await check('<script type="module" src="/src/main.tsx"></script>', page("index-b.js"))).asked).toBe(0);
  });
});

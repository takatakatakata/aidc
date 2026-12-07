import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type AgentEvent, createLineParser, ReplayConnector, toEvents } from "../src/index.ts";

const fixtures = fileURLToPath(new URL("../fixtures", import.meta.url));
const collect = async (it: AsyncIterable<AgentEvent>) => {
  const out: AgentEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
};

describe("createLineParser", () => {
  it("途中で切れた行を次の塊とつないで読む", () => {
    const p = createLineParser();
    expect(p.push('{"type":"a"}\n{"ty')).toEqual([{ type: "a" }]);
    expect(p.push('pe":"b"}\n')).toEqual([{ type: "b" }]);
    expect(p.end()).toEqual([]);
  });

  it("JSONでない行も捨てずに返す", () => {
    const p = createLineParser();
    expect(p.push("warning: something\n")).toEqual([{ type: "unparsed", raw: "warning: something" }]);
  });

  it("最後の改行がない行も end で読む", () => {
    const p = createLineParser();
    expect(p.push('{"type":"x"}')).toEqual([]);
    expect(p.end()).toEqual([{ type: "x" }]);
  });
});

describe("toEvents", () => {
  it("失敗の結果を ok:false にする", () => {
    expect(toEvents({ type: "result", subtype: "error_max_turns", is_error: true })).toEqual([
      { kind: "finished", ok: false, sessionId: undefined, costUsd: undefined, error: "error_max_turns" },
    ]);
  });
});

describe("ReplayConnector", () => {
  const connector = new ReplayConnector(fixtures);

  it("記録済みの応答を順に再生する", async () => {
    const events = await collect(connector.run({ prompt: "調べて", cwd: "/tmp" }));
    expect(events.map((e) => e.kind)).toEqual(["started", "text", "tool", "other", "text", "finished"]);
    expect(events.at(-1)).toMatchObject({ kind: "finished", ok: true, sessionId: "replay-0001", costUsd: 0.0123 });
  });

  it("失敗の場面を再現する", async () => {
    const events = await collect(connector.run({ prompt: "x", cwd: "/tmp", replayKey: "error" }));
    expect(events.at(-1)).toMatchObject({ kind: "finished", ok: false });
  });

  it("中断されたら途中で終える", async () => {
    const ac = new AbortController();
    ac.abort();
    const events = await collect(connector.run({ prompt: "x", cwd: "/tmp", signal: ac.signal }));
    expect(events).toEqual([{ kind: "finished", ok: false, error: "中断しました" }]);
  });

  it("場面の名前にフォルダの外を指す文字を使えない", async () => {
    await expect(collect(connector.run({ prompt: "x", cwd: "/tmp", replayKey: "../x" }))).rejects.toThrow(/不正/);
  });

  it("状態を返す", async () => {
    expect(await connector.status()).toMatchObject({ mode: "replay", available: true });
  });
});

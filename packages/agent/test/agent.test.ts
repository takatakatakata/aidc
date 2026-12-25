import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type AgentEvent, createLineParser, NOT_LOGGED_IN_MESSAGE, ReplayConnector, toEvents } from "../src/index.ts";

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
      {
        kind: "finished",
        ok: false,
        reason: "error",
        sessionId: undefined,
        costUsd: undefined,
        error: "error_max_turns",
      },
    ]);
  });

  it("利用枠の上限で止まった結果を limit とし、利用枠の状態を読み取る", () => {
    for (const text of [
      "Claude AI usage limit reached|1765000000",
      "You've hit your limit · resets 3pm",
      "You've hit your 5-hour limit · resets 5am (Asia/Tokyo)",
      "You've hit your weekly limit · resets Dec 27",
    ]) {
      expect(toEvents({ type: "result", subtype: "success", is_error: true, result: text })[0]).toMatchObject({
        kind: "finished",
        ok: false,
        reason: "limit",
        error: `利用枠の上限に達しました（${text}）`,
      });
    }
    expect(
      toEvents({
        type: "rate_limit_event",
        rate_limit_info: {
          status: "rejected",
          unifiedWindows: { five_hour: { utilization: 1, resetsAt: 1765000000, status: "rejected" } },
        },
      }),
    ).toEqual([
      {
        kind: "limit",
        status: "rejected",
        windows: [
          {
            name: "five_hour",
            utilization: 1,
            resetsAt: new Date(1765000000 * 1000).toISOString(),
            status: "rejected",
          },
        ],
      },
    ]);
  });

  it("UltraCode のワークフローの始まり・途中経過・完了の知らせを background に変換する（技術検証 UltraCode t1 の記録）", () => {
    // t1 の記録（spikes/ultracode/out/t1/stream.jsonl）の行から、要る項目だけを残したもの
    const base = { type: "system", task_id: "wyswako7x", run_id: "0my2wlmqf-997c66a4", tool_use_id: "toolu_01YTrf28" };
    expect(
      toEvents({
        ...base,
        subtype: "task_started",
        description: "a.txt と forbidden/b.txt を作る 2 agent を並列で1回実行する",
        task_type: "local_workflow",
        workflow_name: "two-agent-parallel",
      }),
    ).toEqual([
      {
        kind: "background",
        taskId: "wyswako7x",
        state: "started",
        description: "a.txt と forbidden/b.txt を作る 2 agent を並列で1回実行する",
      },
    ]);
    expect(
      toEvents({
        ...base,
        subtype: "task_progress",
        description: "Run: agent-B",
        usage: { total_tokens: 5336, tool_uses: 1, duration_ms: 870 },
        last_tool_name: "agent-B",
        summary: "a.txt と forbidden/b.txt を作る 2 agent を並列で1回実行する",
      }),
    ).toEqual([
      { kind: "background", taskId: "wyswako7x", state: "progress", description: "Run: agent-B", tokens: 5336 },
    ]);
    // task_updated は完了の知らせと同じ内容なので、background にしない
    expect(
      toEvents({ ...base, subtype: "task_updated", patch: { status: "completed", end_time: 1798198393818 } })[0]?.kind,
    ).toBe("other");
    expect(
      toEvents({
        ...base,
        subtype: "task_notification",
        status: "completed",
        summary: 'Dynamic workflow "a.txt と forbidden/b.txt を作る 2 agent を並列で1回実行する" completed',
        usage: { total_tokens: 11181, tool_uses: 5, duration_ms: 3047 },
      }),
    ).toEqual([
      {
        kind: "background",
        taskId: "wyswako7x",
        state: "done",
        status: "completed",
        description: 'Dynamic workflow "a.txt と forbidden/b.txt を作る 2 agent を並列で1回実行する" completed',
        tokens: 11181,
      },
    ]);
    // task_id のない知らせは読まない
    expect(toEvents({ type: "system", subtype: "task_progress" })[0]?.kind).toBe("other");
    // ワークフローでない裏のタスク（run_in_background のコマンドなど）の始まりは background にしない
    expect(toEvents({ ...base, subtype: "task_started", task_type: "local_bash" })[0]?.kind).toBe("other");
  });
});

describe("ReplayConnector", () => {
  const connector = new ReplayConnector(fixtures);

  it("記録済みの応答を順に再生する", async () => {
    const events = await collect(connector.run({ prompt: "調べて", cwd: "/tmp" }));
    expect(events.map((e) => e.kind)).toEqual(["started", "text", "tool", "tool-result", "text", "finished"]);
    expect(events.at(-1)).toMatchObject({ kind: "finished", ok: true, sessionId: "replay-0001", costUsd: 0.0123 });
  });

  it("待たせる印（.hold）がある間は再生を始めず、消すと再生する（画面の試験だけで使う）", async () => {
    const holdDir = mkdtempSync(join(tmpdir(), "aidc-hold-"));
    const hold = join(holdDir, "default.hold");
    writeFileSync(hold, "");
    let done = false;
    const run = collect(new ReplayConnector(fixtures, holdDir).run({ prompt: "x", cwd: "/tmp" })).then((e) => {
      done = true;
      return e;
    });
    await new Promise((r) => setTimeout(r, 150));
    expect(done).toBe(false);
    rmSync(hold);
    expect((await run).at(-1)).toMatchObject({ kind: "finished", ok: true });
  });

  it("失敗の場面を再現する", async () => {
    const events = await collect(connector.run({ prompt: "x", cwd: "/tmp", replayKey: "error" }));
    expect(events.at(-1)).toMatchObject({ kind: "finished", ok: false });
  });

  it("中断されたら途中で終える", async () => {
    const ac = new AbortController();
    ac.abort();
    const events = await collect(connector.run({ prompt: "x", cwd: "/tmp", signal: ac.signal }));
    expect(events).toEqual([{ kind: "finished", ok: false, reason: "aborted", error: "中断しました" }]);
  });

  it("場面の名前にフォルダの外を指す文字を使えない", async () => {
    await expect(collect(connector.run({ prompt: "x", cwd: "/tmp", replayKey: "../x" }))).rejects.toThrow(/不正/);
  });

  it("状態を返す", async () => {
    expect(await connector.status()).toMatchObject({ mode: "replay", available: true });
  });
  it("記録したときの作業フォルダの中の絶対パスは同じ場所に書き、外は書かない。写しの名前は、いまの名前に置き換えて道具に渡す", async () => {
    const dir = mkdtempSync(join(tmpdir(), "aidc-replay-cwd-"));
    const line = (m: unknown) => `${JSON.stringify(m)}\n`;
    const init = (cwd: string) => ({ type: "system", subtype: "init", cwd, session_id: "s" });
    const use = (id: string, name: string, input: unknown) => ({
      type: "assistant",
      message: { content: [{ type: "tool_use", id, name, input }] },
    });
    const done = { type: "result", subtype: "success", is_error: false, result: "ok", session_id: "s" };
    mkdirSync(join(dir, "f"));
    writeFileSync(
      join(dir, "f", "m-01.jsonl"),
      [
        init("/rec/repo/.aidc/work/step_old"),
        use("t1", "Write", { file_path: "/rec/repo/.aidc/work/step_old/docs/a.md", content: "a" }),
        use("t2", "Write", { file_path: "/tmp/scratch.js", content: "x" }),
        done,
      ]
        .map(line)
        .join(""),
    );
    writeFileSync(
      join(dir, "f", "b-01.jsonl"),
      [init("/rec/repo"), use("t3", "mcp__aidc__save_document", { file: ".aidc/work/step_old/docs/a.md" }), done]
        .map(line)
        .join(""),
    );
    const c = new ReplayConnector(dir);
    const work = join(dir, "repo", ".aidc", "work", "step_new");
    mkdirSync(work, { recursive: true });
    await collect(c.run({ prompt: "x", cwd: work, replayKey: "f/m-01" }));
    expect(readFileSync(join(work, "docs", "a.md"), "utf8")).toBe("a");
    expect(existsSync(join(work, "scratch.js"))).toBe(false);
    const got: unknown[] = [];
    await collect(
      c.run({
        prompt: "x",
        cwd: join(dir, "repo"),
        replayKey: "f/b-01",
        toolHandler: async (_name, input) => {
          got.push(input);
          return { text: "ok" };
        },
      }),
    );
    expect(got).toEqual([{ file: ".aidc/work/step_new/docs/a.md" }]);
  });
});

// 技術検証 M1 で記録した Claude Code 2.1.337 の実物の出力
describe("記録した実物の出力", () => {
  const connector = new ReplayConnector(fixtures);
  const play = (replayKey: string) => collect(connector.run({ prompt: "x", cwd: "/tmp", replayKey }));

  it("途中経過・利用枠・結果を読み取る", async () => {
    const events = await play("basic");
    expect(events[0]).toMatchObject({ kind: "started", model: "claude-haiku-5-5" });
    expect(
      events
        .filter((e) => e.kind === "delta")
        .map((e) => (e.kind === "delta" ? e.text : ""))
        .join(""),
    ).toBe("東京");
    const limit = events.find((e) => e.kind === "limit");
    expect(limit).toMatchObject({ kind: "limit", status: "allowed" });
    expect(limit?.kind === "limit" && limit.windows.map((w) => w.name)).toEqual(["five_hour", "seven_day"]);
    expect(limit?.kind === "limit" && limit.windows[0]?.utilization).toBe(0.07);
    expect(events.at(-1)).toMatchObject({ kind: "finished", ok: true, reason: "completed", result: "東京" });
  });

  it("中断を見分ける", async () => {
    expect((await play("aborted")).at(-1)).toMatchObject({ kind: "finished", ok: false, reason: "aborted" });
  });

  it("ログインしていないことを見分けて案内する", async () => {
    expect((await play("not-logged-in")).at(-1)).toMatchObject({
      kind: "finished",
      ok: false,
      reason: "not-logged-in",
      error: NOT_LOGGED_IN_MESSAGE,
    });
  });

  it("許可されなかった道具を残す", async () => {
    const last = (await play("permission-denied")).at(-1);
    expect(last).toMatchObject({ kind: "finished", ok: true });
    expect(last?.kind === "finished" && last.denied?.map((d) => d.tool)).toEqual(expect.arrayContaining(["Write"]));
  });

  it("UltraCode のワークフローを再生し、裏の作業の知らせと2回の結果を順に返す（Q127）", async () => {
    const events = await play("ultracode-workflow");
    expect(events.filter((e) => e.kind === "started")).toHaveLength(2);
    expect(events.find((e) => e.kind === "tool")).toMatchObject({ kind: "tool", name: "Workflow" });
    const bg = events.flatMap((e) => (e.kind === "background" ? [e] : []));
    expect(bg.map((e) => e.state)).toEqual([
      "started",
      "progress",
      "progress",
      "progress",
      "progress",
      "progress",
      "progress",
      "done",
    ]);
    expect(new Set(bg.map((e) => e.taskId))).toEqual(new Set(["wqbfigxem"]));
    expect(bg.at(-1)).toMatchObject({ state: "done", status: "completed", tokens: 10408 });
    // 1回目の result（起動しました）の後に、完了の知らせを受けた2回目の result が来る。料金にサブエージェントの分は入らない
    const finished = events.flatMap((e) => (e.kind === "finished" ? [e] : []));
    expect(finished).toHaveLength(2);
    expect(finished[0]?.result).toMatch(/起動しました/);
    expect(finished[1]).toMatchObject({ ok: true, costUsd: finished[0]?.costUsd });
    expect(finished[1]?.result).toMatch(/確認済み/);
    // 1回目の result も、完了の知らせと2回目の回が終わった後に届く（技術検証 UltraCode t2）
    expect(events.findIndex((e) => e.kind === "background" && e.state === "done")).toBeLessThan(
      events.indexOf(finished[0] as AgentEvent),
    );
  });

  it("部長が AIDC の道具でメンバーに依頼し、範囲外の依頼は断られる", async () => {
    const events = await play("member-flow");
    const tools = events.flatMap((e) => (e.kind === "tool" ? [e.name] : []));
    expect(tools).toEqual([
      "mcp__aidc__ask_member",
      "mcp__aidc__ask_member",
      "mcp__aidc__save_document",
      "mcp__aidc__submit_to_ceo",
    ]);
    const refused = events.find((e) => e.kind === "tool-result" && e.isError);
    expect(refused?.kind === "tool-result" && refused.text).toMatch(/企画部のメンバーではありません/);
  });
});

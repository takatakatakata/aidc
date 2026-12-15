// M13 の試験用の応答を手で作るための共通部品（plan-fixture.mjs・concurrent-fixture.mjs）。
// 道具の呼び出しを Claude Code の stream-json の形に並べる。道具の結果は再生時に実際の結果に置き換わる。
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const sessions = {
  misaki: "00000000-0000-4000-8000-000000000001",
  ren: "00000000-0000-4000-8000-000000000002",
  aoi: "00000000-0000-4000-8000-000000000003",
  yamato: "00000000-0000-4000-8000-000000000004",
};

/** 場面（fixtures/<scenario>）に書き出す turn を返す。prefix は道具の呼び出しの ID に付ける名前 */
export function writer(scenario, prefix) {
  const dir = join(import.meta.dirname, "..", "..", "packages", "agent", "fixtures", scenario);
  mkdirSync(dir, { recursive: true });
  let n = 0;
  const id = () => `toolu_${prefix}${String(++n).padStart(4, "0")}`;
  /** 1回の実行。actions は { tool, input } か { write, content } か { text } */
  function turn(name, key, actions, result) {
    const session_id = sessions[name];
    const lines = [
      {
        type: "system",
        subtype: "init",
        cwd: "/work",
        session_id,
        tools: [],
        mcp_servers: [{ name: "aidc", status: "connected" }],
        model: "claude-sonnet-5-5",
      },
    ];
    for (const a of actions) {
      if (a.text) {
        lines.push({
          type: "assistant",
          session_id,
          parent_tool_use_id: null,
          message: { role: "assistant", content: [{ type: "text", text: a.text }] },
        });
        continue;
      }
      const tid = id();
      const block = a.write
        ? { type: "tool_use", id: tid, name: "Write", input: { file_path: a.write, content: a.content } }
        : { type: "tool_use", id: tid, name: `mcp__aidc__${a.tool}`, input: a.input };
      lines.push({
        type: "assistant",
        session_id,
        parent_tool_use_id: null,
        message: { role: "assistant", content: [block] },
      });
      lines.push({
        type: "user",
        session_id,
        parent_tool_use_id: null,
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: tid,
              content: [{ type: "text", text: "（再生時に実際の結果に置き換わる）" }],
            },
          ],
        },
      });
    }
    lines.push({
      type: "result",
      subtype: "success",
      is_error: false,
      result,
      session_id,
      total_cost_usd: 0,
      num_turns: 1,
      duration_ms: 10,
    });
    writeFileSync(join(dir, `${key}.jsonl`), `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  }
  return { dir, turn };
}

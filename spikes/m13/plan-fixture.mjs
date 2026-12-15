// 依存のある計画書の試験用の応答（packages/agent/fixtures/m13-plan）を作る（開発計画 M13 段階A）。
// 実際のAIの記録ではなく、画面の試験（e2e）と見た目の確認のために、道具の呼び出しだけを手で並べたもの。
// 実際のAIの記録（fixtures/m13-parallel）は段階Dで取る。
//
// 流れ：部長が6ステップの計画書を出す（要件の整理 → 画面・保存・試験の手順を同時に → 統合 → 試験）。
// CEOが承認すると、部長が要件の整理を依頼し、受理したあと画面と保存をまとめて依頼する（試験の手順はまだ依頼しない）。
// 2人の報告が届いても、部長は確かめずに終える。最後の状態：
//   1 完了、2・3 部長の確認待ち、4 依頼待ち、5 待ち（2・3）、6 待ち（4・5）
//
// 使い方：node spikes/m13/plan-fixture.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = join(import.meta.dirname, "..", "..", "packages", "agent", "fixtures", "m13-plan");
mkdirSync(dir, { recursive: true });

const sessions = {
  misaki: "00000000-0000-4000-8000-000000000001",
  ren: "00000000-0000-4000-8000-000000000002",
  aoi: "00000000-0000-4000-8000-000000000003",
};
let n = 0;
const id = () => `toolu_m13plan${String(++n).padStart(4, "0")}`;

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

const step = (title, assignee, after, area, detail) => ({
  title,
  detail,
  assignee,
  deliverable: `${area || "docs/"}${title}.md`,
  check_method: "依頼文の観点をすべて満たす",
  ...(after && { after }),
  ...(area && { area }),
});

turn(
  "misaki",
  "misaki-01",
  [
    {
      tool: "submit_plan",
      input: {
        summary:
          "要件を整理したあと、画面・保存・試験の手順を3人で同時に進め、統合して試験します。早く終えるために並列にします（利用枠の節約にはなりません）。",
        steps: [
          step("要件の整理", "@ren", undefined, "", "作るものと、部分どうしのつなぎ方を決める"),
          step("画面", "@ren", [1], "src/ui/", "画面を作る"),
          step("保存", "@aoi", [1], "src/store/", "保存のしくみを作る"),
          step("試験の手順", "@yamato", [1], "tests/", "統合したものを確かめる手順を作る"),
          step("統合", "@ren", [2, 3], "", "画面と保存をつなぐ"),
          step("試験", "@yamato", [4, 5], "", "試験の手順で確かめる"),
        ],
      },
    },
  ],
  "計画書を出しました。",
);
turn(
  "misaki",
  "misaki-02",
  [
    {
      tool: "request_work",
      input: { step: 1, instruction: "作るものと、画面・保存のつなぎ方を docs/要件の整理.md にまとめてください。" },
    },
  ],
  "要件の整理を依頼しました。",
);
turn(
  "ren",
  "ren-01",
  [
    {
      write: "docs/要件の整理.md",
      content: "# 要件の整理\n- 画面：一覧と入力\n- 保存：JSON のファイル\n- つなぎ方：save(items) と load()\n",
    },
    { tool: "submit_report", input: { summary: "作るものとつなぎ方をまとめました。", files: ["docs/要件の整理.md"] } },
  ],
  "報告しました。",
);
turn(
  "misaki",
  "misaki-03",
  [
    { tool: "review_work", input: { step: 1, decision: "accept", comment: "つなぎ方が決まっています。" } },
    { tool: "complete_step", input: { step: 1, summary: "作るものとつなぎ方を決めた" } },
    {
      tool: "request_work",
      input: { step: 2, instruction: "docs/要件の整理.md のつなぎ方に沿って、画面を src/ui/ に作ってください。" },
    },
    {
      tool: "request_work",
      input: { step: 3, instruction: "docs/要件の整理.md のつなぎ方に沿って、保存を src/store/ に作ってください。" },
    },
  ],
  "画面と保存を依頼しました。",
);
turn(
  "ren",
  "ren-02",
  [
    { write: "src/ui/画面.md", content: "# 画面\n一覧と入力を作った。\n" },
    { tool: "submit_report", input: { summary: "画面を作りました。", files: ["src/ui/画面.md"] } },
  ],
  "報告しました。",
);
turn("misaki", "misaki-04", [{ text: "保存の報告が届いてから、まとめて確かめます。" }], "保存の報告を待ちます。");
turn(
  "aoi",
  "aoi-01",
  [
    { write: "src/store/保存.md", content: "# 保存\nsave と load を作った。\n" },
    { tool: "submit_report", input: { summary: "保存を作りました。", files: ["src/store/保存.md"] } },
  ],
  "報告しました。",
);
turn("misaki", "misaki-05", [{ text: "2つの報告がそろいました。このあと確かめます。" }], "確認は次に行います。");
console.log(`書き出しました：${dir}`);

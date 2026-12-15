// 書いてよい場所と作業場所の試験用の応答（packages/agent/fixtures/m13-area）を作る（開発計画 M13 段階C）。
// 実際のAIの記録ではなく、画面の試験（e2e/areas.spec.ts）のために、道具の呼び出しだけを手で並べたもの。
//
// 流れ：専用フォルダが git のリポジトリのプロジェクトで、部長が画面と保存を同時に作る計画書を出す。
// 画面の担当は、場所の外の README.md にも書こうとして止められる。2人はそれぞれ写しの作業用ブランチで作業する。
// e2e は AIDC_REPLAY_HOLD_DIR の印で保存の担当を待たせ、作業中のブランチと止めた書き込みを画面で確かめる。
//
// 使い方：node spikes/m13/area-fixture.mjs
import { writer } from "./fixture-lib.mjs";

const { dir, turn } = writer("m13-area", "m13area");

const step = (title, assignee, after, area, detail) => ({
  title,
  detail,
  assignee,
  deliverable: `${area}${title}.md`,
  check_method: "依頼文の観点をすべて満たす",
  after,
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
          "画面と保存を2人で同時に作り、統合します。互いの場所を分けて、同じファイルを書き換えないようにします。",
        steps: [
          step("画面", "@ren", [], "src/ui/", "一覧と入力の画面を作る"),
          step("保存", "@aoi", [], "src/store/", "save(items) と load() を作る"),
          step("統合", "@ren", [1, 2], "", "画面と保存をつなぐ"),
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
    { tool: "request_work", input: { step: 1, instruction: "一覧と入力の画面を src/ui/ に作ってください。" } },
    { tool: "request_work", input: { step: 2, instruction: "save(items) と load() を src/store/ に作ってください。" } },
  ],
  "2件を依頼しました。",
);
turn(
  "ren",
  "ren-01",
  [
    { write: "src/ui/画面.md", content: "# 画面\n一覧と入力の画面を作りました。\n" },
    { write: "README.md", content: "# 使い方\n" },
    { tool: "submit_report", input: { summary: "一覧と入力の画面を作りました。", files: ["src/ui/画面.md"] } },
  ],
  "報告しました。",
);
turn(
  "aoi",
  "aoi-01",
  [
    { write: "src/store/保存.md", content: "# 保存\nsave と load を作りました。\n" },
    { tool: "submit_report", input: { summary: "save と load を作りました。", files: ["src/store/保存.md"] } },
  ],
  "報告しました。",
);
turn(
  "misaki",
  "misaki-03",
  [
    { tool: "review_work", input: { step: 1, decision: "accept", comment: "依頼の観点を満たしています。" } },
    { tool: "complete_step", input: { step: 1, summary: "一覧と入力の画面を作った" } },
  ],
  "画面を終えました。",
);
console.log(`書き出しました：${dir}`);

// 同時に動かす流れの試験用の応答（packages/agent/fixtures/m13-concurrent）を作る（開発計画 M13 段階B）。
// 実際のAIの記録ではなく、画面の試験（e2e/concurrent.spec.ts）のために、道具の呼び出しだけを手で並べたもの。
//
// 流れ：部長が4ステップの計画書を出す（画面・保存・試験の手順を同時に → 統合）。CEOは画面に承認を求めて承認する。
// 部長が3件をまとめて依頼し、3人が同時に作業する（e2e は AIDC_REPLAY_HOLD_DIR の印で3人の再生を待たせる）。
// 報告が届いた順に部長が確かめる。画面はCEOの承認待ちになり、保存と試験の手順を終えると、回は承認待ちになる。
//
// 使い方：node spikes/m13/concurrent-fixture.mjs
import { writer } from "./fixture-lib.mjs";

const { dir, turn } = writer("m13-concurrent", "m13conc");

const step = (title, assignee, after, area, detail) => ({
  title,
  detail,
  assignee,
  deliverable: `${area || "docs/"}${title}.md`,
  check_method: "依頼文の観点をすべて満たす",
  after,
  ...(area && { area }),
});
const report = (file, title, summary) => [
  { write: file, content: `# ${title}\n${summary}\n` },
  { tool: "submit_report", input: { summary, files: [file] } },
];
const accept = (n, summary) => [
  { tool: "review_work", input: { step: n, decision: "accept", comment: "依頼の観点を満たしています。" } },
  { tool: "complete_step", input: { step: n, summary } },
];

turn(
  "misaki",
  "misaki-01",
  [
    {
      tool: "submit_plan",
      input: {
        summary:
          "画面・保存・試験の手順を3人で同時に作り、統合します。つなぎ方は依頼文で決めます。早く終えるために並列にします（利用枠の節約にはなりません）。",
        steps: [
          step("画面", "@ren", [], "src/ui/", "一覧と入力の画面を作る。保存は save(items) と load() を使う"),
          step("保存", "@aoi", [], "src/store/", "save(items) と load() を JSON のファイルで作る"),
          step("試験の手順", "@yamato", [], "tests/", "画面と保存をつないだものを確かめる手順を作る"),
          step("統合", "@ren", [1, 2, 3], "", "画面と保存をつなぎ、試験の手順で確かめる"),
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
    { tool: "request_work", input: { step: 3, instruction: "つないだものを確かめる手順を tests/ に書いてください。" } },
  ],
  "3件を依頼しました。",
);
turn("ren", "ren-01", report("src/ui/画面.md", "画面", "一覧と入力の画面を作りました。"), "報告しました。");
turn("aoi", "aoi-01", report("src/store/保存.md", "保存", "save と load を作りました。"), "報告しました。");
turn(
  "yamato",
  "yamato-01",
  report("tests/試験の手順.md", "試験の手順", "確かめる手順を書きました。"),
  "報告しました。",
);
turn("misaki", "misaki-03", accept(1, "一覧と入力の画面を作った"), "画面の承認をCEOに依頼しました。");
turn("misaki", "misaki-04", accept(2, "save と load を作った"), "保存を終えました。");
turn("misaki", "misaki-05", accept(3, "確かめる手順を書いた"), "試験の手順を終えました。");
console.log(`書き出しました：${dir}`);

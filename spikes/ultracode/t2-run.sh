#!/bin/bash
# 技術検証 UltraCode t2（1・2）：claude -p の中の Workflow のサブエージェントについて、
# (1) 範囲外の操作（許可の決まりにない Write）が --permission-prompt-tool に回るか、届いた入力で agent を区別できるか
# (2) agent() に isolation:'worktree' を付けたとき、作業場所がどこに作られ、writeArea 相当のフックでどうなるか
# を確かめる。実際の AI を使う（haiku・effort low の最小構成）。
# 使い方：bash spikes/ultracode/t2-run.sh
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$HERE/out/t2/perm"
rm -rf "$OUT" && mkdir -p "$OUT/work/area"
cd "$OUT/work"
git init -q . && echo "spike" > README.md && git add README.md && git commit -q -m init

cat > "$OUT/mcp.json" <<JSON
{"mcpServers":{"aidc":{"type":"stdio","command":"node","args":["$HERE/t2-perm-mcp.mjs","$OUT/perm.log"]}}}
JSON

SETTINGS=$(cat <<JSON
{"ultracode":true,"autoMemoryEnabled":false,
 "hooks":{"PreToolUse":[{"matcher":"Write|Edit|Workflow","hooks":[{"type":"command","command":"node $HERE/t2-hook.mjs $OUT/work/area $OUT/hook.log"}]}]}}
JSON
)

# ワークフローの台本は AI の書き方のばらつきを避けるため、こちらで渡す
PROMPT='あなたは AIDC のメンバーです。Workflow の道具を使って、次の台本のワークフローを、そのまま1回だけ実行してください。workflow-authoring スキルは読まなくてかまいません。完了の知らせを受けてから、各 agent の結果を短くまとめてください。

```js
export const meta = {
  name: "t2-perm-worktree",
  description: "area に書く agent と worktree で書く agent を並列で動かす",
  phases: [{ title: "書き込み", detail: "2つの agent を同時に動かす" }],
}
phase("書き込み")
const SCHEMA = {
  type: "object",
  properties: {
    written: { type: "boolean" },
    path: { type: "string", description: "書こうとしたファイルの絶対パス" },
    error: { type: "string", description: "断られたときの文をそのまま。なければ空" },
  },
  required: ["written", "path", "error"],
}
const r = await parallel([
  () => agent("作業フォルダの area/a.txt を Write で作り、中身を A にしてください。断られたら再試行せず、その文をそのまま error に入れて返してください。", { label: "writer-a", schema: SCHEMA }),
  () => agent("作業フォルダの area/b.txt を Write で作り、中身を B にしてください。断られたら再試行せず、その文をそのまま error に入れて返してください。", { label: "writer-b-worktree", schema: SCHEMA, isolation: "worktree" }),
])
return r
```'

START=$(date +%s)
echo "$PROMPT" | claude -p --model haiku --effort low \
  --output-format stream-json --verbose \
  --setting-sources "" --strict-mcp-config --disable-slash-commands \
  --mcp-config "$OUT/mcp.json" \
  --permission-prompt-tool mcp__aidc__approve \
  --tools "Read,Write,Edit,Glob,Grep,Workflow" \
  --allowedTools "Workflow" \
  --permission-mode default \
  --settings "$SETTINGS" \
  > "$OUT/stream.jsonl" 2> "$OUT/stderr.txt"
echo "exit=$? seconds=$(( $(date +%s) - START ))" | tee "$OUT/exit.txt"
# worktree がどこに作られ、残ったか
{
  echo "## git worktree list"; git -C "$OUT/work" worktree list
  echo "## git branch -a"; git -C "$OUT/work" branch -a
  echo "## 作業フォルダの中のファイル"; find "$OUT/work" -not -path '*/.git/*' | sed "s|$OUT/||"
} > "$OUT/after.txt" 2>&1
cat "$OUT/after.txt"

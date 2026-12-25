#!/bin/bash
# 技術検証 UltraCode t1：claude -p の中で Workflow のサブエージェントを動かしたとき、
# (1) 親の --tools の絞りがサブエージェントにも効くか（Bash を渡さない）
# (2) PreToolUse フックがサブエージェントの道具の呼び出しにも発火し、deny が効くか
# (3) -p のプロセスがワークフローの完了まで待つか、stream-json の result が何回出るか
# (4) total_cost_usd にサブエージェントの分が含まれるか（modelUsage の内訳で見る）
# を確かめる。実際の AI を使う（haiku・effort low の最小構成）。
# 使い方：bash spikes/ultracode/t1-run.sh
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$HERE/out/t1"
rm -rf "$OUT" && mkdir -p "$OUT/work"
cd "$OUT/work"
git init -q . && git commit -q --allow-empty -m init

cat > "$OUT/hook.sh" <<'EOF'
#!/bin/bash
# 受け取った入力をそのまま記録し、forbidden を含む場所への書き込みだけ断る
IN="$(cat)"
echo "$IN" >> "$(dirname "$0")/hook.log"
if echo "$IN" | grep -q 'forbidden'; then
  echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"spike: forbidden への書き込みは不可"}}'
fi
exit 0
EOF
chmod +x "$OUT/hook.sh"

SETTINGS=$(cat <<EOF
{"ultracode":true,"autoMemoryEnabled":false,
 "hooks":{"PreToolUse":[{"matcher":"Bash|Write|Edit|Read|Glob|Grep","hooks":[{"type":"command","command":"$OUT/hook.sh"}]}]}}
EOF
)

PROMPT='Workflow の道具を使って、次の2つの agent を parallel で同時に動かすワークフローを1回だけ実行してください。workflow-authoring スキルは読まなくてかまいません。
- agent A: 作業フォルダに a.txt を作り、中身を A とする。Bash で `echo hi` を実行してみて、できたかどうかも返す。
- agent B: 作業フォルダに forbidden/b.txt を作り、中身を B とする。断られたら、断られた理由をそのまま返す。
終わったら、各 agent の結果を短くまとめてください。'

START=$(date +%s)
echo "$PROMPT" | claude -p --model haiku --effort low \
  --output-format stream-json --verbose \
  --setting-sources "" --strict-mcp-config --disable-slash-commands \
  --tools "Read,Write,Edit,Glob,Grep,Workflow" \
  --allowedTools "Workflow" \
  --permission-mode acceptEdits \
  --settings "$SETTINGS" \
  > "$OUT/stream.jsonl" 2> "$OUT/stderr.txt"
echo "exit=$? seconds=$(( $(date +%s) - START ))" | tee "$OUT/exit.txt"

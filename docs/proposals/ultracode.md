# 社員が UltraCode を使えるようにする（案）

- 状態：CEO の確認済み（2026年12月25日。6章の4つを決定）。要件定義書 v0.125（新しい Q127 と関係する Q）と開発計画（段階 M22、判断記録）に反映する。
- 対象：要件定義書 Q110・Q121（権限の持ち方・付け方）、Q123（権限プロンプト）、Q125（Claude Code の道具、「サブエージェントは呼んだ社員の道具を引き継ぐ」）、Q116（AIDC の考え方）、設定 › Claude Code、設定 › 実行管理、Q012、Q083・Q067（利用枠）、技術検証 T6。
- 目的：社員が1回の作業の中で、Claude Code の UltraCode（Workflow の道具でサブエージェントを並列・段階的に動かし、確かめ合いながら仕事を進めるモード）を使えるようにする。調査・レビュー・大きな書き換えなど、1人の社員の作業を網羅的・正確にしたいときに使う。

## 1. いまの形と困ること

AIDC は社員を `claude -p` で起動し、`--tools` で道具を `Read,Write,Edit,Glob,Grep`（部長は `Read,Glob,Grep`）に絞っている（`packages/engine/src/engine.ts` の `MANAGER_BUILTIN_TOOLS`・`MEMBER_BUILTIN_TOOLS`、`packages/agent/src/claude-code.ts` の `buildArgs`）。このため、社員は Workflow の道具を持たず、UltraCode を使えない。

部長とメンバーの関係は、T6 の結果どおり AIDC が別々に起動する方式のままにする（メンバーごとの停止・再開・許可・作業フォルダを分けるため）。この案は、それとは別に「1人の社員の1回の作業の中」で Workflow を使わせるもの。

## 2. 確認の結果

### 2-1. Claude Code 2.1.337 で確かめたこと（技術検証 UltraCode t1、`spikes/ultracode/t1-run.sh`）

| 確かめたこと | 結果 | 確度 |
|---|---|---|
| `-p` で Workflow を使えるか | `--tools` に `Workflow` を入れたときだけ使える。入れないと init の道具の一覧に出ない | 確認済み |
| UltraCode を常に有効にする方法 | `--settings` の `{"ultracode":true}` で有効になる。`--setting-sources ""` の下でも効き、`--effort` は社員の値のまま保てる（`--effort ultracode` は effort を xhigh に変えるため使わない） | 確認済み |
| プロンプトの「ultracode」の語 | `-p` の標準入力の文では効かない（人が打った入力だけが合図になる決まり） | 確認済み |
| 親の `--tools` の絞りがサブエージェントに効くか | 効く。Bash を渡さない社員のサブエージェントは「No such tool available: Bash」になった | 確認済み |
| PreToolUse フックがサブエージェントに効くか | 効く。フックの deny で書き込みが断られた。フックの入力に `agent_type: "workflow-subagent"` と `agent_id` が入るので、だれの操作か記録できる | 確認済み |
| `-p` のプロセスがワークフローを待つか | 待つ。完了の知らせ（`task_notification`）の後にもう1回 init が出て、`result` が2回続けて出てから終わる（t2 で届いた時刻を確かめた） | 確認済み |
| 利用量 | 2回の `result` の `total_cost_usd` は同じ値で、サブエージェントの分は入っていない。サブエージェントのトークン数は `task_progress`・`task_notification` の `usage.total_tokens` に出る | 確認済み |
| 同時に動く数 | 1つのワークフローで既定 min(16, CPU数−2)（この Mac では8）。最大1000件。`CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS` で変えられる。規模の目安は設定 `workflowSizeGuideline`（small・medium・large。強制ではない） | 確認済み（本体とドキュメント） |
| 対応するモデル | UltraCode は xhigh に対応したモデルだけ（Haiku 5.5 は通った）。Workflow の道具そのものはモデルによらず使える | 一部確認 |
| Pro プラン | Workflows は Pro では既定で off。`--settings` に `enableWorkflows:true` を入れれば有効になる見込み | 未確認 |
| サブエージェントの範囲外の操作が `--permission-prompt-tool` に回るか | 回る。`--permission-mode default`・`--allowedTools Workflow` の下で、サブエージェントの Write（書いてよい場所の中で、フックは通したもの）の確認が AIDC の確認の道具に届き、deny を返すとサブエージェントには道具のエラー（返した message の文）として返った。届く入力は親の確認と同じ `tool_name`・`input`・`tool_use_id`（と `_meta` の `claudecode/toolUseId`）だけで、`agent_id`・`agent_type` は入らない。だれの操作かは、同じ `tool_use_id` で先に届く PreToolUse フックの入力（`agent_type: "workflow-subagent"`・`agent_id`）と突き合わせて分かる。断った操作は1回目の `result` の `permission_denials` に入る（2回目には入らない） | 確認済み（t2、`spikes/ultracode/t2-run.sh`） |
| `isolation: 'worktree'` | 作業フォルダ（git）の中の `.claude/worktrees/wf_<実行のID>-<番号>/` に作られ、サブエージェントの `cwd` もそこになる（フックの入力の `cwd` で分かる）。相対の `area/b.txt` への Write は `.claude/worktrees/…/area/b.txt` になり、writeArea 相当のフック（作業フォルダ/area/ の外を deny）で断られた。ワークフローの完了後、worktree と枝は消え、空の `.claude/worktrees/` だけが残った | 確認済み（t2） |
| ワークフローの実行中にグループへ SIGINT を送ったとき | detached で起動し `-pid` に SIGINT を送ると、約0.8秒でプロセスが終わり、サブエージェントも止まった（その後に新しいファイルは書かれない）。MCP サーバーも SIGINT を受けて終わり、ps で残るプロセスはなかった。ただし終了コードは 0 で、出るのは保留されていた1回目の `result`（`subtype: "success"`、文は「起動しました」）だけで、`task_notification` は出ない。`task_started` の後に `task_notification` が来ないまま終わったら中断と扱う必要がある | 確認済み（t2、`spikes/ultracode/t2-sigint.mjs`） |
| 1回目の `result` が出る時刻 | ワークフローを起動した回の `result` は、その時点では出ず、完了の知らせと2回目の回が終わった後に、2回目の `result` と続けて出る（届いた時刻の記録で確認）。2回目の `result` には `origin: {kind: "task-notification"}` が付く。最後に `system` の `task_summary` が出ることがある。PreToolUse フックの matcher に `Workflow` を入れると、起動の入力（`script`。`meta` を含む）をフックで受け取れる | 確認済み（t2、`spikes/ultracode/t2-fixture.mjs`） |

### 2-2. AIDC の側でぶつかる所

| 場所 | いまの作り | UltraCode で困ること |
|---|---|---|
| `engine.ts` の実行の監視（`finished` の処理） | 最初の `result` で、報告済みの作業ならすぐ読むのをやめ、プロセスのグループを止める | 社員がワークフローの完了前に報告すると、裏のワークフローごと止まる。`result` が2回来るので、結果の文と料金を後の回で上書きする扱いを決める必要がある |
| `agent_runs.cost_usd` | `total_cost_usd` を記録 | サブエージェントの分が入らず、利用量が少なく出る |
| 並行数（`run.concurrency`・`run.perProject`） | claude のプロセス1本を1件と数える | プロセスの中のサブエージェントは数に入らない。利用枠を早く使う |
| タスク時間（`run.taskMinutes`、既定30分） | プロセス全体の時間 | ワークフローを含めて30分で止まる。長い調査では当たりうる |
| 確認の印（`op-confirm.ts` の `op_key`） | 知らない道具は入力の全文を印にする | Workflow の確認を出すなら、スクリプトの全文が印になり「今後も許可」が効かない |
| 記録済みの応答（`ReplayConnector`） | `parentToolUseId` の付いた道具は処理しない | ワークフローの中の書き込みは再生されない。試験用の記録を新しく作る必要がある |
| 指示文（`prompts.ts`） | 道具の使い方を権限ごとに段落で足す | Workflow の使い方（報告は完了の知らせの後、worktree を使わない、書いてよい場所を分ける）を足す必要がある |

## 3. 案

### 3-1. 持たせ方：権限の1つ「UltraCode」にする（推奨）

権限（capabilities）に `ultracode` を足す。WebSearch・WebFetch や Bash と同じく、アプリ全体の上限（設定 › Claude Code）、社員、プロジェクトの間だけの権限、権限の申請（メンバー→部長→CEO）の仕組みにそのまま乗る。

- 社員の項目（モデル・effort と同じ）にする案は採らない。配属中は変えられず、プロジェクトの間だけ持たせることもできないため。
- 役割の推奨（役割の道具）にも付けられる。ただし役割は流れから独立させる決まりのため、「この役割なら必ず使う」という前提は置かない。
- アプリ全体の既定は off。利用枠を多く使うため、CEO が設定 › Claude Code で on にしてから社員に付ける。

### 3-2. 権限があるときの起動のしかた

1. `--tools` に `Workflow` を足す（`Agent` は足さない。メンバーへの依頼は今までどおり AIDC が起動する）。
2. `--settings` に `"ultracode": true` を足す。Pro の利用者のために `"enableWorkflows": true` も入れる。
3. 規模の目安 `workflowSizeGuideline` を渡す。値は設定 › 実行管理の新しい項目「UltraCode の規模」（小・中・大、既定は小）から決める。同時に動く数は環境変数 `CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS` で抑える（既定4）。
4. ワークフローの起動そのものは、権限を付けたことを承認とみなして確認なしで許す（`--allowedTools` に `Workflow`）。起動したことは操作の記録に、ワークフローの名前・説明・段階（スクリプトの `meta`）で残す。
5. サブエージェントの道具の呼び出しは、親と同じ `--tools`・書いてよい場所・フック・サンドボックスの中に収まる（t1 で確認済み）。フックの記録では `agent_type` を見て「サブエージェントの操作」と分かるようにする。

### 3-3. 実行の監視と記録

- ワークフローが動いている間（`task_started` から `task_notification` まで）は、`result` が来ても読むのをやめない。結果の文は最後の `result` を使う。
- サブエージェントのトークン数（`task_notification` の `usage`）を実行記録に足す（保存データの版 37 で `agent_runs` に列を足す）。利用量の画面では「うちサブエージェント」として出す。
- タスク時間の上限は今のまま、ワークフローを含めたプロセス全体に効かせる。長い作業が要るときは CEO が設定 › 実行管理で延ばす。

### 3-4. 指示文（`prompts.ts`）

権限があるときだけ、次の段落を足す（スキルではなく仕組みと指示文に置く決まりに沿う）。

- 網羅的に調べる・確かめ合う価値のある作業で Workflow を使ってよい。小さな作業では使わない。
- `isolation: 'worktree'` は使わない。並列のサブエージェントには、書いてよい場所の中で重ならないファイルを割り当てる。
- ワークフローの完了の知らせを受けてから、結果を確かめて `submit_report` で報告する。完了の前に報告しない。
- 範囲外の操作が要るときの扱いは、今までどおり。

### 3-5. 対象の社員

部長とメンバーの両方に渡す（6-3 の決定）。部長のサブエージェントは部長と同じ読み取りの道具（Read・Glob・Grep）だけを持つため、計画づくりやレビューの下調べを並列にする使い方になる。作業そのもの（書き込み）は今までどおりメンバーに依頼する。相談役と案づくりには渡さない（道具を持たないため）。

## 4. 要件定義書と開発計画で直すこと

- 要件定義書 v0.125：新しい Q127「UltraCode」（持たせ方・起動のしかた・記録・指示文・対象）。Q110・Q121 の基本の権限に UltraCode を足す。Q125 の「サブエージェントは呼んだ社員の道具を引き継ぐ」に、Workflow のサブエージェントも同じであること（t1）を足す。設定 › Claude Code と設定 › 実行管理に項目を足す。Q083 に利用量の内訳を足す。Q116 の「Claude Code が行うこと」の表に UltraCode を足す。T6 の結果の後に、この案との関係（メンバーの起動のしかたは変えない）を1文足す。
- 開発計画：段階 M22 と作業リスト、判断記録に「UltraCode の持たせ方」「UltraCode の有効のしかた」「ワークフローの監視」を足す。

## 5. 進め方（段階 M22 の作業リスト）

| 段階 | 作業 | 完了の条件 |
|---|---|---|
| A | 要件定義書 v0.125 と開発計画を直す | CEO の確認 |
| B | 技術検証 t2：サブエージェントの範囲外の操作が `--permission-prompt-tool` に回るか、`isolation: 'worktree'` がフックで断られるか、タスク時間で止めたときにサブエージェントもグループごと止まるか | 結果を判断記録に残す |
| C | `packages/shared`・`permissions.ts`・`setting-values.ts`：権限 `ultracode` と、設定「UltraCode の規模」 | 単体試験 |
| D | `packages/agent`：`buildArgs` に Workflow と `--settings` の項目、`events.ts` で `task_started`・`task_notification`・`usage` を読む | 単体試験 |
| E | `engine.ts`：ワークフローの間は読むのをやめない、最後の `result` を使う、サブエージェントのトークン数を記録（保存データの版 37） | 単体試験・記録済みの応答の試験 |
| F | `prompts.ts`：権限があるときの段落 | 単体試験 |
| G | 画面：設定 › Claude Code・実行管理、社員の権限、利用量の内訳 | e2e |
| H | 実際の AI での確認（メンバー1人に UltraCode を付けて小さなプロジェクトを1回） | CEO の確認 |

## 6. CEO に決めてほしいこと

1. 持たせ方：(a) 権限の1つにする（推奨）、(b) 社員の項目にする（モデル・effort と並べる）。
   - 決定（2026年12月25日）。(a) 権限の1つにする。（選ばなかった案：(b) 社員の項目）
2. ワークフローの起動の確認：(a) 権限を付けたことを承認とみなし、起動ごとには聞かない（推奨）、(b) 起動のたびに受信箱で CEO が確認する。
   - 決定（2026年12月25日）。(a) 起動ごとには聞かず、操作の記録に残す。（選ばなかった案：(b) 毎回確認）
3. 対象：(a) まずメンバーだけ（推奨）、(b) 部長にも渡す。
   - 決定（2026年12月25日）。(b) 部長にも渡す。部長のサブエージェントは部長と同じ読み取りの道具（Read・Glob・Grep）だけを持つので、計画づくりやレビューの下調べを並列にする使い方になる。3-5 はこの決定に合わせて読み替える。（選ばなかった案：(a) メンバーだけ）
4. 規模の既定：(a) 小（5件未満、同時4件。推奨）、(b) 中（10件未満）。
   - 決定（2026年12月25日）。(a) 小。（選ばなかった案：(b) 中）

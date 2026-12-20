# Godot で 3D ゲームを作る（技術検証 M19 t1・t2）

- 状態：技術検証まで（2026年12月20日）。AIDC の変更は、CEOの判断を待つ（5章）。
- きっかけ：2026年12月19日に CEO が「3D ゲームは Unity か Godot で作る」と決めた（`docs/proposals/wishlist.md`）。Godot は本体 66MB・会員登録なし・コマンドで書き出せるため、先に確かめた。
- 試した版：Godot 4.8-stable（公式の GitHub のリリース。SHA512 を照らし合わせた）。本体 `Godot_v4.8-stable_macos.arm64.zip`（66MB）と書き出しのひな形 `Godot_v4.8-stable_export_templates.tpz`（1.35GB）を `spikes/m19/out/` に置いた（Git に含めない。/Applications には入れていない）。

## 1. GitHub・Expo との違い

GitHub と Expo は、アカウントの合言葉を AIDC が Keychain に預かり、AI に見せずに代わりに操作するため、AIDC に接続の設定が要る。Godot はアカウントも合言葉も要らず、社員が Bash で動かすだけなので、**接続の設定は要らない**。社員への案内（書き出しのコマンドなど）は、方針どおり CEO の Claude Code のスキル（または Godot 用の MCP）で渡せる。

## 2. 見本

`spikes/m19/sample.mjs`：回る立方体と、矢印キーで動く球。描画は Web で使える「Compatibility」（WebGL 2.0）。Web 用の書き出しは1スレッド（`variant/thread_support=false`）にし、ひな形はプロジェクトの中の `web_nothreads_release.zip` を指す（`custom_template/release`）。1スレッドなら、ブラウザが特別な設定（COOP/COEP）を求めない。

## 3. t1：書き出しとブラウザでの確認（サンドボックスの外。AI は使わない）

`node spikes/m19/t1-export.mjs`

- `Godot --headless --path <プロジェクト> --import` と `--export-release Web build/index.html` で、4〜7秒で書き出せた。`index.wasm` が約31MB、ほかは数百KB。
- AIDC のブラウザでの確認（`engine/src/browser.ts`）でそのまま開けた。画面を出さない Chrome でも WebGL 2.0 で描画でき、矢印キーで球が動いた（画面の写しとログで確認）。エラーなし。wasm の配信は対応済みで、AIDC の変更は要らない。

## 4. t2：社員のサンドボックスの中での書き出し（実際の Claude Code、haiku）

`node --experimental-transform-types spikes/m19/t2-sandbox.mjs <standard|wide> [darwin-tmp|godot-file|tmpdir]`。AIDC と同じ `fencePlan` で sandbox の設定を作り、check.sh を1回だけ実行させて、結果を作業フォルダのファイルから読んだ。

| サンドボックス | 追加 | 結果 |
|---|---|---|
| 作業フォルダだけ | なし | 書き出しは「成功」（終了コード0）と出るが、**中身が壊れる**（ブラウザで「project.binary が壊れている」で起動しない） |
| 作業フォルダだけ | TMPDIR を作業フォルダに向ける | 同じく壊れる（Godot は TMPDIR を見ない） |
| 作業フォルダだけ | Godot が書くファイル1つ（`…/T/tmpproject.binary`）だけ書ける | 同じく壊れる（まだないファイルは書ける場所に足せない模様） |
| 広い | なし | 同じく壊れる |
| **広い** | **Mac の決まった一時フォルダ（`getconf DARWIN_USER_TEMP_DIR`、`/var/folders/…/T/`）を書ける場所に足す** | **正しく書き出せ、ブラウザでの確認で描画・キー操作まで動いた** |

分かったこと：

- Godot は書き出しの途中で、設定のファイルを Mac の決まった一時フォルダ（`/var/folders/…/T/tmpproject.binary`）に書く。Claude Code はサンドボックスの中の一時フォルダを `/tmp/claude-<uid>`（TMPDIR）に向けるが、Godot はそれを見ない。どちらのサンドボックスでもこの場所は書けない。
- 書けないと、Godot は終了コード0のまま壊れたものを出す。社員は「書き出せた」と思い込むため、確かめ方（ブラウザでの確認）が要る。
- サンドボックス「広い」では、Godot はホームフォルダの `~/Library/Application Support/Godot` と `~/Library/Caches/Godot` にも書く（書ける）。「作業フォルダだけ」では書けず、エディターの設定を保存できないというエラーが出るが、書き出しには響かない。
- 書き出しのひな形は、プロジェクトの中の zip を指せば足りる。CEO が Godot のエディターで入れた場所（`~/Library/Application Support/Godot/export_templates/4.8.stable/`）は読めるはずだが、試していない。
- `動かしてみる` は同じく作業フォルダを配って開く仕組みで、試していない。

## 5. AIDC の変更の案（CEOの判断待ち）

Mac の決まった一時フォルダには、AIDC 自身の一時ファイルもある（GitHub への送信の準備 `aidc-push-*`、ブラウザでの確認の Chrome のプロファイル `aidc-chrome-*`、動かしてみる・iOS での確認の作業場所、アップデートの展開 `aidc-update-*`）。社員が書けると、送信する中身やアップデートを書き換えられるおそれがある。

| 案 | 内容 | よい点 | 気になる点 |
|---|---|---|---|
| **A（推奨）** | サンドボックス「広い」だけ、Mac の一時フォルダを書ける場所に足す。AIDC 自身の一時ファイルは、その中の AIDC 専用のフォルダにまとめ、そこは書かせない（書けない場所が優先する。M18 t3 W2）。「作業フォルダだけ」では Godot の書き出しはできないとし、社員には報告させる | 「広い」はもともとホームフォルダに書けるため、守りの崩れは小さい。Godot に限らず、同じ場所に書く道具（Xcode の道具など）にも効く | AIDC の一時ファイルの置き場を移す変更が要る（engine とデスクトップのアップデート） |
| B | 両方のサンドボックスで足す | 「作業フォルダだけ」でも Godot が使える | 「作業フォルダだけ」の意味（作業フォルダの外に書けない）が崩れる |
| C | 足さない。Godot はサンドボックスなしのプロジェクトか、サンドボックスの外での実行（毎回CEOの確認）で使う | AIDC の変更なし | 書き出しのたびに確認が届くか、守りのない設定が要る |

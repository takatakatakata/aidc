# Godot で 3D ゲームを作る（技術検証 M19 t1・t2）

- 状態：技術検証まで（2026年12月20日）。AIDC の変更は、CEOが案 A を選び、作った（6章。要件定義書 v0.113）。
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

## 5. AIDC の変更の案

Mac の決まった一時フォルダには、AIDC 自身の一時ファイルもある（GitHub への送信の準備 `aidc-push-*`、ブラウザでの確認の Chrome のプロファイル `aidc-chrome-*`、動かしてみる・iOS での確認の作業場所、アップデートの展開 `aidc-update-*`）。社員が書けると、送信する中身やアップデートを書き換えられるおそれがある。

| 案 | 内容 | よい点 | 気になる点 |
|---|---|---|---|
| **A（推奨）** | サンドボックス「広い」だけ、Mac の一時フォルダを書ける場所に足す。AIDC 自身の一時ファイルは、その中の AIDC 専用のフォルダにまとめ、そこは書かせない（書けない場所が優先する。M18 t3 W2）。「作業フォルダだけ」では Godot の書き出しはできないとし、社員には報告させる | 「広い」はもともとホームフォルダに書けるため、守りの崩れは小さい。Godot に限らず、同じ場所に書く道具（Xcode の道具など）にも効く | AIDC の一時ファイルの置き場を移す変更が要る（engine とデスクトップのアップデート） |
| B | 両方のサンドボックスで足す | 「作業フォルダだけ」でも Godot が使える | 「作業フォルダだけ」の意味（作業フォルダの外に書けない）が崩れる |
| C | 足さない。Godot はサンドボックスなしのプロジェクトか、サンドボックスの外での実行（毎回CEOの確認）で使う | AIDC の変更なし | 書き出しのたびに確認が届くか、守りのない設定が要る |

## 6. 作ったもの（案 A。2026年12月20日にCEOが選んだ）

- AIDC 自身の一時ファイルを、一時フォルダの中の `aidc-own` にまとめた（`engine/src/temp.ts` の `ownTmp`・`ownTmpDir`）。GitHub への送信の準備、ブラウザでの確認の Chrome、動かしてみる、iOS での確認、アップデートの展開が対象。
- サンドボックス「広い」で、Mac の決まった一時フォルダ（`macTempDir`）を書ける場所に足し、`aidc-own` は書けない場所に足した（`fencePlan`）。「作業フォルダだけ」は変えない。
- 指示文・設定 › Claude Code・使い方の「広い」の説明に、Mac の一時フォルダを足した。
- 確かめ：実際の Claude Code（haiku）で、AIDC と同じ設定のまま t2 をやり直した。「広い」では Godot が正しく書き出せ（ブラウザでの確認で描画とキー操作まで動いた）、Mac の一時フォルダには書け、`aidc-own` には書けなかった（Operation not permitted）。「作業フォルダだけ」では、どちらにも書けず、Godot の書き出しは壊れたまま（意図どおり）。
- 残り：「作業フォルダだけ」で Godot の書き出しが壊れることは、社員にはエラーの文（`Couldn't save project.binary`）でしか分からない。Godot の使い方は CEO の Claude Code のスキルで渡す方針のため、スキルに「書き出したらブラウザでの確認で開いて確かめる」「`project.binary` のエラーが出たらサンドボックス「広い」が要ると報告する」を書いておくとよい。

## 7. iOS（技術検証 M19 t3・t4。2026年12月20日）

目的：社員が作った Godot のゲームを、まずシミュレーターで、いずれ CEO の iPhone（実機）で動かせるか。

- t3（`node spikes/m19/t3-ios.mjs`）：Godot で iOS 用（Xcode のプロジェクトだけ。`application/export_project_only=true`）に書き出せた。アイコンと「ETC2/ASTC のテクスチャ圧縮」が要る（`ios-sample.mjs`）。
- **シミュレーター用には組み立てられない**：公式のひな形（4.8）のシミュレーター用の部品が食い違っている。Godot 本体（`libgodot`）は x86_64（Intel）だけ、同梱のアクセシビリティの部品（AccessKit）は arm64 だけで、どちらの向きで組み立てても足りない記号が出てつながらない。Godot の公式の説明では、Apple シリコンのシミュレーター用の部品は、Godot を元のプログラムから組み立てて作るもの（`scons platform=ios target=template_debug ios_simulator=yes arch=arm64`）で、シミュレーターで使える描画は Compatibility だけ。
- そのため、①（シミュレーターで 3D が描けるか）と③（閉じ込めたシミュレーターで開けるか）は確かめられなかった。
- **実機向けには組み立てられる**：署名なし（`CODE_SIGNING_ALLOWED=NO`）の実機向けは、5秒ほどで組み立てられた（作業場所は約370MB）。
- t4（`node --experimental-transform-types spikes/m19/t4-xcodebuild.mjs wide`）：実際の Claude Code（haiku）に、AIDC と同じサンドボックス「広い」の設定のまま、Godot の iOS 用の書き出しと `xcodebuild` の実機向けの組み立てをさせ、**通った**（②）。サンドボックスの中ではシミュレーターの仕組み（CoreSimulator）につながれないという警告が出るが、実機向けの組み立てには響かない。「作業フォルダだけ」では通らない。
- 署名と iPhone へのインストールは、合言葉の置き場（キーチェーン）を社員に読ませないため、社員ではなく AIDC が行う形になる。

### シミュレーターまでの道（CEOの判断待ち）

| 案 | 内容 | 懸念 |
|---|---|---|
| S1 | Godot を元のプログラムから組み立て、Apple シリコンのシミュレーター用の部品を作る（Godot の版を上げるたびに作り直す） | 組み立てに数十分と数GBの空きが要る（いまの空きは約4GB）。シミュレーターの描画は Compatibility だけ |
| S2 | シミュレーターは飛ばして実機へ進む。遊び方の確かめは Web 版（ブラウザでの確認）で行い、iPhone での見た目と操作は実機で CEO が確かめる | 署名を AIDC が預かる仕組みが要る（Xcode に CEO の Apple ID でログインし、AIDC が `xcodebuild -allowProvisioningUpdates` で署名して `devicectl` で入れる形が候補） |

## 8. 実機（技術検証 M19 t5。2026年12月20日）

CEOが「シミュレーターを飛ばして実機へ」（7章の S2）を選び、Xcode へのログイン、iPhone のペアリングとデベロッパモードを済ませ、開発者アカウントに作ることを許した。

`node spikes/m19/t5-device.mjs A`・`B`（チームの ID・端末の名前・証明書の名前は出力で伏せる）

- A：AIDC が作った見本のプロジェクトを、Xcode の自動署名（`-allowProvisioningUpdates -allowProvisioningDeviceRegistration`）で組み立てた。開発用の証明書（Apple Development）、iPhone の登録、チーム共通の開発用プロファイル（`iOS Team Provisioning Profile: *`。どのアプリの ID にも使える。期限は1年）が用意され、約11秒で組み立てられた。
- B：署名なしで組み立てたもの（社員が作る形）を写し、A のプロファイルを `embedded.mobileprovision` として入れ、中の部品から順に `codesign` で署名した。アプリの ID は署名の権利（entitlements）の `application-identifier` で決める。署名の確かめ（`codesign --verify --deep --strict`）が通った。
- A・B とも、`xcrun devicectl device install app` で入れ、`device process launch` で起動できた（数秒）。
- CEO が iPhone で確かめた：立方体はなめらかに回った（描画は Compatibility）。球は矢印キーで動く作りのため、キーのない iPhone では動かない（タッチでの操作はゲームの側で作る）。
- 分かったこと：社員はサンドボックスの中で署名なしの実機向けまで組み立て、AIDC は出来上がったアプリに署名して入れるだけにできる。社員の書いた組み立ての処理（Xcode の Run Script など）を、署名の鍵があるサンドボックスの外で動かさずに済む。
- 注意：xcodebuild のログには、署名の証明書の名前（CEO の名前を含む）が出る。AIDC が記録や画面に出すときは伏せる。

## 9. 段階A：AIDC の「iPhone に入れる」（2026年12月20日）

作ったもの（要件 Q122 (9)、開発計画 M19）：

- 部長は `set_launch` の `kind: "ios"` で、署名なしで組み立てた `.app` を添える。AIDC は組み立てずに中身を確かめる（実機向けの arm64 か、シミュレーター向けでないか、2GB まで、拡張・ウォッチのアプリがないか、外を指すリンクがないか）。
- プロジェクトの詳細の「iPhone に入れる」（PC だけ）：準備の確かめ → 必要ならプロファイルの用意 → 写しを作り ID を書き換えて署名 → `devicectl` で入れる → 起動。業務履歴に残す。
- 設定 › アクセス権限の「iPhone に入れる（Xcode）」：Xcode、チームの種類、証明書とプロファイルの期限、つないだ iPhone の様子と、足りないものの直し方。名前・ID は出さない。
- Godot の使い方のスキルの下書き：`docs/skills/godot/SKILL.md`（CEO が `~/.claude/skills/godot/` に入れる）。

実機での確認（`spikes/m19/t6-setup.mjs`・`t6-device.mjs`。AI は使わない）：

| 確かめたこと | 結果 |
|---|---|
| 準備の様子の読み取り | 約0.1秒。有料のチーム、証明書とプロファイルの期限、iPhone 17（ペアリング・デベロッパモード・接続）を読めた。出力に名前・ID は出ない |
| 見本の Godot のゲームを署名なしで組み立て、AIDC の部品で入れる | 書き出し6秒、組み立て6秒、`.app` 89MB。確かめ → 署名0.4秒 → 取り付け1.5秒 → 起動。プロジェクトごとの ID で iPhone に入り、動いた |
| プロファイルが iPhone を含まないことにして入れる | AIDC の見本のプロジェクトで Xcode の自動署名が動き（約6秒）、そのあと署名・取り付け・起動まで通った |
| Godot の Web 版（wasm 約31MB）を動かしてみるで開く | PC の別の窓と、スマホの画面の枠の中（Chromium での代用）で、手直しなしに描けた（`e2e/godot-try.spec.ts`。Godot の書き出しがある Mac でだけ動く） |

残り：段階の終わりの確認（実際の AI で、タッチで遊べる小さな 3D ゲームを Godot で作らせ、Web 版と iPhone で遊ぶ）。本物の iPhone の Safari での Web 版も、そこで確かめる。社員が Godot の本体と書き出しのひな形を手に入れる道（Homebrew か、CEO が入れるか）も、そこで決める。

## 10. CEO が入れた Godot を社員が使えるか（技術検証 M19 t7。2026年12月20日）

CEO の方針（2026年12月20日）：Godot は CEO が入れてよい（/Applications など）。AIDC は使える状態かを確かめて示し、使える状態なら社員に使わせる。Godot の使い方のスキルは必須とし、AIDC が中身を持って Godot の確かめの欄に示し、編集はできないものにする。

確かめ方（`spikes/m19/t7-installed.mjs`）：自己完結でない Godot 4.8 の本体と、Godot の「Manage Export Templates」が置く場所（`~/Library/Application Support/Godot/export_templates/4.8.stable/`）のひな形で、プロジェクトにひな形の場所を書かずに、サンドボックス「広い」の中の実際の Claude Code（haiku）に書き出しと組み立てをさせた。ホームフォルダに作ったものは終わったら消した。

| 確かめたこと | 結果 |
|---|---|
| 版の読み取り | `--version` は `4.8.stable.official.…`。頭の3つ（`4.8.stable`）がひな形のフォルダの名前と一致する |
| Web・iOS への書き出し | 通る。決まった場所のひな形を読めた。`get_system_ca_certificates` のエラーが出るが、キーチェーンを読めず内蔵の証明書に切り替えた知らせで、書き出しには影響しない（サンドボックスの外と同じ大きさ） |
| Godot がホームフォルダに書くもの | `~/Library/Application Support/Godot`（設定など）と `~/Library/Caches/Godot`。「広い」はホームフォルダに書けるため通る |
| 社員の `xcodebuild`（署名なし） | **通るかどうかが、そのとき動いている ibtoold で決まる**。下を参照 |

ibtoold の問題：
- Xcode は、画面の部品（storyboard）と画像の入れ物（xcassets）の組み立てを、常駐の道具 ibtoold に頼む。ibtoold は頼んだ処理から切り離されて残り、ほかの組み立てにも使い回される。
- サンドボックスの中で最初に起動した ibtoold は、サンドボックスの制限を引き継ぐ。シミュレーターの仕組みにつながらず、書ける場所も狭いため、組み立てが「iOS 26.2 Platform Not Installed」「Failed to write … asset symbols」で失敗する。しかも、そのあとの**サンドボックスの外の組み立て（CEO 自身の Xcode を含む）まで失敗する**（ibtoold を止めると直った）。AIDC のサンドボックス（sandbox-exec）でも同じだった。
- サンドボックスの外で起動した ibtoold が動いていれば、サンドボックスの中の組み立ても通る（t4 が通ったのはこのため）。
- 先にサンドボックスの外で ibtoold を起動しておき、そのあと AIDC のサンドボックス（書けるのは写しと一時フォルダだけ、外への通信なし）の中で組み立てると、通り（約6秒）、あとの外の組み立ても壊れなかった。

案：社員は Godot で Xcode のプロジェクトまでを書き出し、`xcodebuild` は動かさない。組み立ては「iPhone に入れる」の中で AIDC が行う（写しを作り、ibtoold をサンドボックスの外で用意してから、AIDC のサンドボックスの中で署名なしに組み立て、確かめて、署名して入れる）。

## 11. 段階B（2026年12月20日）

- Godot の確かめ：`/Applications/Godot.app` か `~/Applications/Godot.app` の本体の `--headless --version`（何も書かず 0.15 秒）と、`~/Library/Application Support/Godot/export_templates/<版>/` の `web_nothreads_release.zip`・`ios.zip`。設定 › アクセス権限の「Godot」に示す。
- スキル「godot」は AIDC の版の中に持つ（`packages/engine/src/godot-skill.ts`。段階Aの下書き `docs/skills/godot/SKILL.md` は消した）。起動のたびに、社員に渡すプラグイン aidc-tools の中に `skills/godot/SKILL.md` として書く。CEO の同じ名前のスキルより AIDC のものを使う。
- 組み立て（`spikes/m19/t8-build.mjs`）：Godot が書き出した Xcode のプロジェクト（約 420MB、複製で写す）を、AIDC のサンドボックスの中で約 8 秒で組み立て、署名して入れるまで 12.5 秒。組み立ての前後に ibtoold を止め、あとに残らなかった。そのあとの外の組み立ても通った。
- AIDC の組み立てのサンドボックスは「すべて許し、書き込みと通信を断る」形にした（Xcode はシミュレーターの仕組みなど多くの OS の部品を使い、AIDC の動かしてみるの「すべて断る」形では動かないため）。書けるのは写しと Mac の一時フォルダ（AIDC 自身のものを除く）。一時フォルダは、ibtool と ibtoold のやり取りのファイルが置かれるため要る。ログイン情報の置き場と AIDC の保存データは読ませない。
- 止める IBAgent は、ibtoold が起動したものだけにした（Xcode の画面の編集が使う IBAgent は止めない）。

## 12. 段階の終わりの確認と段階C（2026年12月20日）

段階の終わりの確認（実際のAI。v0.1.37）：部署が Godot 4.8 でタッチの 3D ゲーム「くらげころころ」を作った。約2時間20分、社員の起動20回、差し戻し1回。Web 版の試験22項目が合格し、CEO が「動かしてみる」と「iPhone に入れる」で遊んで完了を承認した。社員のトラブル記録（10件）から、次のことが分かった。

| 分かったこと | 起きたこと | 段階Cの直し |
|---|---|---|
| ブラウザでの確認でドラッグができない | 社員がページの中で mousemove を作って試したが、Godot の Web 版は動きを `pointermove` で受けるため届かない。届かせる1文を `html/head_include` に足し、本番の Web 版にも入った | ドラッグとタッチを Chrome への本物の入力（CDP の `Input.dispatchMouseEvent`・`Input.dispatchTouchEvent`）として送る。タッチの手順があるときは、開く前にタッチの画面として見せる（`Emulation.setTouchEmulationEnabled`） |
| 画面の写しが作業フォルダに残る | `browser-check/` の写しを Godot が取り込み、書き出しに入りかけた（レビューの必須の指摘）。完了のあとも176枚が残った | 写しを `.aidc-cache/browser-check/`・`.aidc-cache/ios-check/` に置く（隠しフォルダのため Godot は取り込まず、中の `.gitignore` で Git にも入らない） |
| Web 版で日本語が「□」になる | Godot の標準のフォントに日本語の字がなく、Web では OS の字で補えない。今回は画面の文字を英字にした | スキルに、同梱が許された日本語のフォントを入れる手順（入れないなら英字） |
| 書き出しの記録に ERROR | スキルの書き出しの設定のひな形に `include_filter`・`exclude_filter` がなかった | ひな形に足す |
| 書き出しが書き出したものを取り込む | `build/` の中に `.import` ができた | 書き出し先に `.gdignore` を置いてから取り込む |
| set_launch の返事の言い過ぎ | iOS の項目でも「AIDC が組み立てられることを確かめました」と返し、部長がそのまま完了の報告に書いた | 種類ごとに、確かめた範囲だけを返す |
| シミュレーター | ひな形のシミュレーター用の部品は x86_64 だけ（t3 と同じ）。社員は確かめられず、CEO に手順を渡した | 変えない（実機で確かめる） |

技術検証 t9（`spikes/m19/t9-drag.mjs`）：前回のゲームの Web 版の写しから細工の1文を外し、ブラウザでの確認のドラッグとタッチで動かした。390×844 で、指で START を押すとゲームが始まり、マウスのドラッグでくらげが右へ、指でなぞると左へ転がった。ページが受けた出来事はすべて本物（`isTrusted`）。

あわせて、エンジンの既定で Godot を確かめないようにした（アプリだけが GodotChecks を渡す）。CEO の Mac に Godot が入ったことで、単体試験がその Mac の Godot に左右されていた。

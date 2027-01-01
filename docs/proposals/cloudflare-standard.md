# Cloudflare を、Claude Code の標準の機能で使えるようにする（調査と計画の案）

- 状態：第1版（2027年1月1日）。CEO の確認待ち。まだ何も入れておらず、登録もしていない。
- 対象：開発計画 M26（公開）。サービスの選び方と、公開するアプリの決まりは [public-server.md](public-server.md)、標準の機能を使う方針は [claude-standard.md](claude-standard.md)。
- 調べ方：公式の説明と、公開されているプログラムを読んだ（7章）。動かして確かめてはいない。

## 1. 結論

**AIDC に Cloudflare 専用の接続は作らない。** 公式のプラグインとコマンドで、作る・試す・公開する・見張るの全部に当たるものがある。普段の Claude Code でも、AIDC の社員でも、同じ使い方になる。

| すること | 使うもの | Cloudflare へのログイン |
|---|---|---|
| 作り方を知る | 公式プラグインのスキル（25個。部屋ごとのサーバー、`cf` の使い方など） | 要らない |
| この Mac で試す | 公式のコマンド `cf`（`cf dev`、`cf build`） | 要らない |
| 試す場所・本番に公開する | `cf previews deploy`、`cf deploy` | 要る（公開に要る権限だけ） |
| 記録や状態を見る | 公式プラグインの MCP | 要る（見るだけの権限） |

足りないのは、AIDC の側の小さな用意だけ（3章）。自分たちでスキルを作る必要は、いまのところない。

## 2. 安全の考え方

**見る窓口と、公開する窓口を分ける。**

| 窓口 | 分かったこと | 決め方 |
|---|---|---|
| MCP | `search`（操作を探す）、`docs`（説明を探す）、`whoami`（だれか）、`execute`（実行）などに分かれる。`execute` は1つで、見ることも消すこともできる | つなぐときに**見るだけの権限**を選ぶ。許可ルールでは、`execute` の中身までは分けられない |
| MCP の `submit_feedback` | Cloudflare に意見を送る操作 | 許可ルールで**禁止**にする |
| `cf` のコマンド | 2,900以上の操作ができる。ログインは Mac のキーチェーンの鍵で暗号化して置くのが既定。ログインのときに権限を絞れる | 外で動かすのは公開の2つだけにし、**確認**を付ける。ほかの `cf` はサンドボックスの中で動くので、ログインを読めず、Cloudflare を変えられない見込み |

公開のコマンドは、`--prebuilt`（組み立て済みのものを送る）を付けた形だけを許す。付けないと、送る前の組み立てで、社員が書いた設定のプログラムもサンドボックスの外で動くため。

残る弱い所：`cf` は、プロジェクトに入れた `cf` があればそちらを動かす。社員がその中身を書き換えると、サンドボックスの外で動く。Expo の `eas` と同じ種類の弱さで、AIDC 専用の Cloudflare のアカウントと、絞った権限で被害を小さくする。

## 3. AIDC に足すもの

| 足すもの | 理由 |
|---|---|
| 許可ルールで選べる用途「Cloudflare に公開」（`cf deploy --prebuilt *`、`cf previews deploy --prebuilt *`）と、その注意書き | Expo などと同じ形で選べるようにする |
| 社員のコマンドに読ませない場所へ、`cf` のログインの置き場（`~/.config/cloudflare` など）を足す | いまの一覧に入っていない |

プラグインと MCP を社員に渡す仕組みは、M27 の段階C でできている。

## 4. 進め方

| 順 | すること | CEO がすること | 終わりの目安 |
|---|---|---|---|
| 1 | この Mac だけで○×ゲームを小さく作る。AIDC のサンドボックスとプレビュー、ブラウザ2つ、iPhone でつながるかを見る | `cf` などのダウンロードを認める | 2人で対戦でき、起動し直しても盤面が残る |
| 2 | 公式プラグインのスキルが社員に届くかを見る。届いたら、社員に4章の直し（public-server.md）を入れて作らせる | Claude Code にプラグインを入れる | 社員が自分だけで作り、試し終える |
| 3 | AIDC に3章の2つを足す | — | 試験が通る |
| 4 | Cloudflare の試す場所に出し、2人で確かめてから本番に出す | 登録し、MCP と `cf` にログインする。公開のたびに承認する | 外の回線の iPhone から遊べる |
| 5 | 記録を見る、前の版に戻す、止める、費用の上限を決める | 止め方を一度試す | 手順が README にある |

1 でつまずいたら、3 を先にするか、Cloudflare の試す場所での確認に切り替えるかを選ぶ。

## 5. CEO に決めてほしいこと

| # | 決めること | 選択肢 | 推奨と理由 |
|---|---|---|---|
| 1 | 本番への公開のしかた | ①社員が `cf deploy` を使い、CEO がそのつど承認する ②GitHub にタグを送ると GitHub Actions が公開する | ①。普段の Claude Code と同じ形で、GitHub の契約に左右されない。公開の前に人の承認で止める GitHub の設定は、非公開のリポジトリでは企業向けの契約が要る。テストを必ず通す、複数人で直すなどが要るようになったら②に移す |
| 2 | 1 の試作を始めるか | 始める／待つ | 始める。登録も費用も要らず、合わなければここで分かる |

## 6. 前の案から直したこと

- **費用の上限：** 「有料を自動で止める機能は見つからなかった」と書いたのは誤り。Workers と Durable Objects に、金額の上限を決めて止める設定がある。ただし、つながったままの WebSocket のやり取りと保存の料金は止まらず、請求の最大額は保証されない。アプリの側の制限と合わせて使う。
- **MCP の確認：** 「AIDC は MCP の操作を1つずつ確認しない」は、M27 の段階C で変わった。操作ごとに許可・確認・禁止を選べる。
- **公開のしかた：** GitHub の接続のリリースを使う案から、5章の①に変える。

## 7. 調べたページ（2027年1月1日）

- [公式プラグイン](https://github.com/cloudflare/skills)、[MCP](https://developers.cloudflare.com/agents/model-context-protocol/cloudflare/servers-for-cloudflare/)
- `cf`：[AI から使うとき](https://developers.cloudflare.com/cf/agents/)、[ログイン](https://developers.cloudflare.com/cf/get-started/)、[作る・公開する](https://developers.cloudflare.com/cf/projects/)、[プログラム](https://github.com/cloudflare/cf)（1.4.0。Node.js 22.19 以上が要る。この Mac は 24.20）
- [権限](https://developers.cloudflare.com/workers/authorization/)、[費用の上限](https://developers.cloudflare.com/billing/manage/spend-management/)、[Durable Objects の上限](https://developers.cloudflare.com/durable-objects/platform/spend-management/)、[試す場所](https://developers.cloudflare.com/workers/previews/)
- GitHub：[公開の前の承認の条件](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments)

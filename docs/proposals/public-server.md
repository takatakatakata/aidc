# 作ったアプリを、用意したサーバーで公開する（案）

- 状態：段階A の案、第4版（2026年12月31日）。CEO の確認待ち。6章を決めてもらい、決まったら段階B を始める。
- **2027年1月1日の変更：** Cloudflare の使い方（3章）は、[cloudflare-standard.md](cloudflare-standard.md) の案に置き換える。食い違うときはそちらを正とする。費用の上限の記述も直した。
- 版の経緯：第1版と第3版は Render、第2版は AWS を勧めた。どれも、M25 で作った「自分のサーバー」の形を前提にしていた。M25 では、ほかの作り方があることを CEO に示していなかった。第4版では、その前提を外し、作り方から選び直す。
- 対象：要件定義書 Q112（接続）、開発計画 M26。もとになる話は `realtime-app.md`（M25）。
- 調べ方：各サービスの公式の説明を2026年12月31日に読んだ（7章）。契約・登録はしておらず、実際に置いて確かめてはいない。

## 1. 結論

- **Cloudflare**（Workers と Durable Objects）を勧める。チャットも対戦も1つの作り方で作れ、無料から始められ、眠らない。
- いまの○×ゲームのサーバーは作り直す。画面と、WebSocket を使うことは変わらないので、M25 で確かめたブラウザ・iPhone・iPad・Unity のつなぎ方は生かせる見込み。
- ログインと履歴が中心のアプリを作るときは、Supabase を候補にする。

## 2. 4つの作り方

| | 仕組み | 例え |
|---|---|---|
| ア 機能を借りる（Firebase、Supabase） | アプリがサービスのデータベースに直接書き、変わった内容がほかの人に届く | 共有の掲示板を借りる |
| イ 部屋ごとの小さなサーバー（Cloudflare） | 部屋ごとに、進行役のプログラムと保存場所が1つずつできる | 部屋ごとに進行役が付く貸会議室 |
| ウ 自分のサーバーを預ける（Render、Railway、Fly.io） | 作ったサーバーを1台、そのまま動かす | 店を1軒借りて、自分で切り盛りする |
| エ 部品を組み合わせる（AWS、Google Cloud） | サーバー・入口・保存場所を選んで組み立てる | 土地を借りて建物から建てる |

### 得意・苦手・できないこと

| | 得意 | 苦手 | できないこと |
|---|---|---|---|
| Firebase | チャット、通知、ログイン、電波が切れても使えるアプリ。iPhone・Android・Unity の公式の部品がある | 複雑な検索。ほかへの移し替え | 自分のプログラムを常に動かしておくこと。無料のまま審判役のプログラムを置くこと（有料の登録が要る）。リアルタイム用のデータベースを東京に置くこと（近くはシンガポール） |
| Supabase | ログイン、履歴、検索のあるチャットや業務アプリ。データは標準的な形（PostgreSQL）で、移しやすい。東京に置ける | 1秒に何度も動くゲームの進行役 | 審判役のプログラムを長く動かし続けること（無料は150秒、有料は400秒まで）。無料のまま放置すること（1週間使わないと止まる） |
| Cloudflare | 部屋で分かれるチャット、対戦、共同編集。審判役と保存が部屋ごとに付く | 全部の部屋をまたぐ検索や集計（別のデータベースを足す）。ほかへの移し替え | 利用者のログインを標準の機能だけで済ませること（別に足す）。普通の Node.js のサーバーをそのまま Durable Objects で動かすこと。1つの部屋を何台にも分けること |
| Render など | 作り方が自由。普通の Node.js がそのまま動き、移しやすい | 人が増えたときの台数の追加（部屋の置き場所を自分で作る） | 無料で眠らせずに動かすこと（Render）。ログイン・履歴が始めから付いていること |
| AWS など | ほぼ何でも作れる。大人数、会社の決まりへの対応 | 設定の多さ、小さなアプリでの費用 | この規模で、安く手軽に続けること（今回の構成で月40ドルから） |

どれを選んでも難しいもの：格闘や銃撃のように、1秒に何十回も位置を合わせるゲーム。WebSocket は届く順番を守るため、1つ遅れると後ろも待つ。こうしたゲームには専用の仕組み（Photon など）を別に検討する。

### 作りたいもの別

| 作るもの | Firebase | Supabase | Cloudflare | Render など |
|---|---|---|---|---|
| チャット（履歴・ログインあり） | ◎ | ◎ | ○ ログインを足す | △ 両方とも足す |
| 部屋を作って2人で遊ぶ（○×・カード・将棋） | △ 審判役が有料 | ○ | ◎ | ○ |
| 動きのある対戦（1秒に10〜20回） | △ | △ | ○ | ○ |
| 共同編集・ホワイトボード | ○ | ○ | ◎ | ○ |

◎ 向いている、○ できる、△ 工夫や追加が多い。公式の制限から判断したもので、作って比べた結果ではない。

### 費用と運用

| | Firebase | Supabase | Cloudflare | Render |
|---|---|---|---|---|
| 無料の範囲 | 同時に100人（Realtime Database） | 同時に200人。1週間使わないと止まる | 1日10万回の呼び出し（届いた文は20通で1回） | 15分で眠り、約1分待つ |
| 有料 | 使った分 | 月25ドルから | 月5ドルから、使った分 | 月7ドルから |
| 使いすぎたとき | 無料は止まる。有料の上限の機能は、データベースが対象に挙がっていない | 上限の機能が始めから有効 | 無料は止まる。有料も上限を決めて止められる（つながったままのやり取りと保存の料金は止まらない） | カードなしなら止まる |
| AI から使う公式の窓口（MCP） | あり | あり（本番は必要なときだけ、見るだけでつなぐよう案内） | あり | あり |
| Mac の中で試す | できる。Java が要る | できる。Docker が要る | できる。追加の大きな道具は要らない | そのまま動く |

### Cloudflare を勧める理由
- AIDC で作りたいもの（チャットと対戦）の両方を、同じ作り方で作れる。
- サーバーが審判役になれるので、対戦で勝ち負けをごまかされにくい。
- 部屋ごとに分かれるため、部屋が増えても作り直さずに済む。部屋は、最初に開いた人の近くにできる。
- 無料の範囲で眠って1分待つことがなく、超えても止まるだけで請求にならない。
- Durable Objects を Mac の中で動かす公式の道具がある（`cf`。これまでの wrangler の後継で、公式が新しいものにはこちらを勧めている）。

### Cloudflare の弱い所
- 作り方が独自で、ほかの会社に移すにはサーバーの部分を書き直す。ゲームの決まりごとのプログラムを分けておき、書き直す量を減らす。
- ログインは別に足す。
- 有料にしたあとの費用の上限の設定は、請求の最大額を保証しない。アプリの側の制限（5章）と合わせて守る。
- AIDC のプレビューで `cf` が動くかは、まだ確かめていない。動かないときは、AIDC を直すか、Cloudflare に作る試す場所で確かめるかを選ぶ。

## 3. 進め方（段階B）

1. **この Mac だけで試す**：○×ゲームのサーバーを Cloudflare の形で小さく作り、AIDC のプレビュー、ブラウザ、iPhone でつながるかを確かめる。登録は要らない見込み。
2. 社員が、4章の直しを入れて作り直す。
3. CEO が GitHub と Cloudflare に登録する。
4. 部長がバージョンタグを付けようとすると、AIDC が CEO に承認を求める。承認すると、GitHub Actions がテストを通して公開する。
5. 社員が、公開した画面といまの版を確かめて報告する。

GitHub には、Cloudflare の鍵を秘密の値として CEO が登録する。鍵は Workers の公開に要る権限だけにし、AIDC 専用の Cloudflare のアカウントを使う。社員に公開の仕組みのファイル（`.github/workflows/`）は変えさせず、最初に1回だけ CEO が貼り付ける。

前の版に戻す機能はあるが、Durable Objects の種類を足したり消したりした前には戻せない。その変更は、ほかの変更と分けて公開する。

### 公式のプラグインと、AIDC の専用の接続（段階C）

Cloudflare は Claude Code 用の公式のプラグインを出している。中身は、作り方の知識（スキル）と、Cloudflare を操作する窓口（MCP）。AIDC は、CEO が Claude Code に入れたプラグインを社員に使わせられる（要件 Q125）。

| すること | 使うもの | 理由 |
|---|---|---|
| 正しい作り方を知る | プラグインのスキル | 公式が更新する。AIDC で作り直す意味がない |
| 記録や動いているかを見る | プラグインの MCP（見るだけの権限でつなぐ） | つなぐときに権限を選べる |
| 本番に公開する | GitHub の接続のリリース | CEO の承認、鍵を社員に見せないこと、記録がすでにそろっている |
| 前の版に戻す | 前の版を GitHub から公開し直す。急ぐときは CEO が Cloudflare の画面で戻す | 同じ |

MCP に書き込みの権限は渡さない。この MCP は「実行する」道具1つで、公開も削除も行う。AIDC は、社員に許可した MCP の操作を1つずつ確認しないため、削除だけを止めることができない。

このため、**Cloudflare 専用の接続は、いまは作らない**。上の形で運用して、足りない操作がはっきりしたときだけ作る。AIDC から起動した社員がプラグインの MCP に実際につながるかは、段階B で確かめる。

## 4. ○×ゲームで直すこと

サーバーは Cloudflare の形に作り直す（いまは171行）。画面と、WebSocket で送り合う内容は大きく変えない。合わせて次を直す。

| いま | 公開すると困ること | 直し方 |
|---|---|---|
| 全体で席が2つだけ | 3人目からは「満員」になり、知らない人と当たる | 部屋ごとに Durable Object を1つ使い、部屋の住所を相手に送って2人で遊ぶ |
| ほかのサイトのページからもつなげる | よそのページに勝手に使われる | 自分のページからの接続だけを受ける |
| つなぐ数・送る回数の上限がない | いたずらで重くなり、無料の範囲を使い切る | 5章の上限を入れる |
| いまの版が外から分からない | 公開できたかを確かめられない | 版と動いているかを返すページを足す |
| 対戦の状態がメモリーだけにある | 公開し直すと対戦が消える | 部屋ごとの保存場所に置き、切れたら画面が自動でつなぎ直す |

## 5. 公開するアプリの決まり（案）

| 項目 | ○×ゲーム（最初） | チャットなど、文を送り合うアプリ |
|---|---|---|
| 入れる人 | 部屋の住所を知っている人。住所は推測できない長さにする | 合言葉かログインを付ける。だれでも書き込める形では公開しない |
| 保存 | 対戦中の盤面だけ。使い終わって10分で消す | 期間を決めて自動で消す。始めは保存しない |
| 個人の情報 | 集めない。名前の欄も作らない | 表示する名前だけ。本名やメールアドレスは求めない |
| 送りすぎの制限 | 1人あたり1秒に10回まで、1通1KB まで、部屋は全体で100まで、1か所からの接続は20まで、1か所から部屋を作れるのは10分に10回まで（だれも入らない部屋が残る時間と同じ幅にする） | 同じ考え方で決める |
| 記録 | 起動・エラー・数だけ。送られた中身と接続元の住所は書かない | 同じ |
| やめ方 | CEO が Cloudflare の画面で止める。手順を README に書く | 同じ。利用者への知らせ方も決める |

外の人が送ってきた文を社員（AI）が読むと、その中の指示に流されるおそれがある。このため記録に中身を書かず、読ませるときは指示ではなく資料として扱う。

## 6. CEO に決めてほしいこと

| # | 決めること | 選択肢 | 推奨と理由 |
|---|---|---|---|
| 1 | 作り方 | ①Cloudflare に作り直す ②Supabase ③Render（いまの形のまま） | ①。チャットと対戦の両方に合い、無料で眠らない。ログインと履歴が中心なら② |
| 2 | 最初にすること | ①この Mac だけの試作で確かめてから登録する ②すぐ登録する | ①。AIDC のプレビューで動くかが未確認のため |
| 3 | ○×ゲームに入れる人 | ①部屋の住所を知っている人 ②合言葉も要る | ①。個人の情報がないため。チャットを公開するときは②以上にする |

登録・パスワード・鍵・支払い方法の入力は CEO が行う。画面ごとの手順は、試作のあとに渡す。

## 7. 調べたページ（2026年12月31日）

- Firebase：[Realtime Database](https://firebase.google.com/docs/database)、[2つのデータベースの違い](https://firebase.google.com/docs/database/rtdb-vs-firestore)、[場所](https://firebase.google.com/docs/database/locations)、[制限](https://firebase.google.com/docs/database/usage/limits)、[Functions の条件](https://firebase.google.com/docs/functions/get-started)、[費用の上限](https://firebase.google.com/docs/projects/billing/avoid-surprise-bills)、[Unity](https://firebase.google.com/docs/unity/setup)、[MCP](https://firebase.google.com/docs/cli/mcp-server)
- Supabase：[料金](https://supabase.com/pricing)、[Realtime の制限](https://supabase.com/docs/guides/realtime/limits)、[Edge Functions の制限](https://supabase.com/docs/guides/functions/limits)、[場所](https://supabase.com/docs/guides/platform/regions)、[Mac の中で試す](https://supabase.com/docs/guides/local-development)、[MCP](https://supabase.com/docs/guides/ai-tools/mcp)
- Cloudflare：[Durable Objects](https://developers.cloudflare.com/durable-objects/concepts/what-are-durable-objects/)、[料金](https://developers.cloudflare.com/durable-objects/platform/pricing/)、[制限](https://developers.cloudflare.com/durable-objects/platform/limits/)、[場所](https://developers.cloudflare.com/durable-objects/reference/data-location/)、[WebSocket](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)、[Mac の中で試す](https://developers.cloudflare.com/workers/development-testing/)、[前の版に戻す](https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/)、[MCP](https://developers.cloudflare.com/agents/model-context-protocol/cloudflare/servers-for-cloudflare/)
- Cloudflare のプラグイン：[プラグイン](https://github.com/cloudflare/skills)、[MCP](https://github.com/cloudflare/mcp)、[cf](https://developers.cloudflare.com/cf/get-started/)
- Render：[料金](https://render.com/pricing)、[無料の範囲](https://render.com/docs/free)、[WebSocket](https://render.com/docs/websocket)、[MCP](https://render.com/docs/mcp-server)
- AWS：費用は公式の料金表のデータ（東京、ECS Express Mode）から計算した。Railway・Fly.io を含む細かい比較は Git の履歴（d6a1ab0）にある

# AIDC（AI駆動カンパニー）

人間のCEOがプロジェクトを部署に渡し、AIの部長とメンバーが組織として仕事を進めるローカルツール。

- 要件定義書：[docs/requirements/aidc-requirements.html](docs/requirements/aidc-requirements.html)
- 開発計画：[docs/plan/aidc-dev-plan.html](docs/plan/aidc-dev-plan.html)

> いまは開発中（開発計画の M6：オフィスまで）です。画面は斜め見下ろしのドット絵のオフィスが主役で、社員は状態と Message のやり取りに合わせて動きます（社員を押すと寄って詳細を表示、ドラッグやピンチで移動・拡大）。Message はオフィスの上に浮かぶパネル、機能は下のツールバーから開きます。部署を作り、部長とメンバーを雇って（名前・ID・個別スキル・見た目の案はAIが作ります）、プロジェクトを依頼すると、計画書の承認から完了までAIが進めます。相談役の部屋では、相談に答え、雇用や部署の作成を頼むと操作の案を出します（実行前にCEOが確認します）。役割とスキルの管理、社員台帳、解雇とIDの再利用、部署の解体、人員の追加依頼、中断・再開・中止、再起動後の復旧、権限と決裁・利用申請、設定、業務履歴、メニューバーへの常駐、資料室（Markdown・PDF・動画の表示、版と提出版、他部署の資料は参考資料に指定したときだけ使う）、ゴミ箱、専用フォルダでの作業、定期実行（フォームとCron式、待機中の回、2回目以降の計画書の流用）、複数部署の同時進行が動きます。新しく始めるとCEOと相談役だけがいるので、「人事」または「部署」から部署を作って社員を雇ってください。

## 開発者向け：cloneして起動する

### 必要なもの

- macOS（Apple シリコン）
- Node.js 24 以上
- pnpm 10 以上
- Git
- Claude Code と、それを使える Claude の有料プラン（Pro・Max など。無料プランでは使えません）
  - AIDC は、このPCに入れた Claude Code を起動して AI の社員を動かします。ログインも Claude Code で行います。
  - 開発中の既定は試験用の応答のため、Claude Code がなくても画面は起動します。実際の AI を動かすとき（開発計画の M1 以降）に必要です。

### Claude Code を入れてログインする

公式の手順（[Claude Code のセットアップ](https://code.claude.com/docs/en/setup)）に沿って入れます。macOS 13.0 以上が必要です。

1. ターミナルで次を実行して入れます（公式の推奨。自動で更新されます）。

   ```bash
   curl -fsSL https://claude.ai/install.sh | bash
   ```

   Homebrew を使う場合は `brew install --cask claude-code` でも入れられます（自動では更新されないため、`brew upgrade claude-code` で更新します）。

2. ターミナルを開き直し、入ったことを確かめます。

   ```bash
   claude --version
   ```

   バージョン（例：`2.1.211 (Claude Code)`）が出れば入っています。

   `zsh: command not found: claude` と出る場合は、入った場所（`~/.local/bin`）がコマンドを探す場所（PATH）に登録されていません。次を実行してから、もう一度 `claude --version` で確かめます。

   ```bash
   echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc
   source ~/.zshrc
   ```

   AIDC のアプリは、この設定がなくても `~/.local/bin` の Claude Code を見つけます。

3. ログインします。`claude` を実行し、ブラウザの案内に沿って、普段使っている Claude のアカウントでログインします。終わったら `/exit` で閉じます。

   ```bash
   claude
   ```

4. 環境変数 `ANTHROPIC_API_KEY` を設定していないことを確かめます。設定していて Claude Code がそのキーを使うと、サブスクリプションではなく API の従量課金になります（AIDC の画面にもその旨を表示します）。

   ```bash
   echo $ANTHROPIC_API_KEY
   ```

   何も表示されなければ問題ありません。

AIDC は Claude Code のログイン情報を読み取らず、保存もしません（要件定義書「認証と利用枠」）。

### 手順

```bash
git clone git@github.com:takatakatakata/aidc.git
cd aidc
pnpm install
pnpm start
```

`pnpm start` は画面とアプリをビルドしてから起動します。画面を直しながら確かめるときは `pnpm dev` を使います。

起動すると「起動の確認」の画面が開き、次の3つが表示されます。

| 項目 | 正常なとき |
|---|---|
| 実行サービス | 接続しています |
| 保存（SQLite） | 使えます（保存データの版） |
| AI接続 | 試験用の応答（開発中の既定） |

開発中のデータはリポジトリ直下の `.aidc-dev/` に保存されます（Gitには含めません）。

### 環境変数

| 名前 | 意味 |
|---|---|
| `AIDC_AGENT` | `replay`（試験用の応答）または `claude-code`（インストール済みの Claude Code を使う）。開発中の既定は `replay`、配布版の既定は `claude-code` |
| `AIDC_DATA_DIR` | データの保存先を変える（試験用） |
| `AIDC_REPLAY_SCENARIO` | 試験用の応答で再生する一連の流れの名前（`packages/agent/fixtures/<名前>/`）。既定は `m2-flow` |
| `AIDC_RECORD_DIR` | 実際のAIの出力（stream-json）を社員・回ごとに記録するフォルダ。試験用の応答を作るときに使う |
| `AIDC_SEED` | `sample` にすると、新しいデータ領域に初期データの企画部（部長1人・メンバー3人）を作る（試験と開発用）。指定しなければCEOと相談役だけで始める |
| `AIDC_CLAUDE_PATH` | Claude Code のコマンドの場所を指定する（通常は自動で見つけます） |

### 試験とビルド

```bash
pnpm check        # 整形・静的検査・型・単体試験
pnpm test:e2e     # アプリを起動して画面を確かめる
pnpm package:mac  # Mac版のインストール版（.dmg）を作る（M0 は署名なし）
```

署名なしの `.dmg` から入れたアプリは、初回だけ macOS の警告が出ます。Finder でアプリを右クリックして「開く」を選ぶと起動できます。

### ウィンドウを閉じたとき

ウィンドウを閉じても AIDC はメニューバーに常駐し、実行サービスが作業を続けます（Dock からは隠れます）。メニューバーのアイコンから「AIDCを開く」で画面を開き直し、「AIDCを終了」で終了します。常駐と、作業中のスリープの抑止は「設定」の「実行管理」で切り替えられます。

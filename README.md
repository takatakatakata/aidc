# AIDC（AI駆動カンパニー）

人間のCEOがプロジェクトを部署に渡し、AIの部長とメンバーが組織として仕事を進めるローカルツール。

- 要件定義書：[docs/requirements/aidc-requirements.html](docs/requirements/aidc-requirements.html)
- 開発計画：[docs/plan/aidc-dev-plan.html](docs/plan/aidc-dev-plan.html)

> いまは開発中（開発計画の M0：開発の準備）です。起動すると、実行サービス・保存・AI接続の状態を確認する画面が開きます。

## 開発者向け：cloneして起動する

### 必要なもの

- macOS（Apple シリコン）
- Node.js 24 以上
- pnpm 10 以上
- Git
- Claude Code（AIを実際に動かすときに必要。M1 以降で使います。開発中の既定は試験用の応答のため、なくても起動できます）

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

### 試験とビルド

```bash
pnpm check        # 整形・静的検査・型・単体試験
pnpm test:e2e     # アプリを起動して画面を確かめる
pnpm package:mac  # Mac版のインストール版（.dmg）を作る（M0 は署名なし）
```

署名なしの `.dmg` から入れたアプリは、初回だけ macOS の警告が出ます。Finder でアプリを右クリックして「開く」を選ぶと起動できます。

### ウィンドウを閉じたとき

Mac ではウィンドウを閉じてもアプリは終了せず、実行サービスは動き続けます（Dock のアイコンから画面を開き直せます）。終了するときは ⌘Q を使います。メニューバーへの常駐は M3 で作ります。

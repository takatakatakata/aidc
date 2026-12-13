# AIDC 開発ルール（Claude Code 向け）

AIDC（AI駆動カンパニー）は、人間のCEOがプロジェクトを部署に渡し、AIの部長とメンバーが組織として仕事を進めるローカルツール。

## まず読む資料

- 要件定義書：`docs/requirements/aidc-requirements.html` — **これを正とする**。Q番号（例：Q096）で参照する。
- 開発計画：`docs/plan/aidc-dev-plan.html` — 段階（M0〜M10）、各段階の完了の条件、判断記録。
- 画面のモック：`docs/requirements/aidc-ui-mock.html`（PC）、`docs/requirements/aidc-mobile-mock.html`（スマホ）— 見た目と操作の参考。要件定義書と食い違うときは要件定義書に従う。
- 作る途中で要件を変える必要が出たら、コードより先に要件定義書を直し、版を上げる。CEOの判断が要るものは選択肢と推奨を添えて聞く。

## 構成

| 場所 | 役割 |
|---|---|
| `apps/desktop` | Electron のメイン・preload・配布設定。実行サービスを起動し、画面からの操作を中継する |
| `apps/web` | 画面（React・TypeScript・Vite） |
| `packages/service` | 実行サービスのAPI（Hono）。画面の操作はすべてここを通す |
| `packages/store` | 保存（Node.js 組み込みの `node:sqlite`）と保存データの移行 |
| `packages/engine` | 組織とプロジェクトの処理（操作・照会）、実行管理（部長とメンバーの起動）、AIDC の道具（MCP）、指示文 |
| `packages/agent` | AIへの接続（インストール済みの Claude Code の起動、試験用の応答の再生） |
| `packages/shared` | 画面と実行サービスで共有する型 |
| `e2e` | Electron のアプリを起動する画面の試験（Playwright） |

ワークスペースのパッケージは TypeScript のまま参照する（各パッケージの `exports` は `src/index.ts`）。Electron のメインは esbuild で1ファイルにまとめ、配布物に node_modules を含めない。

## コマンド

```bash
pnpm install          # 依存を入れる
pnpm dev              # 開発用に起動（画面は Vite から読み、変更をすぐ反映）
pnpm check            # 整形・静的検査・型・単体試験をまとめて実行（コミット前に必ず通す）
pnpm test:e2e         # ビルドしてアプリを起動する画面の試験
pnpm package:mac      # Mac版のインストール版（apps/desktop/release/AIDC-mac-arm64.dmg）を作る（アドホック署名）
pnpm format           # 整形を直す
```

`pnpm dev` や e2e で起動したアプリが残っていると、二重起動の防止で新しいアプリがすぐ終了する。終了させてからやり直す。

## 守ること

### 設計
- 画面だけで完結する処理を作らない。操作は実行サービスのAPI（`/api/...`）を通す（Q096。スマホも同じAPIを使う）。
- APIの入口は1つ（`packages/service/src/app.ts` の `/api/*` のミドルウェア）。誰の・どの端末からの操作かをここで確かめる。合言葉（トークン）は画面に渡さず、Electron のメインが中継する。
- 依頼や承認など、PCとスマホから同時に操作されうるものには状態の版を持たせ、古い状態への操作を受け付けない（M2〜）。
- 社員・部署は内部の識別子でひも付ける。名前やIDの変更、解雇、解体で過去の記録の表示が欠けないようにする。
- 保存データの移行（`packages/store/src/migrations.ts`）は、一度コミットしたものを書き換えない。変更は新しい版として末尾に足す。
- 利用者のデータ領域とアプリ本体は分ける。開発中のデータは `.aidc-dev/`（Gitに含めない）。

### AIへの接続（Q010・Q067）
- インストール済みの Claude Code を `claude -p` で起動する。Claude Code を改変・同梱しない。Agent SDK を組み込まない。
- ログイン情報（トークン）を読まない・保存しない・中継しない。`--bare` を付けない（サブスクリプションのログインを使わなくなる）。
- 接続に関わるコードは `packages/agent` に集める。
- 起動のしかたは技術検証 M1 で決めた（開発計画の判断記録）。指示文は標準入力で渡す。利用者自身の設定・スキル・MCPを混ぜない（`--setting-sources ""` など、`buildArgs` を使う）。既定では Bash を渡さず、渡すときは sandbox を有効にする。プロセスのグループで起動し、グループごと止める。
- 検証用の試作は `spikes/<段階>/` に置く（出力の `out/` は Git に含めない）。記録した出力を試験用の応答にするときは `spikes/m1/to-fixture.mjs` で利用者の環境に依存する値を取り除く。

### 試験
- 日常の試験では実際のAIを使わない。`packages/agent/fixtures/<場面>.jsonl` の記録済みの応答（Claude Code の stream-json 出力）を `ReplayConnector` で再生する。一連の流れは `fixtures/<流れ>/<@ID>-<回>.jsonl` に置き、AIDC の道具とファイルの書き込みを実際に処理して再生する（例：`m2-flow`。記録は `spikes/m2/t4-drive.mjs`）。
- AIの判断に頼る部分（道具の使い方の誤り、順番の誤り）は、台本どおりに道具を呼ぶ試験（`packages/engine/test/flow.test.ts`）で確かめる。
- 実際のAIを使うのは、技術検証と段階の終わりの確認だけ（サブスクリプションの利用枠を使うため）。
- 新しい機能には単体試験を付ける。画面の主な流れは e2e で確かめる。

### 画面
- 用語は要件定義書に合わせる（CEO・相談役・部長・メンバー、部署、プロジェクト、計画書、差し戻し、資料室、受信箱 など）。画面の文言は日本語。
- 見た目：アクセント色は緑1色（`--accent`）。グラデーション・半透明・ガラス風・絵文字を使わない（アプリのアイコンだけは例外。`assets/icon/` の SVG を直し、`node assets/icon/make.mjs` で画像を作る）。太字は600まで。余白は4か8の倍数。
- 押せる場所はキーボードでも操作でき、フォーカスが見えるようにする。

### 進め方
- 段階の始めに作業リストを作り、CEOに見せてから着手する。
- 作業は小さく区切ってコミットする。コミットメッセージは日本語で、何をなぜ変えたかを書く。`pnpm check` が通らない状態でコミットしない。
- 方式の選択などは、開発計画の判断記録に「決定・検証済み・仮置き・延期」と理由を残す。
- 段階の終わりに、できたこと、満たした受入条件、CEOの確認手順、残った課題、新しい判断を報告する。
- `.env` やログイン情報など秘密の値をコミットしない。
- リリースは版の印（`v<版>`）を送ると GitHub Actions が作る（`.github/workflows/release.yml`）。版の印は公開の操作なので、CEOに頼まれたときだけ送る。

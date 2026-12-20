---
name: godot
description: Godot 4 で 3D・2D のゲームを作り、Web 版（ブラウザ）と iPhone の実機向け（Xcode のプロジェクト → 署名なしの .app）に書き出す手順。AIDC の社員が Godot のゲームを作るときに使う。
---

# Godot でゲームを作る（AIDC の社員向け）

AIDC の CEO が自分の Claude Code に入れて、社員に使わせるスキルの下書きです（技術検証 M19 t1〜t6 で確かめた手順。`docs/proposals/godot.md`）。
入れ方：このフォルダを `~/.claude/skills/godot/` に写し、AIDC の 設定 › Claude Code の道具 で、使わせる社員・役割に付けます。

## 前提

- Godot 4.8 の本体（コマンド `godot`、または `Godot.app/Contents/MacOS/Godot`）と、書き出しのひな形（export templates：Web 用 `web_nothreads_release.zip`、iOS 用 `ios.zip`）が要ります。無ければ部長に知らせます（部長が導入を申請します）。
- プロジェクトのサンドボックスは「広い」か「サンドボックスなし」にします。Godot は Mac の一時フォルダ（/var/folders/…/T）に書き、「作業フォルダだけ」では書き出しが壊れます（終了コードは 0 のまま）。
- ひな形はプロジェクトの中（例：`templates/`）に置き、書き出しの設定の `custom_template/...` でその場所を指すと、ホームフォルダの外の場所を使わずに済みます。`exclude_filter="templates/*"` でゲームに含めないようにします。

## プロジェクトの設定（project.godot）

- 描画：`renderer/rendering_method="gl_compatibility"` と `renderer/rendering_method.mobile="gl_compatibility"`。Web（WebGL2）でも iPhone でも動きます。
- iOS に書き出すとき：`config/icon="res://icon.png"`（1024×1024 の PNG。無いと書き出せません）と、`[rendering]` に `textures/vram_compression/import_etc2_astc=true`。
- 操作：iPhone にはキーボードがありません。タッチ（`InputEventScreenTouch`・`InputEventScreenDrag`）か画面のボタンで遊べるようにし、Web 版のためにマウスとキーでも動くようにします。

## 書き出し（export_presets.cfg）

Web：
```
[preset.0]
name="Web"
platform="Web"
export_path="build/web/index.html"
exclude_filter="templates/*"
[preset.0.options]
custom_template/release="<プロジェクトの絶対パス>/templates/web_nothreads_release.zip"
variant/thread_support=false
```

iOS（Xcode のプロジェクトだけを書き出す）：
```
[preset.1]
name="iOS"
platform="iOS"
export_path="ios/Game.ipa"
exclude_filter="templates/*"
[preset.1.options]
custom_template/debug="<プロジェクトの絶対パス>/templates/ios.zip"
custom_template/release="<プロジェクトの絶対パス>/templates/ios.zip"
architectures/arm64=true
application/app_store_team_id="ABCDE12345"
application/bundle_identifier="com.example.game"
application/export_project_only=true
```
チームの ID は仮の値で構いません（署名は AIDC が行い、ID も AIDC が付け直します）。本物のチームの ID を探したり書いたりしないでください。

## コマンド

```bash
godot --headless --path . --import
godot --headless --path . --export-release Web build/web/index.html
godot --headless --path . --export-debug iOS ios/Game.ipa
cd ios && xcodebuild -project Game.xcodeproj -scheme Game -sdk iphoneos -configuration Debug \
  -derivedDataPath ../build/ios -destination generic/platform=iOS CODE_SIGNING_ALLOWED=NO build
```
できたもの：`build/ios/Build/Products/Debug-iphoneos/Game.app`（署名なし・実機向け）。

- 書き出しは 4〜7 秒、Xcode の組み立ては 5〜15 秒、Xcode の組み立ての置き場は約 400MB を使います。
- シミュレーター向け（`-sdk iphonesimulator`）は、公式のひな形では組み立てられません。試さないでください。
- 署名（`codesign`、証明書、プロファイル）と iPhone への取り付けは AIDC が行います。社員は行いません。

## 部長が添えるもの（set_launch）

- Web 版：`{ title, folder: "build/web", device: "iphone" }`（そのまま開ける HTML。wasm は約 31MB）
- iPhone のアプリ：`{ title, folder: "build/ios/Build/Products/Debug-iphoneos/Game.app", device: "iphone", kind: "ios" }`

CEO は「動かしてみる」で Web 版を、「iPhone に入れる」で実機のアプリを遊びます。

// AIDC が持つスキル「godot」（要件 Q122 (10)、技術検証 M19 t1〜t7）。Godot が使える状態のとき、条件に合う社員に必ず付ける。
// CEO は設定 › アクセス権限の Godot の欄で中身を見られるが、編集はできない（AIDC の版と一緒に直す）。
// Godot の場所と版は、起動のたびに指示文（【Godot】）で伝える（このスキルには書かない）

export const GODOT_SKILL_NAME = "godot";

export const GODOT_SKILL = `---
name: godot
description: Godot 4 で 3D・2D のゲームを作り、Web 版（ブラウザ）と iPhone 向けの Xcode のプロジェクトに書き出す手順。Godot を使う仕事では、始める前に必ず読む。
---

# Godot でゲームを作る

AIDC が社員に渡す、Godot 4 の使い方です。Godot の本体の場所と版は、指示文の【Godot】に書いてあります。以下の \`godot\` は、その場所に置き換えて実行します（例：\`"/Applications/Godot.app/Contents/MacOS/Godot" --headless ...\`）。

## 前提

- 本体と書き出しのひな形（Web 用と iOS 用）は、CEO が入れて、AIDC が確かめています。社員は入れたり、更新したり、ほかの版を探したりしません。
- 書き出しのひな形は、Godot が決まった場所から自分で探します。書き出しの設定（export_presets.cfg）の \`custom_template/debug\` と \`custom_template/release\` は空（\`""\`）にします。ひな形をプロジェクトの中に写しません。
- Godot は、ホームフォルダの Library（設定とキャッシュ）と Mac の一時フォルダに書きます。サンドボックスの外での実行は要りません。

## プロジェクトの設定（project.godot）

\`\`\`
config_version=5

[application]
config/name="ゲームの名前"
run/main_scene="res://main.tscn"
config/features=PackedStringArray("4.8", "GL Compatibility")
config/icon="res://icon.png"

[rendering]
renderer/rendering_method="gl_compatibility"
renderer/rendering_method.mobile="gl_compatibility"
textures/vram_compression/import_etc2_astc=true
\`\`\`

- 描画は \`gl_compatibility\` にします。Web（WebGL2）でも iPhone でも動きます。features の版は、【Godot】の版の頭の2つ（例：4.8）にします。
- アイコン（\`icon.png\`、1024×1024 の PNG）が無いと、iOS に書き出せません。
- iPhone にはキーボードがありません。タッチ（\`InputEventScreenTouch\`・\`InputEventScreenDrag\`）か、画面に置いたボタンで遊べるようにします。Web 版をパソコンで遊べるように、マウスとキーでも動くようにします。
- 画面の大きさは決め打ちにせず、縦向き・横向きのどちらでも、端が切れないようにします（\`get_viewport().get_visible_rect()\` で大きさを読み、\`size_changed\` で並べ直す）。

## 書き出しの設定（export_presets.cfg）

\`\`\`
[preset.0]
name="Web"
platform="Web"
runnable=true
export_filter="all_resources"
export_path="build/web/index.html"

[preset.0.options]
custom_template/debug=""
custom_template/release=""
variant/extensions_support=false
variant/thread_support=false
vram_texture_compression/for_desktop=true
vram_texture_compression/for_mobile=false
html/canvas_resize_policy=2
html/focus_canvas_on_start=true

[preset.1]
name="iOS"
platform="iOS"
runnable=true
export_filter="all_resources"
export_path="ios/Game.ipa"

[preset.1.options]
custom_template/debug=""
custom_template/release=""
architectures/arm64=true
application/app_store_team_id="ABCDE12345"
application/export_method_debug=1
application/bundle_identifier="com.example.game"
application/short_version="1.0"
application/version="1"
application/export_project_only=true
\`\`\`

- \`variant/thread_support=false\` は必ず付けます（付けないと、CEO が開くページで動きません）。
- チームの ID と bundle_identifier は、上の仮の値のままにします。署名とアプリの ID は AIDC が付け直します。本物のチームの ID を探したり書いたりしません。
- \`application/export_project_only=true\` で、Xcode のプロジェクトだけを書き出します（\`ios/Game.xcodeproj\` ができます。\`Game\` は export_path の名前）。

## コマンド

\`\`\`bash
godot --headless --path . --import
mkdir -p build/web ios
godot --headless --path . --export-release Web build/web/index.html
godot --headless --path . --export-debug iOS ios/Game.ipa
\`\`\`

- 書き出しは数秒で終わります。終了コードが 0 でも、できたものを確かめます：\`build/web/index.pck\` が空でないこと、\`build/web/index.wasm\` があること（約 30MB）、\`ios/Game.xcodeproj\` と \`ios/Game.pck\` があること。
- 書き出しの記録に出る \`get_system_ca_certificates\` のエラーは、キーチェーンを読めないという知らせで、書き出しには影響しません。
- 遊び方の確かめは Web 版で行います（権限「ブラウザでの確認」があれば check_in_browser の file で \`build/web/index.html\` を開く）。

## してはいけないこと

- **Xcode の組み立て（\`xcodebuild\`）をしない。** サンドボックスの中で組み立てると、Xcode の常駐の道具が壊れた状態で残り、CEO の Xcode まで組み立てられなくなります。組み立ては、CEO が「iPhone に入れる」を押したときに AIDC が行います。
- iOS のシミュレーターを使わない（公式のひな形では組み立てられません）。
- 署名（\`codesign\`、証明書、プロファイル）と、iPhone への取り付けをしない（AIDC が行います）。
- Godot の本体・ひな形・エディターの設定を書き換えない。

## 報告と、部長が添えるもの（set_launch）

報告に、書き出したものの場所と、遊び方（操作）を書きます。部長は次の2つを添えます。

- Web 版：\`{ title, folder: "build/web", device: "iphone" }\`
- iPhone のアプリ：\`{ title, folder: "ios/Game.xcodeproj", device: "iphone", kind: "ios" }\`

CEO は「動かしてみる」で Web 版を、「iPhone に入れる」で実機のアプリを遊びます。
`;

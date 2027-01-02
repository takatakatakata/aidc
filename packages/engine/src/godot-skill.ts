// AIDC が持つスキル「godot」（要件 Q122 (10)、技術検証 M19 t1〜t7）。Godot が使える状態のとき、条件に合う社員に必ず付ける。
// CEO は設定 › ツールの Godot の欄で中身を見られるが、編集はできない（AIDC の版と一緒に直す）。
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

## 画面の文字（日本語）

- Godot の標準のフォントには日本語の字がありません。iPhone と Mac では OS の字で補われますが、**Web 版では日本語が「□」になります**。
- 日本語を出すときは、ライセンスで同梱が許された日本語のフォント（例：Noto Sans JP、M PLUS 1p。どちらも SIL Open Font License）をプロジェクトの \`fonts/\` に入れ、ライセンスの文（\`OFL.txt\` など）を一緒に置き、project.godot に \`[gui]\` \`theme/custom_font="res://fonts/<ファイル名>"\` を足します。入れたフォントの名前とライセンスを報告に書きます。
- Mac に入っている OS のフォント（ヒラギノなど）は、写してプロジェクトに入れません（同梱が許されていません）。
- フォントのファイルを手に入れられないとき（通信が止められているときなど）は、画面の文字を英字にするか、部長に相談します。

## 書き出しの設定（export_presets.cfg）

\`\`\`
[preset.0]
name="Web"
platform="Web"
runnable=true
export_filter="all_resources"
include_filter=""
exclude_filter=""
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
include_filter=""
exclude_filter=""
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
- \`include_filter\` と \`exclude_filter\` の行は消しません（無いと、書き出しの記録に ERROR が出ます）。ゲームに要らないファイル（アイコンを作るためだけのスクリプトなど）は \`exclude_filter\` に書きます。
- \`html/head_include\` は使いません。試験のための処理をページに足すと、CEO が遊ぶ Web 版にもそのまま入ります。

## コマンド

\`\`\`bash
mkdir -p build/web ios
touch build/.gdignore ios/.gdignore
godot --headless --path . --import
godot --headless --path . --export-release Web build/web/index.html
godot --headless --path . --export-debug iOS ios/Game.ipa
\`\`\`

- Godot はプロジェクトのフォルダの中の画像などをすべて取り込み、書き出しに入れます。書き出し先（\`build/\`・\`ios/\`）と、画像を置いた資料のフォルダ（\`docs/\` など）には、空の \`.gdignore\` を置いて取り込ませません。置かないと、書き出したものの中の画像まで取り込み、\`index.pck\` が大きくなります。
- 書き出しは数秒で終わります。終了コードが 0 でも、できたものを確かめます：\`build/web/index.pck\` が空でないこと、\`build/web/index.wasm\` があること（約 30MB）、\`ios/Game.xcodeproj\` と \`ios/Game.pck\` があること。
- 書き出しの記録に出る \`get_system_ca_certificates\` のエラーは、キーチェーンを読めないという知らせで、書き出しには影響しません。
- 見た目は、AIDC の道具 \`capture_game\`（\`{ "godot": "<project.godot のあるフォルダ>", "at": [2, 6] }\`）で写し、\`Read\` で見て直します（2枚以上写したときは、まず一覧の絵を見る）。Web 版では出ない Forward+ の描き方（影・反射・後処理）も写せます。操作はできません。
- この Mac にあるフォルダの素材（モデル・音・フォントなど）は、中を見て、要るものだけを \`cp\` でプロジェクトの中へ写します。元のファイルは読むだけです。使ってよい素材の一覧のスキルが付いていれば、先に読んで選びます。Unity のパッケージ（.unitypackage）は Godot では使えません。写した素材のライセンスと入手先を記録します。
- 遊び方の確かめは Web 版で行います（\`python3 -m http.server $PORT --bind 127.0.0.1 -d build/web\` で配り、Playwright などのプラグインか MCP で開く）。読み込みに数秒かかるので、5秒ほど待ってから操作します。
- 画面の中の場所を押す・ドラッグする・指でなぞる操作は、\`browser_evaluate\` で作った出来事で行います。Godot が受け取る形は決まっています：マウスは、\`canvas\` に \`MouseEvent\` の \`mousedown\`・\`mouseup\`、\`window\` に \`PointerEvent\` の \`pointermove\`（\`mousemove\` では届かない。\`movementX\`・\`movementY\`・\`buttons: 1\` も入れる）。指は、\`canvas\` に \`TouchEvent\` の \`touchstart\`・\`touchmove\`・\`touchend\`（\`changedTouches\` を入れる）。点と点の間は16ミリ秒ほど空けて少しずつ動かします。届かせるための細工をゲームの側に足しません。

## してはいけないこと

- **Xcode のビルド（\`xcodebuild\`）をしない。** サンドボックスの中でビルドすると、Xcode の常駐の道具が壊れた状態で残り、CEO の Xcode までビルドできなくなります。ビルドは、CEO が「iPhone にインストール」を押したときに AIDC が行います。
- iOS のシミュレーターを使わない（公式のひな形ではビルドできません）。
- 署名（\`codesign\`、証明書、プロファイル）と、iPhone への取り付けをしない（AIDC が行います）。
- Godot の本体・ひな形・エディターの設定を書き換えない。

## 報告と、部長が添えるもの（set_launch）

報告に、書き出したものの場所と、遊び方（操作）を書きます。部長は次の2つを添えます。

- Web 版：\`{ title, folder: "build/web", device: "iphone" }\`
- iPhone のアプリ：\`{ title, folder: "ios/Game.xcodeproj", device: "iphone", kind: "ios" }\`

CEO は「プレビュー」で Web 版を、「iPhone にインストール」で実機のアプリを遊びます。
`;

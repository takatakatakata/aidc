// AIDC が持つスキル「unity」（要件 Q122 (11)、技術検証 M20 t1〜t7）。Unity が使える状態のとき、条件に合う社員に必ず付ける。
// CEO は設定 › ツールの Unity の欄で中身を見られるが、編集はできない（AIDC の版と一緒に直す）。
// Unity の版は、起動のたびに指示文（【Unity】）で伝える（このスキルには書かない）

export const UNITY_SKILL_NAME = "unity";

export const UNITY_SKILL = `---
name: unity
description: Unity 6 で大型・写実寄りの 3D ゲームを作り、Mac 版と iPhone 向けの Xcode のプロジェクトに書き出す手順。Unity を使う仕事では、始める前に必ず読む。
---

# Unity でゲームを作る

AIDC が社員に渡す、Unity 6 の使い方です。版は指示文の【Unity】に書いてあります。

## 前提

- Unity はコマンド（Bash）からは動きません。AIDC の道具 \`run_unity\` で動かします。sandbox の外での実行を申請して直接動かすこともしません。
- 画面のある Unity（エディター）は使えません。場面も設定も、C# とファイルで作ります。
- Unity は外へ通信できません。使える部品（パッケージ）は、Unity に同梱されたものだけです（URP・Input System・Cinemachine・Timeline・Animation Rigging・Shader Graph・Visual Effect Graph など。\`Packages/manifest.json\` に足します。同梱されているかと版は、\`<Unity.app>/Contents/Resources/PackageManager/BuiltInPackages/<名前>/package.json\` で確かめます）。
- 同時に動かせる Unity は1つです。ほかの社員が使っていれば待ちます。何度も細かく動かさず、まとめて書いてから動かします。
- Unity 本体・部品・ライセンスを入れたり変えたりするのは CEO です。

## 道具 run_unity

| action | すること |
|---|---|
| \`create\` | 新しいプロジェクトを作る。URP・リニアの色・HDR・後処理・入力（新旧の両方）を設定し、最初の場面 \`Assets/Scenes/Main.unity\` を入れる（1〜6分） |
| \`run\` | \`method\` の静的メソッドを動かす。\`method\` を省くと、取り込みと C# のコンパイルだけを確かめる（10〜60秒） |
| \`import\` | 作業フォルダの中の \`.unitypackage\`（\`package\` に場所）を取り込む |
| \`check\` | 場面・プレハブ・マテリアルの壊れた参照と、誤りを出さずに効かない設定を数える |
| \`build\` | \`target: "mac"\` は \`Build/mac/<製品名>.app\`、\`target: "ios"\` は \`Build/ios/\`（Xcode のプロジェクト）に書き出す。初回は1〜2分、2回目からは短い。場面や素材が大きいほど延びる |

- \`project\` は Unity のプロジェクトのフォルダです。作業フォルダそのものなら省きます。
- 編集用のメソッドから結果を返すときは、\`System.Console.WriteLine("AIDC ...")\` と、頭に \`AIDC \` を付けて書きます。返ってくるのは、この行と、コンパイルの誤り・例外だけです。全文は \`.aidc-cache/unity/\` にあります。
- \`Assets/AidcTools/\` は AIDC が置くもので、書き換えても元に戻ります。消しません。

## 場面・プレハブ・素材の作り方

**\`Assets/Editor/\` の C# の静的メソッドで組み立てて保存します。\`.unity\`・\`.prefab\`・\`.mat\`・\`.asset\` を文字で直接書きません**（番号の重なりや参照の切れで、読み込めなくなります）。

\`\`\`csharp
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;

public static class BuildVillage
{
    public static void Run()
    {
        var scene = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single);
        // …光・地形・プレハブを置く…
        EditorSceneManager.SaveScene(scene, "Assets/Scenes/Village.unity");
        AssetDatabase.SaveAssets();
        System.Console.WriteLine("AIDC village ok");
    }
}
\`\`\`

- 何度動かしても同じ結果になるように書きます（場面は作り直し、素材は、あれば読み込んで直す）。あとで直すときは、できた場面ではなく、この C# を直して動かし直します。
- 新しく書いた部品（MonoBehaviour）をプレハブに付けるときは、先に \`run\`（method なし）でコンパイルを通します。
- プレハブの中に作った素材（マテリアル・形）は、先に \`AssetDatabase.CreateAsset\` でファイルにします。しないと、保存したときに消えます。
- 調整する値（速さ・体力・出る数など）は ScriptableObject か定数の表にまとめ、場面の中に散らしません。
- 書き出す場面は \`EditorBuildSettings.scenes\` に、始める場面を先頭にして入れます。製品名は \`PlayerSettings.productName\` で決めます。
- \`.meta\` のファイルも git に入れます（番号が変わると、参照がすべて切れます）。\`Library/\`・\`Temp/\`・\`Logs/\`・\`Build/\` は入れません（\`create\` が \`.gitignore\` を置きます）。

## 見た目を良くする

- **後処理（Bloom・色の調整・被写界深度など）が、誤りを出さずに効かない落とし穴が2つあります。** ①描画の設定（UniversalRendererData）に PostProcessData がつながっていない（\`create\` で作ったものはつながっています）。②VolumeProfile に足した効果を \`AssetDatabase.AddObjectToAsset(効果, プロファイル)\` でファイルに入れていない（保存すると空になる）。カメラの \`renderPostProcessing\` も true にします。\`check\` が①と②を見つけます。
- **場面の光を組み立てたら、\`run\` に \`graphics: true\` を付けて \`Lightmapping.Bake()\` まで行い、保存します**（動く光だけの場面でも、環境光と反射のために要ります）。焼いていないと、起動の数秒後に環境光が遅れて入り、明るさが途中で変わります。
- 影の縁がギザギザなら、\`shadowDistance\` を場面の広さに合わせて短くし、\`mainLightShadowmapResolution\` を上げます。
- 影・環境光の遮り（SSAO）・反射は、レンダラーと URP の設定の両方で効きます。効いているかは、写した絵で確かめます。
- ライトマップを焼くときは、\`run\` に \`graphics: true\` を付けます。小さい解像度から始め、時間を見て上げます。焼いた結果（場面と同じ名前のフォルダ）も git に入れます。
- 写実寄りにするいちばんの近道は、良い素材（モデル・質感・動き・HDRI の空）です。CC0 などの自由に使える素材（Poly Haven、ambientCG、Kenney、Quaternius など）を探し、ライセンスを1つずつ確かめて入れます。取り込んだら、縮尺・向き・質感（金属・粗さ・法線の画像の種類）を確かめます。
- 見た目の数の目安（暗い点の割合、明るさの比など）は、写した絵を見る助けです。目安どうし、または目安と見た目がぶつかったら、写した絵で見た見た目を優先します。目安だけを満たすために場面全体を明るくするなど、見た目を悪くする直しはしません。ぶつかったことと、どちらを取ったかを報告に書きます。
- FBX・glTF のうち、Unity がそのまま取り込めるのは FBX・OBJ・DAE などです。glTF は FBX などに直してから入れます。

## 購入した素材

- 素材を買ったりダウンロードしたりするのは CEO です。要るときは、名前・値段・何に使うか・代わりの案を添えて、部長に頼みます。使ってよい素材の一覧のスキルが付いていれば、先に読んで、手元にあるものから選びます。
- この Mac にある Unity のパッケージ（\`.unitypackage\`。アセットストアのものは \`~/Library/Unity/Asset Store-5.x\`）は、作業フォルダの \`.aidc-cache/import/\` に \`cp\` で写し、\`{ "action": "import", "package": ".aidc-cache/import/<名前>.unitypackage" }\` で取り込んでから、写しを消します。元のファイルは読むだけで、移動・書き換え・削除をしません。同時に進むほかのステップでも、同じように取り込めます。
- フォルダの素材（モデル・音・フォントなど）は、中を見て、要るものだけを \`cp\` で \`Assets/\` の下へ写します。ライセンスの文のファイルがあれば、一緒に写します。
- CEO が作業フォルダに置いた \`.unitypackage\` は、\`package\` に場所を書いて取り込みます。元のファイルは git に入れません（大きく、再配布にもあたるため。\`.gitignore\` に足します）。
- 素材が入れようとするプロジェクトの設定（\`ProjectSettings\`・\`Packages/manifest.json\`）は、AIDC が元に戻します。素材が求める部品は、Unity に同梱されたものだけを足します。結果に「入れなかったもの」が出たら、それを使う所を同梱のもので置き換えます。
- URP で描けないマテリアル（以前の描き方の Standard、独自のシェーダー、シェーダーがないもの）は、ピンク色になるか消えます。\`check\` が1つずつ数えます。\`run\` で \`method: "Aidc.Tools.ToUrp"\` を動かすと、絵・色・抜き・透けを保ってまとめて URP の Lit に移せます（\`Assets\` の全部が対象。C# からも \`Aidc.Tools.ToUrp()\` で呼べる）。アニメ調の段の影などの独自の陰影は残らないので、写した絵で見て、要れば直します。
- 素材の見本の場面（Demo など）の壊れた参照は、\`check\` に出ても、書き出す場面で使わなければ直さなくてかまいません。報告にそう書きます。
- 使うモデルは、大きさ（\`Renderer.bounds\`）と向きを確かめて置きます。素材ごとに寸法の基準が違います。
- 入れた素材は、すべて \`docs/LICENSES.md\`（なければ作る）に、名前・入手先・規約・使った所を書きます。素材の一覧や資料を \`assets/\` に置きません（Mac ではファイル名の大文字と小文字を区別しないため、Unity の \`Assets/\` と同じフォルダになり、Unity の素材として取り込まれます）。公開のリポジトリに素材そのものを入れてよいかは、規約を見て部長に知らせます。

## 確かめ方

1. \`run_unity\` の \`check\` で、壊れた参照が 0 であることを確かめる。
2. \`build\`（mac）で書き出し、\`capture_game\` で写す：\`{ "app": "Build/mac/<製品名>.app", "at": [2, 6] }\`。\`Read\` で絵を見て、暗すぎ・白とび・めり込み・ピンク色・文字の切れを直す。2枚以上写したときは、小さく並べた一覧の絵も返るので、まず一覧を見て、細かく見たいものだけ元の絵を読む（読んだ絵は会話に残り、そのあとの返事のたびに読み直されて使用量が増える）。
3. 特定の場面や状態を見るときは、\`args\`（例：\`["-aidcScene", "Boss"]\` のような自分で決めた引数。AIDC が写すのに使う \`-aidcShot\`・\`-aidcAt\`・\`-aidcSize\` は使えない）を渡し、ゲームの起動の処理で \`System.Environment.GetCommandLineArgs()\` を読んで、そこから始める。引数がなければ、ふつうに始まるようにする。起動に数秒かかるので、自動で進めた結果は 8〜12 秒で写す。写しても遊びは止まらず、fps の記録も乱れないので、続けて見たいときは、1回の起動で \`at\` に時刻を並べる（8枚まで。起動を分けるより速い）。写しの起動では毎コマ描き、シェーダーの控えを残せないため、毎回、初めての起動と同じに、場面に入った時や初めて出るものを描く時にシェーダーを作って、そのコマが長くなる（fps の記録は場面の切り替えの間を外して数える。遊びの途中で止まるなら、本物の初めての起動でも止まるので、読み込みの間に先に描いておく）。ゲームが \`Debug.Log("AIDC ...")\` で書いた行も返る。
4. 遊びの決まり（当たり・点・勝ち負け）は、画面に頼らない C# のクラスに分け、編集用のメソッドから動かして値を確かめる（Unity Test Framework の実行は用意していません）。

- 写すとき、キーやタッチの操作はできません。操作の手ざわりは確かめられないので、確かめていないことを報告に書きます。
- UI は uGUI の Canvas で作ります（写すときも入ります）。UI Toolkit の画面は、写した絵に入りません。
- 日本語の文字は、uGUI の \`Text\` に \`Resources.GetBuiltinResource<Font>("LegacyRuntime.ttf")\` を使えば、OS の字で補われて出ます（Mac で確かめ済み。iPhone での見え方は報告に「確かめていない」と書く）。TextMesh Pro の標準のフォントには日本語の字がなく「□」になるため、使うなら、同梱が許された日本語のフォント（Noto Sans JP、M PLUS 1p など。SIL Open Font License）とライセンスの文をプロジェクトに入れます。Mac の OS のフォント（ヒラギノなど）のファイルは写して入れません。
- 絵が出ても、動きの滑らかさは分かりません。物の数・影・テクスチャの大きさは、iPhone で動かすことを考えて控えめに始めます。

## iPhone 向け

- 操作はタッチで行えるようにします（Input System の \`EnhancedTouch\` か、画面に置いたボタン）。Mac でも確かめられるよう、キーとマウスでも動くようにします。
- 画面の大きさは決め打ちにせず、\`Screen.safeArea\` の中に UI を置き、Canvas Scaler は Scale With Screen Size にします。向きは \`PlayerSettings.defaultInterfaceOrientation\` で決めます。
- \`Application.targetFrameRate = 60\` にします（iPhone の既定は30です）。影の距離・解像度・光の数を絞った URP の設定を、iOS の品質に割り当てます。
- \`build\`（ios）でできる \`Build/ios/Unity-iPhone.xcodeproj\` までが、社員の仕事です。署名・チームの ID・bundle identifier は AIDC が付け直すので、設定しません。

## サーバーを通してつながるアプリ（チャット・対戦など）

- サーバーの住所はアプリに書き込まず、アプリを開いたリンクの # の後ろの \`aidc=\` から受け取ります。起動したときの \`Application.absoluteURL\` と、開いている間の \`Application.deepLinkActivated\` の両方で受け、\`#(?:.*&)?aidc=([^&]+)\` で取り出して \`Uri.UnescapeDataString\` します（例：https://…/aidc-app/<鍵>）。リンクの名前（URL スキーム）は AIDC が付けるので、設定しません。
- WebSocket は \`System.Net.WebSockets.ClientWebSocket\` を使えば、部品を足さずにつながります。住所の頭の http を ws に替え、その後ろに道のりを足します。証明書の確認は外しません。
- 新しい住所が届いたら、つなぎ直します。切れたときと、\`OnApplicationPause(false)\` でほかのアプリから戻ったときも、つなぎ直します（つないでいる途中なら重ねない）。
- 住所には鍵が入っているので、画面・\`Debug.Log\`・ファイルに出しません。つなぐときの例外の文にも住所が入ることがあるため、種類だけを残します。住所がないときは、つなぐ先がないことを画面で伝えます。
- 画面のキーボードは、開いているときに画面を押すと少し遅れて閉じます。\`TouchScreenKeyboard.Open\` をすぐに呼び直すと、開いたものまで閉じて文字を受け取れません。0.3秒ほど待って開きます。
- \`capture_game\` で動かす Mac 版は通信できません。通信の中身（文の組み立てと読み取り）は画面に頼らない C# のクラスに分けて値を確かめ、つないだときの動きは「確かめていない」と報告に書きます。

## してはいけないこと

- **Xcode のビルド（\`xcodebuild\`）をしない。** サンドボックスの中でビルドすると、CEO の Xcode までビルドできなくなります。
- 画面なしの Unity から、メニューや窓を開く処理（\`EditorUtility.DisplayDialog\` など）を呼ばない（止まります）。
- Unity のサービス（Analytics・Cloud・Ads・アプリ内課金）を入れない。外へ送る・お金が動く機能は、部長に相談します。

## 同時に進めるとき

- 場面とプレハブは、まとめて1つのファイルになるため、2人が同じものを直すと統合できません。自分の書き込み先（例：\`Assets/Game/Enemies/\`）の中に、C#・プレハブ・ビルドの C#（その中の \`Editor/\` フォルダ）を置きます。
- 新しいフォルダの \`.meta\` の番号は、AIDC がフォルダの場所から決めるため、別々に同じ親フォルダを作っても統合でぶつかりません。書き換えません。
- 場面をビルドするのは1人にし、ほかの人はプレハブと部品を渡します。\`ProjectSettings/\` と \`Packages/\` を変える必要が出たら、部長に知らせます。

## 報告

書き出したものの場所（フォルダなので、報告の files には入れず文に書く）、遊び方（操作）、写しの場所（写しは \`.aidc-cache/app-shots/\` に置いたままにし、git に入れるのは報告で根拠に挙げる写しだけ。続けて写したものは一覧の絵を残す）、\`check\` の結果、入れた素材とライセンス、確かめていないことを書きます。部長は iPhone のアプリを次の形で添えます。

- \`{ title, folder: "Build/ios/Unity-iPhone.xcodeproj", device: "iphone", kind: "ios" }\`（プロジェクトがフォルダの中なら、その場所から書く）
`;

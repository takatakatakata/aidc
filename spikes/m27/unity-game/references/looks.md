# 見た目と素材

## 見た目

- **後処理（Bloom・色の調整・被写界深度）が、誤りを出さずに効かない落とし穴が2つある。** `Kit.Tools.Check` がどちらも見つける。
  1. 描画の設定（UniversalRendererData）に PostProcessData がつながっていない。
  2. VolumeProfile に足した効果を `AssetDatabase.AddObjectToAsset(効果, プロファイル)` でファイルに入れていない（保存すると空になる）。
  カメラの `renderPostProcessing` も true にする。
- **場面の光を組み立てたら、`-nographics` を外して `Lightmapping.Bake()` まで行い、保存する**（動く光だけの場面でも、環境光と反射のために要る）。焼かないと、起動の数秒後に明るさが変わる。焼いた結果（場面と同じ名前のフォルダ）も git に入れる。小さい解像度から始める。
- 影の縁がギザギザなら、`shadowDistance` を場面の広さに合わせて短くし、`mainLightShadowmapResolution` を上げる。
- 影・SSAO・反射は、レンダラーと URP の設定の両方で効く。効いているかは、写した絵で確かめる。
- iPhone・iPad では、物の数・影・テクスチャの大きさを控えめに始める。影の距離・解像度・光の数を絞った URP の設定を、iOS の品質に割り当てる。
- 初めて出るものを描く時にシェーダーが作られ、そのコマが長くなる。遊びの途中で止まるなら、読み込みの間に先に描いておく。

## 文字と UI

- UI は uGUI の Canvas で作る。Canvas Scaler は Scale With Screen Size。UI Toolkit の画面は、Mac の窓なしの写しに入らない。
- 日本語は、`Text` に `Resources.GetBuiltinResource<Font>("LegacyRuntime.ttf")` で出る。TextMesh Pro の標準のフォントには日本語がなく「□」になるので、同梱してよい日本語のフォント（Noto Sans JP など。SIL OFL）とライセンスの文を入れる。Mac の OS のフォントは写して入れない。

## 素材を入れる

- `.unitypackage`：1件ずつ入れる。`Unity -batchmode -nographics -quit -projectPath "<プロジェクト>" -importPackage "<場所>" -logFile "<記録>"`
- 入れる前に `git status` か、`ProjectSettings/` と `Packages/manifest.json` の写しを取り、**素材が書き換えていたら元に戻す**。素材が求める部品は、同梱のものだけを足す。
- 入れたあと：`error CS` がないこと → `Kit.Tools.Check` → URP で描けない素材があれば `Kit.Tools.ToUrp`。**`ToUrp` は `Assets` の全部が対象**なので、先に `Check` の NG を見て、ほかの素材を巻き込まないかを確かめる。独自の陰影（アニメ調の段の影など）は残らない。
- モデルは、大きさ（`Renderer.bounds`）と向きを確かめて置く。素材ごとに寸法の基準が違う。
- glTF はそのままでは取り込めない。FBX・OBJ などに直す。
- 素材の名前・入手先・ライセンス・使った所を、プロジェクトの資料（例：`docs/LICENSES.md`）に書く。アセットストアの素材は、公開のリポジトリに入れない。
- Mac はファイル名の大文字と小文字を区別しない。資料を `assets/` に置くと、Unity の `Assets/` に混ざる。

## 2人以上で進めるとき

- 場面とプレハブは、同じものを2人が直すと統合できない。自分のフォルダ（例：`Assets/Game/Enemies/`）に、C#・プレハブ・組み立ての C# を置き、場面を組み立てるのは1人にする。
- `ProjectSettings/` と `Packages/` を変えるときは、先に知らせる。

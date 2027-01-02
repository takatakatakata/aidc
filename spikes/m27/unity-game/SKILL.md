---
name: unity-game
description: Unity 6 のゲームを、エディターの画面を使わずコマンドだけで作り、直し、Mac 版と iPhone・iPad 版に書き出し、実機に入れて動かして確かめる手順。Unity のプロジェクトを作る・直す・素材を入れる・書き出す・iPhone や iPad で動かす・fps を測るときは、始める前に読む。
---

# unity-game：Unity のゲームを、作る所から実機で確かめる所まで

見た目を良くする・素材を入れるときは [references/looks.md](references/looks.md)、サーバーにつなぐゲームは [references/online.md](references/online.md) も読む。

## 守ること

- **同時に動かす Unity は1つ。** ほかの人が開いている Unity・Xcode・アプリには触れず、止めない。自分が起動したものだけを扱う。
- 同じプロジェクトを Unity で開いている人がいると動かない（記録に `another Unity instance is running`）。閉じてよいかを、持ち主に聞く。
- **場面・プレハブ・素材（`.unity`・`.prefab`・`.mat`・`.asset`）を文字で書かない。** `Editor` フォルダの C# で組み立てて保存する。
- Unity と `xcodebuild` は、サンドボックスの中では動かさない（動かない。`xcodebuild` は、中で動かすと Mac の Xcode の側が壊れることがある）。外で動かす許可が要るなら、もらってから動かす。
- Unity 本体・部品・ライセンス、Apple のアカウントを、入れたり変えたりしない。要るときは頼む。
- 始める前に `df -h` で空きを見る。大きなゲームの書き出しと Xcode の組み立てには、10GB ほど見ておく。プロジェクトを丸ごと写さない。要るときは `cp -cR` で写し（中身を共有するので、ほとんど容量を使わない）、**動かす前に写しの `Library/Bee` を消す**。元の場所が書かれていて、写しで書き出すと、元のプロジェクトの中間ファイルまで消される。

## Unity を動かす

```bash
ls /Applications/Unity/Hub/Editor; cat ProjectSettings/ProjectVersion.txt   # 版を合わせる
"/Applications/Unity/Hub/Editor/<版>/Unity.app/Contents/MacOS/Unity" -batchmode -quit -nographics -projectPath "<プロジェクト>" -executeMethod <クラス.メソッド> -logFile "<プロジェクト>/Logs/<名前>.log"
```

- 終わりの値が 0 なら成功。結果と誤りは記録から拾う：`grep -E "^KIT|error CS|Exception:|Failed to (load|import|resolve)" <記録>`。
- 初めの取り込みと書き出しは数分かかる。10分で足りなければ、裏で動かして終わりを待つ。
- `-executeMethod` を省くと、取り込みと C# のコンパイルだけを確かめる。
- 光を焼く・絵を描かせるときは `-nographics` を外す。
- 自分のメソッドの結果は `System.Console.WriteLine("KIT ...")` で書く。

## 道具（files/）

| ファイル | 置く場所 | 中身 |
|---|---|---|
| `KitTools.cs` | `Assets/Kit/Editor/` | `Kit.Tools.Check`（壊れた参照、URP で描けない素材、効かない後処理を数える）、`Kit.Tools.ToUrp`（描けない素材を URP に移す）、`Kit.Tools.BuildMac`、`Kit.Tools.BuildIos` |
| `KitArgs.cs`、`KitArgs.mm` | `Assets/Kit/`、`Assets/Kit/Plugins/iOS/` | 起動の引数を、Mac でも実機でも同じに読む（`Kit.Args.Get("--scene")`・`Kit.Args.Has(…)`） |
| `KitShot.cs` | `Assets/Kit/` | 起動の引数 `--shot-at 2,6` で画面を写して終わる。引数がなければ何もしない。Mac でも実機でも使える（`KitArgs` も要る） |
| `new-project.sh` | 置かない | 空のフォルダを Unity のプロジェクトにする |

すでにあるプロジェクトに、同じ役目の道具や写す引数があれば、そちらを使い、足さない。README と `Editor` フォルダを先に見る。

## 新しく作る

```bash
sh <このスキルの場所>/files/new-project.sh "/Applications/Unity/Hub/Editor/<版>/Unity.app" "<フォルダ>"
```

続けて `-executeMethod Kit.Setup.Run` を1回動かす（URP・リニアの色・入力・最初の場面 `Assets/Scenes/Main.unity`）。`KIT SETUP OK` が出たら `Assets/Kit/Editor/KitSetup.cs` と `.meta` を消す。

## 作る・直す

- 組み立ての C# は、何度動かしても同じ結果になるように書く（場面は作り直し、素材は、あれば読み込んで直す）。直すときは、できた場面ではなく C# を直して動かし直す。
- 新しい部品（MonoBehaviour）をプレハブに付ける前に、コンパイルだけを通す。
- プレハブの中で作ったマテリアルや形は、先に `AssetDatabase.CreateAsset` でファイルにする。しないと、保存したときに消える。
- 調整する値は、ScriptableObject か定数の表にまとめる。
- 遊びの決まり（当たり・点・勝ち負け）は、画面に頼らない C# のクラスに分け、`-executeMethod` から動かして値で確かめる。
- 実機では、起動から2秒台の写しは始まる前の暗い画面になることがある。4秒以降も写し、`KIT SHOT OK` だけで済ませず、必ず絵を見る。
- 確かめたい場面は、起動の引数で始められるようにし、`Kit.Args` で読む。**`System.Environment.GetCommandLineArgs()` には、iPhone・iPad では引数が届かない。**引数の頭は **`--`（2つ）** にする。`-` が1つだと、実機の起動のコマンドが自分への指定と取り違えて失敗する。
- `.meta` も git に入れる（番号が変わると、参照がすべて切れる）。`Library/`・`Temp/`・`Logs/`・`Build/` は入れない。
- 部品（パッケージ）は、`<Unity.app>/Contents/Resources/PackageManager/BuiltInPackages/` にある同梱のものを先に使う。
- 画面の操作はタッチとキーの両方で動くようにし、UI は `Screen.safeArea` の中に置く。`Application.targetFrameRate = 60` にする（iPhone の既定は30）。

## Mac で確かめる

1. `Kit.Tools.Check` で、`KIT CHECK OK` を確かめる。素材の見本の場面だけの問題なら、そう報告して進める。
2. `Kit.Tools.BuildMac` で `Build/mac/<製品名>.app` を作る。
3. 窓を出さずに起動して写す。`HOME` を仮の場所にすると、遊んでいる人のセーブに触れない。

   ```bash
   mkdir -p Build/home Build/shots
   env HOME="$PWD/Build/home" CFFIXED_USER_HOME="$PWD/Build/home" "Build/mac/<製品名>.app/Contents/MacOS/<製品名>" -batchmode --shot-at 3,8 --shot-dir "$PWD/Build/shots" -logFile "$PWD/Logs/shot.log"
   ```

4. 絵を見て、暗すぎ・白とび・めり込み・ピンク色・文字の切れを直す。続けて見る時刻は、1回の起動に並べる。

## iPhone・iPad で動かす

**実機に入れるのは、頼まれた端末だけ。** 持ち主の遊んでいる版を上書きしないよう、試しの版は別の識別子にする。

1. **端末**：`xcrun devicectl list devices`。`connected` か `available` の、頼まれた機種の Identifier を使う。
2. **識別子**：`PlayerSettings.SetApplicationIdentifier(NamedBuildTarget.iOS, "…")` で決める。決めないと `com.DefaultCompany.<製品名>` になる。
3. **書き出し**：`-buildTarget iOS -executeMethod Kit.Tools.BuildIos` で `Build/ios/Unity-iPhone.xcodeproj`。
4. **チームの ID**：`security find-certificate -c "Apple Development" -p | openssl x509 -noout -subject | grep -oE 'OU ?= ?[A-Z0-9]+'`
5. **組み立て**：

   ```bash
   xcodebuild -project Build/ios/Unity-iPhone.xcodeproj -scheme Unity-iPhone -configuration Debug -destination 'generic/platform=iOS' -derivedDataPath Build/dd DEVELOPMENT_TEAM=<ID> CODE_SIGN_STYLE=Automatic build > Logs/xcode.log 2>&1
   ```

   - `CODE_SIGN_STYLE=Automatic` を付けないと、`requires a provisioning profile` で止まる（Unity の書き出しは手動の署名になっているため）。
   - 動くかを見るだけなら `Debug`（速い）、fps を測る版と渡す版は `Release`。
   - 端末に出る名前だけを変えるなら、書き出したあとに `Build/ios/Info.plist` の `CFBundleDisplayName` を直す（書き出し直すと元に戻る）。
   - `-allowProvisioningUpdates` は Apple のアカウントを変えるので付けない。付けないと通らないときは、持ち主に頼む。
   - 終わりに `BUILD SUCCEEDED` と `Build/dd/Build/Products/*-iphoneos/*.app` を確かめる。
6. **入れる**：`xcrun devicectl device install app --device <端末> <アプリ>`
7. **起動**：`xcrun devicectl --timeout <秒> device process launch --device <端末> --terminate-existing --console <識別子> <引数…>`。アプリが終わるまで待ち、`Debug.Log` も返る。待つ時間は、アプリが自分で終わる時間より長くする。
8. **持ち帰る**：`xcrun devicectl device copy from --device <端末> --domain-type appDataContainer --domain-identifier <識別子> --source Documents/<場所> --destination <場所>`。`KitShot` の写しは `Documents/shots` にある。
9. **消す**（頼まれたときだけ）：`xcrun devicectl device uninstall app --device <端末> <識別子>`

- ロック中（`The device is locked`）は起動できない。くり返さず、ロックを外してもらう。
- タップと、外から端末の画面を写すことは、コマンドではできない。アプリが自分で動いて、写して、終わるようにする。
- **fps は実機の値だけで判断する。** 写しながらの起動では下がるので、測る起動と分ける。1秒ごとの最低と平均を記録し、起動の直後と場面の切り替えは分けて数える。端末の熱の状態と低電力モードも一緒に残す。

## 報告

書き出したものの場所、操作、写しの場所、`Check` の結果、実機の機種と fps、入れた素材とライセンス、**確かめていないこと**（指での操作感、音、遊びやすさなど）を書く。

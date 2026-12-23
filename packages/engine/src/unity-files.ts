// AIDC が Unity のプロジェクトに置く C#（要件 Q122 (11)・(12)、技術検証 M20 t2・t5〜t7）。
// Assets/AidcTools/ に置き、AIDC の道具が Unity を動かすたびに、いまの AIDC の中身にそろえる。
// - Editor/AidcTools.cs：壊れた参照の確かめ、素材の取り込み、書き出し（どの描画の仕組みでも動くよう、Unity 本体だけを使う）
// - AidcShot.cs：Mac 版だけに入り、AIDC が -aidcShot を付けて起動したときだけ、画面を写して終える
// - SETUP_CS：新しいプロジェクトを作るときだけ置く（URP の設定。終わったら AIDC が消す）
// 識別の番号（GUID）は決めておく。写しで同時に進むステップがそれぞれ作っても、取り込みで食い違わないようにするため

export const TOOLS_DIR = "Assets/AidcTools";

export const meta = (guid: string, folder = false) =>
  `fileFormatVersion: 2\nguid: ${guid}\n${folder ? "folderAsset: yes\nDefaultImporter:" : "MonoImporter:"}\n  externalObjects: {}\n${
    folder ? "" : "  serializedVersion: 2\n  defaultReferences: []\n  executionOrder: 0\n  icon: {instanceID: 0}\n"
  }  userData: \n  assetBundleName: \n  assetBundleVariant: \n`;

const HEAD =
  "// AIDC が置いたファイルです。AIDC が Unity を動かすたびに、いまの中身にそろえます（書き換えても元に戻ります）\n";

const TOOLS_CS = `${HEAD}using System;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEditor.Build.Reporting;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.Rendering;

namespace Aidc
{
    public static class Tools
    {
        static void Say(string s) => Console.WriteLine("AIDC " + s);
        static string Arg(string name)
        {
            var a = Environment.GetCommandLineArgs();
            var i = Array.IndexOf(a, name);
            return i >= 0 && i + 1 < a.Length ? a[i + 1] : null;
        }

        static bool Urp => GraphicsSettings.defaultRenderPipeline != null;
        static readonly string[] Modes = { "", "SRPDefaultUnlit", "UniversalForward", "UniversalForwardOnly", "UniversalGBuffer", "Universal2D" };

        /// URP で描けるか。以前の描き方の Standard などは、あっても映らない。
        /// 使われるのは URP に合う初めの段だけ（あとの段や予備のシェーダーに描けるものがあっても使われない）
        static bool Drawn(Shader s)
        {
            for (var i = 0; i < s.subshaderCount; i++)
            {
                var p = s.FindSubshaderTagValue(i, new ShaderTagId("RenderPipeline")).name;
                if (p == "" || p == "UniversalPipeline") return Enumerable.Range(0, s.GetPassCountInSubshader(i)).Any(j => Modes.Contains(s.FindPassTagValue(i, j, new ShaderTagId("LightMode")).name));
            }
            return false;
        }

        /// URP で描けないマテリアル（シェーダーのないものも）を、絵・色・抜き・透け・両面を保って URP の Lit に移す。
        /// 絵を取り込んだ素材に合わせるための初めの一歩で、独自の陰影（アニメ調の段の影など）は残らない
        public static void ToUrp()
        {
            var n = 0;
            foreach (var path in AssetDatabase.FindAssets("t:Material", new[] { "Assets" }).Select(AssetDatabase.GUIDToAssetPath).Distinct().Where(p => p.EndsWith(".mat")))
            {
                var m = AssetDatabase.LoadAssetAtPath<Material>(path);
                if (m == null) continue;
                var from = m.shader == null || m.shader.name == "Hidden/InternalErrorShader" ? "" : m.shader.name;
                if (from != "" && Drawn(m.shader)) continue;
                var so = new SerializedObject(m);
                SerializedProperty Saved(string kind, string[] names)
                {
                    var list = so.FindProperty("m_SavedProperties." + kind);
                    foreach (var name in names)
                        for (var i = 0; i < list.arraySize; i++)
                        {
                            var e = list.GetArrayElementAtIndex(i);
                            if (e.FindPropertyRelative("first").stringValue != name) continue;
                            var v = e.FindPropertyRelative("second");
                            if (kind != "m_TexEnvs" || v.FindPropertyRelative("m_Texture").objectReferenceValue != null) return v;
                        }
                    return null;
                }
                (Texture t, Vector2 scale, Vector2 offset) Tex(params string[] names)
                {
                    var v = Saved("m_TexEnvs", names);
                    return v == null ? (null, Vector2.one, Vector2.zero) : (v.FindPropertyRelative("m_Texture").objectReferenceValue as Texture, v.FindPropertyRelative("m_Scale").vector2Value, v.FindPropertyRelative("m_Offset").vector2Value);
                }
                float Num(float other, params string[] names) => Saved("m_Floats", names)?.floatValue ?? other;
                Color Col(Color other, params string[] names) => Saved("m_Colors", names)?.colorValue ?? other;

                var main = Tex("_MainTex", "_BaseMap", "_BaseColorMap");
                var bump = Tex("_BumpMap", "_NormalMap");
                var glow = Tex("_EmissionMap", "_Emissive_Tex");
                var color = Col(Color.white, from == "" ? "_BaseColor" : "_Color", "_Color", "_BaseColor");
                var emission = Col(Color.black, "_EmissionColor", "_Emissive_Color");
                var kind = (int)Num(0, "_Mode", "_BlendMode");
                if (kind == 0) kind = (int)Num(0, "_BlendMode");
                var clear = kind >= 2 || Num(0, "_TransparentEnabled") > 0 || from.Contains("Transparent");
                var cut = kind == 1 || Num(0, "_ClippingMode") > 0 || from.Contains("Cutout");
                var cutoff = Num(0.5f, "_Cutoff", "_Clipping_Level");
                var cull = Num(2, "_CullMode", "_Cull");
                var standard = from.StartsWith("Standard");
                var metal = standard ? Num(0, "_Metallic") : 0;
                var smooth = standard ? Num(0.5f, "_Glossiness") : 0.1f;

                m.shader = Shader.Find("Universal Render Pipeline/Lit");
                m.shaderKeywords = new string[0];
                m.renderQueue = -1;
                m.SetTexture("_BaseMap", main.t); m.SetTextureScale("_BaseMap", main.scale); m.SetTextureOffset("_BaseMap", main.offset);
                m.SetTexture("_BumpMap", bump.t);
                m.SetTexture("_EmissionMap", glow.t);
                m.SetColor("_BaseColor", color);
                m.SetColor("_EmissionColor", emission);
                m.globalIlluminationFlags = emission.maxColorComponent > 0 ? MaterialGlobalIlluminationFlags.BakedEmissive : MaterialGlobalIlluminationFlags.EmissiveIsBlack;
                m.SetFloat("_Surface", clear && !cut ? 1 : 0);
                m.SetFloat("_AlphaClip", cut ? 1 : 0);
                m.SetFloat("_Cutoff", cutoff);
                m.SetFloat("_Cull", cull);
                m.SetFloat("_Metallic", metal);
                m.SetFloat("_Smoothness", smooth);
                BaseShaderGUI.SetMaterialKeywords(m, UnityEditor.Rendering.Universal.ShaderGUI.LitGUI.SetMaterialKeywords);
                EditorUtility.SetDirty(m);
                n++;
                Say($"  {path}（{(from == "" ? "シェーダーなし" : from)}{(main.t == null ? "、絵なし" : "")}{(cut ? "、抜き" : clear ? "、透け" : "")}）");
            }
            AssetDatabase.SaveAssets();
            Say($"TO_URP OK {n} 件を URP の Lit に移しました");
        }

        /// 場面・プレハブ・マテリアル・後処理の、壊れた参照と、誤りを出さずに効かない設定を数える
        public static void Check()
        {
            var bad = 0;
            void Bad(string s) { bad++; Say("NG " + s); }
            string[] Find(string filter) => AssetDatabase.FindAssets(filter, new[] { "Assets" }).Select(AssetDatabase.GUIDToAssetPath).Distinct().ToArray();
            void Objects(string path, GameObject[] all)
            {
                var missing = all.Sum(GameObjectUtility.GetMonoBehavioursWithMissingScriptCount);
                var prefabs = all.Where(PrefabUtility.IsAnyPrefabInstanceRoot).ToArray();
                var broken = prefabs.Count(PrefabUtility.IsPrefabAssetMissing);
                var noMesh = all.Count(g => g.TryGetComponent<MeshFilter>(out var f) && f.sharedMesh == null);
                var noMat = all.Count(g => g.TryGetComponent<MeshRenderer>(out var r) && r.sharedMaterials.Any(m => m == null));
                Say($"{path} オブジェクト={all.Length} プレハブ={prefabs.Length} 光={all.Count(g => g.GetComponent<Light>())}");
                if (missing > 0) Bad($"{path} 失われたスクリプト {missing}");
                if (broken > 0) Bad($"{path} 失われたプレハブ {broken}");
                if (noMesh > 0) Bad($"{path} 形のない MeshFilter {noMesh}");
                if (noMat > 0) Bad($"{path} マテリアルのない Renderer {noMat}");
            }
            var urp = Urp;
            GameObject[] Tree(GameObject root) => root.GetComponentsInChildren<Transform>(true).Select(t => t.gameObject).ToArray();
            foreach (var path in Find("t:Scene"))
            {
                var s = EditorSceneManager.OpenScene(path);
                Objects(path, s.GetRootGameObjects().SelectMany(Tree).ToArray());
            }
            foreach (var path in Find("t:Prefab"))
            {
                var p = AssetDatabase.LoadAssetAtPath<GameObject>(path);
                if (p == null) Bad($"{path} を読めません"); else Objects(path, Tree(p));
            }
            foreach (var path in Find("t:Material"))
            {
                var m = AssetDatabase.LoadAssetAtPath<Material>(path);
                if (m == null || m.shader == null || m.shader.name == "Hidden/InternalErrorShader") Bad($"{path} のシェーダーがありません（ピンク色になります）");
                else if (urp && !Drawn(m.shader)) Bad($"{path} のシェーダー {m.shader.name} は URP では描けません（ピンク色になるか、消えます）");
            }
            foreach (var path in Find("t:ScriptableObject"))
            {
                var o = AssetDatabase.LoadMainAssetAtPath(path);
                if (o == null) continue;
                var name = o.GetType().Name;
                var so = new SerializedObject(o);
                if (name == "UniversalRendererData" && so.FindProperty("postProcessData")?.objectReferenceValue == null)
                    Bad($"{path} に PostProcessData がつながっていません（Bloom などの後処理が効きません）");
                var list = name == "VolumeProfile" ? so.FindProperty("components") : null;
                if (list == null) continue;
                var empty = Enumerable.Range(0, list.arraySize).Count(i => list.GetArrayElementAtIndex(i).objectReferenceValue == null);
                if (empty > 0) Bad($"{path} の効果 {empty} 件が空です（AssetDatabase.AddObjectToAsset でファイルに入れてください）");
            }
            var scenes = EditorBuildSettings.scenes.Where(s => s.enabled).ToArray();
            if (scenes.Length == 0) Bad("書き出す場面（EditorBuildSettings.scenes）がありません");
            foreach (var s in scenes) if (!File.Exists(s.path)) Bad($"書き出す場面 {s.path} がありません");
            Say(bad == 0 ? "CHECK OK 壊れた参照はありません" : $"CHECK NG {bad} 件");
        }

        /// .unitypackage を取り込む。取り込みはこのメソッドのあとに進むため、-quit を付けずに動かし、AIDC_EXIT を見て AIDC が止める。
        /// 素材に C# があると、途中で読み込み直されて知らせ（importPackageCompleted）が失われるため、控えを残して見張り続ける
        const string BeforeFile = "Temp/aidc-import-before.txt";
        static double quietSince;

        public static void Import()
        {
            File.WriteAllLines(BeforeFile, AssetDatabase.GetAllAssetPaths());
            SessionState.SetBool("aidc.import", true);
            AssetDatabase.importPackageCompleted += n => SessionState.SetBool("aidc.imported", true);
            AssetDatabase.importPackageFailed += (n, e) => { Say($"IMPORT NG {n} {e}"); End(4); };
            AssetDatabase.importPackageCancelled += n => { Say($"IMPORT NG {n} 取りやめになりました"); End(4); };
            AssetDatabase.ImportPackage(Arg("-aidcPackage"), false);
            Watch();
        }

        [InitializeOnLoadMethod]
        static void Watch()
        {
            if (!SessionState.GetBool("aidc.import", false)) return;
            quietSince = EditorApplication.timeSinceStartup;
            EditorApplication.update -= Tick;
            EditorApplication.update += Tick;
        }

        static void Tick()
        {
            var now = EditorApplication.timeSinceStartup;
            if (EditorApplication.isCompiling || EditorApplication.isUpdating) { quietSince = now; return; }
            if (now - quietSince < 3) return;
            var before = File.ReadAllLines(BeforeFile).ToHashSet();
            var added = AssetDatabase.GetAllAssetPaths().Where(p => p.StartsWith("Assets/") && !before.Contains(p) && !AssetDatabase.IsValidFolder(p)).ToArray();
            var told = SessionState.GetBool("aidc.imported", false);
            if (!told && added.Length == 0 && now - quietSince < 30) return;
            if (!told && added.Length == 0) { Say("IMPORT NG 取り込まれませんでした"); End(4); return; }
            Say($"IMPORT OK 新しいファイル={added.Length} C#={added.Count(p => p.EndsWith(".cs"))} プレハブ={added.Count(p => p.EndsWith(".prefab"))}");
            foreach (var d in added.Select(p => string.Join("/", p.Split('/').Take(3))).Distinct().Take(20)) Say("  " + d);
            if (EditorUtility.scriptCompilationFailed) { Say("IMPORT NG 取り込んだあと、C# のコンパイルに失敗しています"); End(5); return; }
            End(0);
        }

        static void End(int code)
        {
            EditorApplication.update -= Tick;
            SessionState.SetBool("aidc.import", false);
            AssetDatabase.SaveAssets();
            Console.WriteLine("AIDC_EXIT " + code);
        }

        public static void BuildMac()
        {
            var name = string.Concat(PlayerSettings.productName.Split(Path.GetInvalidFileNameChars())).Trim();
            Build(BuildTarget.StandaloneOSX, $"Build/mac/{(name == "" ? "Game" : name)}.app");
        }

        public static void BuildIos() => Build(BuildTarget.iOS, "Build/ios");

        static void Build(BuildTarget target, string path)
        {
            var scenes = EditorBuildSettings.scenes.Where(s => s.enabled).Select(s => s.path).ToArray();
            if (scenes.Length == 0) throw new Exception("書き出す場面がありません。EditorBuildSettings.scenes に場面を入れてください");
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            var r = BuildPipeline.BuildPlayer(scenes, path, target, BuildOptions.None);
            Say($"BUILD {r.summary.result} {path} 誤り={r.summary.totalErrors} 警告={r.summary.totalWarnings} 大きさ={r.summary.totalSize / 1024 / 1024}MB");
            if (r.summary.result != BuildResult.Succeeded) throw new Exception("書き出せませんでした");
        }
    }
}
`;

const SHOT_CS = `${HEAD}// Mac 版だけに入ります。AIDC が -aidcShot を付けて起動したときのほかは、何もしません
#if UNITY_STANDALONE_OSX && !UNITY_EDITOR
using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using UnityEngine;
using UnityEngine.Experimental.Rendering;
using UnityEngine.Rendering;

namespace Aidc
{
    public class Shot : MonoBehaviour
    {
        static string Arg(string name)
        {
            var a = Environment.GetCommandLineArgs();
            var i = Array.IndexOf(a, name);
            return i >= 0 && i + 1 < a.Length ? a[i + 1] : null;
        }

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.AfterSceneLoad)]
        static void Boot()
        {
            if (Arg("-aidcShot") == null) return;
            // 前面にない窓でも進める（既定では止まったままになる）
            Application.runInBackground = true;
            if (Application.targetFrameRate <= 0) Application.targetFrameRate = 60;
            var go = new GameObject("AidcShot");
            DontDestroyOnLoad(go);
            var shot = go.AddComponent<Shot>();
            var size = (Arg("-aidcSize") ?? "1280x720").Split('x').Select(int.Parse).ToArray();
            shot.w = size[0];
            shot.h = size[1];
            shot.rt = new RenderTexture(shot.w, shot.h, 24, RenderTextureFormat.ARGB32, RenderTextureReadWrite.sRGB);
            shot.rt.Create();
            shot.Aim();
            shot.StartCoroutine(shot.Run(Arg("-aidcShot")));
        }

        int w, h, pending;
        RenderTexture rt;
        Camera cam;
        readonly List<Canvas> moved = new List<Canvas>();

        // 写すあいだは、起動から終わりまで、カメラを写しの大きさの絵に描かせ、画面に重ねる UI もカメラの前に置く。
        // 窓のない起動では画面に重ねる UI が描かれず、写すときだけ切り替えると、縦横の比と UI の位置が1回遅れて変わるため
        void LateUpdate() => Aim();

        void Aim()
        {
            var c = Camera.main != null ? Camera.main : Camera.allCameras.Where(x => x.targetTexture == null || x.targetTexture == rt).OrderByDescending(x => x.depth).FirstOrDefault();
            if (c == null) return;
            if (c != cam)
            {
                if (cam != null) { cam.targetTexture = null; cam.ResetAspect(); }
                cam = c;
            }
            if (cam.targetTexture != rt) cam.targetTexture = rt;
            cam.aspect = (float)w / h;
            foreach (var x in FindObjectsByType<Canvas>(FindObjectsInactive.Exclude, FindObjectsSortMode.None))
            {
                if (!x.isRootCanvas || x.renderMode != RenderMode.ScreenSpaceOverlay) continue;
                x.renderMode = RenderMode.ScreenSpaceCamera;
                x.planeDistance = cam.nearClipPlane + 0.01f;
                moved.Add(x);
            }
            moved.RemoveAll(x => x == null);
            foreach (var x in moved) if (x.worldCamera != cam) x.worldCamera = cam;
        }

        IEnumerator Run(string dir)
        {
            var times = (Arg("-aidcAt") ?? "2").Split(',').Select(s => float.Parse(s, CultureInfo.InvariantCulture)).ToArray();
            var n = 0;
            var end = new WaitForEndOfFrame();
            while (n < times.Length)
            {
                yield return end;
                // 窓のない起動では、カメラはひとりでは描かない。写す時だけ描かせると、その場面やその場所を初めて描く準備
                // （シェーダー・草や木・描く先の絵）が写す1コマにまとまって遊びが止まり、fps の記録が落ちる。
                // ふつうのゲームと同じに毎コマ描かせ、写す時は、そのコマの読み出しを頼むだけにする
                if (cam == null) Aim();
                if (cam != null)
                {
                    Canvas.ForceUpdateCanvases();
                    cam.Render();
                }
                var t0 = Time.realtimeSinceStartup;
                if (t0 < times[n]) continue;
                var at = times[n];
                var file = Path.Combine(dir, ++n + ".png");
                if (cam == null) { Console.WriteLine($"AIDC SHOT NG {at}秒：カメラがありません"); continue; }
                pending++;
                // 読み出しを待たずに遊びを進め、届いてから、遊びと別のスレッドで PNG にして書く
                AsyncGPUReadback.Request(rt, 0, TextureFormat.RGBA32, r =>
                {
                    if (r.hasError) { Console.WriteLine($"AIDC SHOT NG {at}秒：絵を読み出せませんでした"); pending--; return; }
                    var raw = r.GetData<byte>().ToArray();
                    Task.Run(() =>
                    {
                        try { File.WriteAllBytes(file, Png(raw, w, h)); }
                        catch (Exception e) { Console.WriteLine($"AIDC SHOT NG {at}秒：{e.Message}"); }
                        finally { Interlocked.Decrement(ref pending); }
                    });
                });
                var scene = UnityEngine.SceneManagement.SceneManager.GetActiveScene().name;
                Console.WriteLine($"AIDC SHOT OK {at}秒（写した時刻 {t0:F2}秒） 場面={scene} カメラ={cam.name} UI={moved.Count}");
            }
            var limit = Time.realtimeSinceStartup + 20;
            while (Volatile.Read(ref pending) > 0 && Time.realtimeSinceStartup < limit) yield return null;
            Console.WriteLine("AIDC_EXIT 0");
            Application.Quit(0);
        }

        /** 読み出した RGBA（下の行から）を、透けのない PNG にする。Unity の PNG 化はスレッドから呼べる */
        static byte[] Png(byte[] rgba, int w, int h)
        {
            var rgb = new byte[w * h * 3];
            for (int i = 0, j = 0; i < w * h; i++, j += 3) { rgb[j] = rgba[i * 4]; rgb[j + 1] = rgba[i * 4 + 1]; rgb[j + 2] = rgba[i * 4 + 2]; }
            return ImageConversion.EncodeArrayToPNG(rgb, GraphicsFormat.R8G8B8_UNorm, (uint)w, (uint)h).ToArray();
        }
    }
}
#endif
`;

/** 新しいプロジェクトの設定（URP・リニア・最初の場面）。終わったら消す */
export const SETUP_FILE = "Assets/AidcTools/Editor/AidcSetup.cs";
export const SETUP_CS = `using System.IO;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.Rendering.Universal;

namespace Aidc
{
    public static class Setup
    {
        public static void Run()
        {
            Directory.CreateDirectory("Assets/Settings");
            Directory.CreateDirectory("Assets/Scenes");
            var data = ScriptableObject.CreateInstance<UniversalRendererData>();
            // これをつながないと、Bloom などの後処理が、誤りも出ずに効かない
            data.postProcessData = AssetDatabase.LoadAssetAtPath<PostProcessData>("Packages/com.unity.render-pipelines.universal/Runtime/Data/PostProcessData.asset");
            AssetDatabase.CreateAsset(data, "Assets/Settings/Renderer.asset");
            var urp = UniversalRenderPipelineAsset.Create(data);
            urp.supportsHDR = true;
            urp.msaaSampleCount = 4;
            urp.shadowDistance = 60;
            urp.shadowCascadeCount = 2;
            AssetDatabase.CreateAsset(urp, "Assets/Settings/Urp.asset");
            // 柔らかい影は、C# の口が読み取りだけなので、保存した値を直す
            var asset = new SerializedObject(urp);
            var soft = asset.FindProperty("m_SoftShadowsSupported");
            if (soft != null) soft.boolValue = true;
            asset.ApplyModifiedPropertiesWithoutUndo();
            GraphicsSettings.defaultRenderPipeline = urp;
            var level = QualitySettings.GetQualityLevel();
            for (var i = 0; i < QualitySettings.names.Length; i++) { QualitySettings.SetQualityLevel(i); QualitySettings.renderPipeline = urp; }
            QualitySettings.SetQualityLevel(level);
            PlayerSettings.colorSpace = ColorSpace.Linear;
            // 入力は、新しい仕組み（Input System）とこれまでの Input のどちらでも書けるようにする
            var settings = new SerializedObject(AssetDatabase.LoadAllAssetsAtPath("ProjectSettings/ProjectSettings.asset")[0]);
            settings.FindProperty("activeInputHandler").intValue = 2;
            settings.ApplyModifiedPropertiesWithoutUndo();
            var scene = EditorSceneManager.NewScene(NewSceneSetup.DefaultGameObjects, NewSceneMode.Single);
            EditorSceneManager.SaveScene(scene, "Assets/Scenes/Main.unity");
            EditorBuildSettings.scenes = new[] { new EditorBuildSettingsScene("Assets/Scenes/Main.unity", true) };
            AssetDatabase.SaveAssets();
            System.Console.WriteLine("AIDC SETUP OK");
        }
    }
}
`;

/** プロジェクトに置くファイル（場所 → 中身）。.meta は、なければ置く */
export const TOOL_FILES: Record<string, string> = {
  [`${TOOLS_DIR}/Editor/AidcTools.cs`]: TOOLS_CS,
  [`${TOOLS_DIR}/AidcShot.cs`]: SHOT_CS,
};
export const TOOL_METAS: Record<string, string> = {
  [`${TOOLS_DIR}.meta`]: meta("a1dc0000000000000000000000000001", true),
  [`${TOOLS_DIR}/Editor.meta`]: meta("a1dc0000000000000000000000000002", true),
  [`${TOOLS_DIR}/Editor/AidcTools.cs.meta`]: meta("a1dc0000000000000000000000000003"),
  [`${TOOLS_DIR}/AidcShot.cs.meta`]: meta("a1dc0000000000000000000000000004"),
};

/** 新しいプロジェクトに入れる、Unity に同梱された部品 */
export const NEW_PACKAGES = [
  "com.unity.render-pipelines.universal",
  "com.unity.ugui",
  "com.unity.inputsystem",
  "com.unity.cinemachine",
  "com.unity.timeline",
];
/** 新しいプロジェクトに入れる、Unity の本体の機能（版は 1.0.0 と決まっている） */
export const NEW_MODULES = [
  ..."ai animation assetbundle audio cloth director imageconversion imgui jsonserialize particlesystem physics physics2d".split(
    " ",
  ),
  ..."screencapture terrain terrainphysics tilemap ui uielements unitywebrequest vehicles video wind".split(" "),
].map((m) => `com.unity.modules.${m}`);

export const GITIGNORE = `# Unity が作り直せるもの（AIDC）
/Library/
/Temp/
/Logs/
/UserSettings/
/Build/
/obj/
*.csproj
*.sln
*.slnx
`;

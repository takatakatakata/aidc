// Unity のエディターの中だけで動く道具（確かめ・URP への移し替え・書き出し）。置き場所：Assets/Kit/Editor/
using System;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEditor.Build.Reporting;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.Rendering;

namespace Kit
{
    public static class Tools
    {
        static void Say(string s) => Console.WriteLine("KIT " + s);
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

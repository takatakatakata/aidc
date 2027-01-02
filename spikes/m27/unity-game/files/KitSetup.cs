// 新しいプロジェクトの初めの設定（URP・リニアの色・入力・最初の場面）。1回動かしたら消す。置き場所：Assets/Kit/Editor/
using System.IO;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.Rendering.Universal;

namespace Kit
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
            System.Console.WriteLine("KIT SETUP OK");
        }
    }
}

// M20 技術検証 t5 の準備：URP（高品位の描画の仕組み）を、画面なしで設定する
using UnityEditor;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.Rendering.Universal;

public static class AidcUrp
{
    public static void FixPost()
    {
        var d = AssetDatabase.LoadAssetAtPath<UniversalRendererData>("Assets/Settings/Renderer.asset");
        System.Console.WriteLine("AIDC_POST before=" + (d.postProcessData != null));
        d.postProcessData = AssetDatabase.LoadAssetAtPath<PostProcessData>("Packages/com.unity.render-pipelines.universal/Runtime/Data/PostProcessData.asset");
        System.Console.WriteLine("AIDC_POST after=" + (d.postProcessData != null));
        EditorUtility.SetDirty(d);
        AssetDatabase.SaveAssets();
        AidcSample.BuildMac();
    }

    public static void Setup()
    {
        System.IO.Directory.CreateDirectory("Assets/Settings");
        var data = ScriptableObject.CreateInstance<UniversalRendererData>();
        // これをつながないと、Bloom などの後処理が、誤りも出ずに効かない（t5）
        data.postProcessData = AssetDatabase.LoadAssetAtPath<PostProcessData>("Packages/com.unity.render-pipelines.universal/Runtime/Data/PostProcessData.asset");
        AssetDatabase.CreateAsset(data, "Assets/Settings/Renderer.asset");
        var urp = UniversalRenderPipelineAsset.Create(data);
        urp.supportsHDR = true;
        urp.msaaSampleCount = 4;
        urp.shadowDistance = 60;
        AssetDatabase.CreateAsset(urp, "Assets/Settings/Urp.asset");
        GraphicsSettings.defaultRenderPipeline = urp;
        for (var i = 0; i < QualitySettings.names.Length; i++) { QualitySettings.SetQualityLevel(i); QualitySettings.renderPipeline = urp; }
        PlayerSettings.colorSpace = ColorSpace.Linear;
        AssetDatabase.SaveAssets();
        System.Console.WriteLine("AIDC_URP ok");
        AidcSample.BuildMac();
    }
}

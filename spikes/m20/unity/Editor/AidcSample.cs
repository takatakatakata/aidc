// M20 技術検証 t2・t4：編集用の C# で場面を作り、Mac 版と iOS 用の Xcode のプロジェクトを書き出す
using System;
using System.IO;
using UnityEditor;
using UnityEditor.Build;
using UnityEditor.Build.Reporting;
using UnityEditor.SceneManagement;
using UnityEngine;

public static class AidcSample
{
    const string ScenePath = "Assets/Scenes/Main.unity";

    public static void MakeScene()
    {
        Directory.CreateDirectory("Assets/Scenes");
        var scene = EditorSceneManager.NewScene(NewSceneSetup.DefaultGameObjects, NewSceneMode.Single);
        var floor = GameObject.CreatePrimitive(PrimitiveType.Plane);
        floor.name = "Floor";
        for (var i = 0; i < 5; i++)
        {
            var o = GameObject.CreatePrimitive(i % 2 == 0 ? PrimitiveType.Cube : PrimitiveType.Sphere);
            o.name = "Shape" + i;
            o.transform.position = new Vector3(i * 1.6f - 3.2f, 0.5f, 0);
        }
        var cam = Camera.main.transform;
        cam.position = new Vector3(0, 3, -7);
        cam.LookAt(Vector3.zero);
        EditorSceneManager.SaveScene(scene, ScenePath);
        PlayerSettings.companyName = "AIDC";
        PlayerSettings.productName = "AidcSample";
        PlayerSettings.SetApplicationIdentifier(NamedBuildTarget.Standalone, "com.example.aidcsample");
        PlayerSettings.SetApplicationIdentifier(NamedBuildTarget.iOS, "com.example.aidcsample");
        AssetDatabase.SaveAssets();
    }

    static void Build(BuildTarget target, string path)
    {
        if (!File.Exists(ScenePath)) MakeScene();
        var r = BuildPipeline.BuildPlayer(new[] { ScenePath }, path, target, BuildOptions.None);
        Console.WriteLine($"AIDC_BUILD {target} {r.summary.result} errors={r.summary.totalErrors} sec={r.summary.totalTime.TotalSeconds:F0} size={r.summary.totalSize}");
        if (r.summary.result != BuildResult.Succeeded) EditorApplication.Exit(3);
    }

    public static void BuildMac()
    {
        PlayerSettings.SetScriptingBackend(NamedBuildTarget.Standalone, ScriptingImplementation.Mono2x);
        Build(BuildTarget.StandaloneOSX, "Build/mac/AidcSample.app");
    }
    public static void BuildMacIl2cpp()
    {
        PlayerSettings.SetScriptingBackend(NamedBuildTarget.Standalone, ScriptingImplementation.IL2CPP);
        Build(BuildTarget.StandaloneOSX, "Build/mac-il2cpp/AidcSample.app");
    }
    public static void BuildIos() => Build(BuildTarget.iOS, "Build/ios");
}

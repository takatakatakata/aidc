// M25 F7：見本のチャットを書き出す（-executeMethod MakeChat.Mac / Simulator / Device）
using System;
using System.IO;
using UnityEditor;
using UnityEditor.Build;
using UnityEditor.SceneManagement;

public static class MakeChat
{
    static void Build(BuildTarget target, string to)
    {
        PlayerSettings.productName = "ひとことUnity";
        PlayerSettings.companyName = "AIDC";
        PlayerSettings.SetApplicationIdentifier(NamedBuildTarget.iOS, "aidc.sample.chat");
        PlayerSettings.SetApplicationIdentifier(NamedBuildTarget.Standalone, "aidc.sample.chat");
        PlayerSettings.defaultInterfaceOrientation = UIOrientation.AutoRotation;
        PlayerSettings.iOS.targetDevice = iOSTargetDevice.iPhoneAndiPad;
        const string scene = "Assets/Chat.unity";
        if (!File.Exists(scene)) EditorSceneManager.SaveScene(EditorSceneManager.NewScene(NewSceneSetup.EmptyScene), scene);
        EditorBuildSettings.scenes = new[] { new EditorBuildSettingsScene(scene, true) };
        var r = BuildPipeline.BuildPlayer(new[] { scene }, to, target, BuildOptions.None);
        Console.WriteLine($"AIDC BUILD {r.summary.result} errors={r.summary.totalErrors} {to}");
        if (r.summary.totalErrors > 0) EditorApplication.Exit(1);
    }

    public static void Mac()
    {
        PlayerSettings.SetScriptingBackend(NamedBuildTarget.Standalone, ScriptingImplementation.Mono2x);
        PlayerSettings.fullScreenMode = UnityEngine.FullScreenMode.Windowed;
        Build(BuildTarget.StandaloneOSX, "Build/mac/Chat.app");
    }

    public static void Simulator()
    {
        PlayerSettings.iOS.sdkVersion = iOSSdkVersion.SimulatorSDK;
        PlayerSettings.iOS.simulatorSdkArchitecture = AppleMobileArchitectureSimulator.ARM64;
        Build(BuildTarget.iOS, "Build/sim");
    }

    public static void Device()
    {
        PlayerSettings.iOS.sdkVersion = iOSSdkVersion.DeviceSDK;
        Build(BuildTarget.iOS, "Build/ios");
    }
}

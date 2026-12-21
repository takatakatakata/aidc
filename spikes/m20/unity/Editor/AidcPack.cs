// M20 技術検証 t7：見本の素材（プレハブ・マテリアル・スクリプト）を .unitypackage にまとめる／取り込んだものを数える
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEngine;

public static class AidcPack
{
    public static void Export()
    {
        Directory.CreateDirectory("Assets/Vendor/Sample");
        var mat = new Material(Shader.Find("Universal Render Pipeline/Lit")) { color = Color.red };
        AssetDatabase.CreateAsset(mat, "Assets/Vendor/Sample/Red.mat");
        var go = GameObject.CreatePrimitive(PrimitiveType.Capsule);
        go.GetComponent<Renderer>().sharedMaterial = mat;
        PrefabUtility.SaveAsPrefabAsset(go, "Assets/Vendor/Sample/Hero.prefab");
        AssetDatabase.ExportPackage("Assets/Vendor", "sample.unitypackage", ExportPackageOptions.Recurse);
        System.Console.WriteLine("AIDC_EXPORT " + new FileInfo("sample.unitypackage").Length);
    }

    /// 取り込みは次の更新で進むため、-quit を付けずに動かし、終わりの知らせで AIDC_EXIT と書いて、道具に止めてもらう
    public static void Import()
    {
        AssetDatabase.importPackageCompleted += n => { System.Console.WriteLine("AIDC_IMPORT ok " + n); Count(); AssetDatabase.SaveAssets(); System.Console.WriteLine("AIDC_EXIT 0"); };
        AssetDatabase.importPackageFailed += (n, e) => { System.Console.WriteLine("AIDC_IMPORT ng " + e); System.Console.WriteLine("AIDC_EXIT 4"); };
        AssetDatabase.ImportPackage("purchased/sample.unitypackage", false);
    }

    public static void Count()
    {
        var all = AssetDatabase.FindAssets("", new[] { "Assets/Vendor" }).Select(AssetDatabase.GUIDToAssetPath).Distinct().ToArray();
        System.Console.WriteLine($"AIDC_VENDOR {all.Length} {string.Join(",", all)}");
        var p = AssetDatabase.LoadAssetAtPath<GameObject>("Assets/Vendor/Sample/Hero.prefab");
        System.Console.WriteLine($"AIDC_PREFAB material={(p ? p.GetComponent<Renderer>().sharedMaterial?.name : "なし")}");
    }
}

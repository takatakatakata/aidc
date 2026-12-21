// M20 技術検証 t5：できた場面を開き、壊れた参照・プレハブの数を数える
using System.Linq;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;

public static class AidcCheck
{
    public static void Run()
    {
        foreach (var guid in AssetDatabase.FindAssets("t:Scene", new[] { "Assets" }))
        {
            var path = AssetDatabase.GUIDToAssetPath(guid);
            var s = EditorSceneManager.OpenScene(path);
            var all = s.GetRootGameObjects().SelectMany(g => g.GetComponentsInChildren<Transform>(true)).Select(t => t.gameObject).ToArray();
            var missing = all.Sum(GameObjectUtility.GetMonoBehavioursWithMissingScriptCount);
            var prefabs = all.Where(PrefabUtility.IsAnyPrefabInstanceRoot).ToArray();
            var broken = prefabs.Count(PrefabUtility.IsPrefabAssetMissing);
            var noMesh = all.Count(g => g.TryGetComponent<MeshFilter>(out var f) && f.sharedMesh == null);
            var noMat = all.Count(g => g.TryGetComponent<Renderer>(out var r) && r.sharedMaterials.Any(m => m == null));
            System.Console.WriteLine($"AIDC_CHECK {path} objects={all.Length} prefabs={prefabs.Length} brokenPrefabs={broken} missingScripts={missing} noMesh={noMesh} noMaterial={noMat} lights={all.Count(g => g.GetComponent<Light>())}");
        }
    }
}

// M20 写しの fps の試作：2つの場面（A：球と影と UI、B：別のマテリアル・光・粒・後処理）を作る
using System.IO;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.Rendering.Universal;
using UnityEngine.UI;

public static class SpikeMake
{
    static Material Mat(string name, Color c, System.Action<Material> more = null)
    {
        var m = new Material(Shader.Find("Universal Render Pipeline/Lit")) { color = c };
        more?.Invoke(m);
        AssetDatabase.CreateAsset(m, $"Assets/Spike/{name}.mat");
        return m;
    }

    static Camera Cam(Vector3 at, bool post)
    {
        var go = new GameObject("Main Camera") { tag = "MainCamera" };
        var cam = go.AddComponent<Camera>();
        go.AddComponent<AudioListener>();
        go.transform.position = at;
        go.transform.LookAt(Vector3.zero);
        cam.GetUniversalAdditionalCameraData().renderPostProcessing = post;
        return cam;
    }

    static void Ui(string label, Color c)
    {
        var go = new GameObject("Canvas");
        var canvas = go.AddComponent<Canvas>();
        canvas.renderMode = RenderMode.ScreenSpaceOverlay;
        go.AddComponent<CanvasScaler>();
        var img = new GameObject("Panel").AddComponent<Image>();
        img.transform.SetParent(go.transform, false);
        img.color = c;
        var r = img.rectTransform;
        r.anchorMin = r.anchorMax = new Vector2(0, 1);
        r.pivot = new Vector2(0, 1);
        r.anchoredPosition = new Vector2(16, -16);
        r.sizeDelta = new Vector2(320, 80);
        var t = new GameObject("Text").AddComponent<Text>();
        t.transform.SetParent(img.transform, false);
        t.font = Resources.GetBuiltinResource<Font>("LegacyRuntime.ttf");
        t.fontSize = 32;
        t.text = label;
        t.color = Color.white;
        t.rectTransform.sizeDelta = new Vector2(300, 60);
    }

    /// B を重くする：地形（草・木）と、キーワードの組み合わせの違う多くのマテリアル。カメラは地形の上を進む
    static void Heavy()
    {
        var cam = Camera.main;
        cam.transform.position = new Vector3(100, 6, 5);
        cam.transform.rotation = Quaternion.Euler(12, 0, 0);
        cam.farClipPlane = 300;
        cam.gameObject.AddComponent<Fly>();
        // 草の絵
        var g = new Texture2D(64, 128);
        for (var y = 0; y < 128; y++) for (var x = 0; x < 64; x++)
            g.SetPixel(x, y, Mathf.Abs(x - 32) < (128 - y) / 8 ? new Color(0.3f, 0.6f + y / 400f, 0.2f, 1) : new Color(0, 0, 0, 0));
        File.WriteAllBytes("Assets/Spike/Grass.png", g.EncodeToPNG());
        AssetDatabase.ImportAsset("Assets/Spike/Grass.png");
        var ti = (TextureImporter)AssetImporter.GetAtPath("Assets/Spike/Grass.png");
        ti.alphaIsTransparency = true;
        ti.SaveAndReimport();
        // 木（幹と葉）
        var tree = new GameObject("Tree");
        var trunk = GameObject.CreatePrimitive(PrimitiveType.Cylinder);
        trunk.transform.SetParent(tree.transform);
        trunk.transform.localPosition = new Vector3(0, 1, 0);
        trunk.GetComponent<Renderer>().sharedMaterial = Mat("Bark", new Color(0.35f, 0.25f, 0.15f));
        Object.DestroyImmediate(trunk.GetComponent<Collider>());
        var leaves = GameObject.CreatePrimitive(PrimitiveType.Sphere);
        leaves.transform.SetParent(tree.transform);
        leaves.transform.localPosition = new Vector3(0, 3, 0);
        leaves.transform.localScale = Vector3.one * 2.5f;
        leaves.GetComponent<Renderer>().sharedMaterial = Mat("Leaf", new Color(0.2f, 0.45f, 0.2f));
        Object.DestroyImmediate(leaves.GetComponent<Collider>());
        var prefab = PrefabUtility.SaveAsPrefabAsset(tree, "Assets/Spike/Tree.prefab");
        Object.DestroyImmediate(tree);
        // 地形
        var td = new TerrainData { heightmapResolution = 257, size = new Vector3(200, 20, 400) };
        var h = new float[257, 257];
        for (var y = 0; y < 257; y++) for (var x = 0; x < 257; x++) h[y, x] = 0.15f * Mathf.PerlinNoise(x * 0.03f, y * 0.03f);
        td.SetHeights(0, 0, h);
        td.SetDetailResolution(512, 16);
        td.detailPrototypes = new[] { new DetailPrototype { prototypeTexture = AssetDatabase.LoadAssetAtPath<Texture2D>("Assets/Spike/Grass.png"), renderMode = DetailRenderMode.GrassBillboard, minWidth = 0.5f, maxWidth = 1f, minHeight = 0.5f, maxHeight = 1.2f } };
        var d = new int[512, 512];
        for (var y = 0; y < 512; y++) for (var x = 0; x < 512; x++) d[y, x] = 6;
        td.SetDetailLayer(0, 0, 0, d);
        td.treePrototypes = new[] { new TreePrototype { prefab = prefab } };
        var trees = new TreeInstance[6000];
        var rnd = new System.Random(1);
        for (var i = 0; i < trees.Length; i++)
            trees[i] = new TreeInstance { position = new Vector3((float)rnd.NextDouble(), 0, (float)rnd.NextDouble()), widthScale = 1, heightScale = 1, color = Color.white, lightmapColor = Color.white, prototypeIndex = 0 };
        td.SetTreeInstances(trees, true);
        AssetDatabase.CreateAsset(td, "Assets/Spike/Land.asset");
        var land = Terrain.CreateTerrainGameObject(td);
        land.GetComponent<Terrain>().materialTemplate = AssetDatabase.LoadAssetAtPath<Material>("Assets/Spike/LandMat.mat") ?? Mat("LandMat", Color.white);
        land.GetComponent<Terrain>().materialTemplate.shader = Shader.Find("Universal Render Pipeline/Terrain/Lit");
        land.GetComponent<Terrain>().detailObjectDistance = 120;
        land.GetComponent<Terrain>().treeBillboardDistance = 80;
        land.transform.position = new Vector3(0, -2, 0);
        // マテリアルの組み合わせ（シェーダーの違う形を多く使わせる）
        string[] keys = { "_EMISSION", "_ALPHATEST_ON", "_SPECULAR_SETUP", "_RECEIVE_SHADOWS_OFF", "_ENVIRONMENTREFLECTIONS_OFF", "_SPECULARHIGHLIGHTS_OFF" };
        string[] shaders = { "Universal Render Pipeline/Lit", "Universal Render Pipeline/Simple Lit", "Universal Render Pipeline/Complex Lit" };
        var row = new GameObject("Variants");
        for (var i = 0; i < 64 * shaders.Length; i++)
        {
            var bits = i % 64;
            var m = new Material(Shader.Find(shaders[i / 64])) { color = Color.HSVToRGB(i / 192f, 0.6f, 0.9f) };
            for (var k = 0; k < keys.Length; k++) if ((bits & (1 << k)) != 0) m.EnableKeyword(keys[k]);
            if ((bits & 1) != 0) m.SetColor("_EmissionColor", Color.HSVToRGB(i / 192f, 1, 1));
            if ((bits & 2) != 0) m.SetFloat("_AlphaClip", 1);
            AssetDatabase.CreateAsset(m, $"Assets/Spike/V{i}.mat");
            var o = GameObject.CreatePrimitive(i % 3 == 0 ? PrimitiveType.Sphere : i % 3 == 1 ? PrimitiveType.Cube : PrimitiveType.Capsule);
            o.transform.SetParent(row.transform);
            o.transform.position = new Vector3(85 + (i % 16) * 2, 1, 20 + (i / 16) * 6);
            o.GetComponent<Renderer>().sharedMaterial = m;
        }
    }

    public static void Make()
    {
        Directory.CreateDirectory("Assets/Spike");
        Directory.CreateDirectory("Assets/Scenes");
        // A
        EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single);
        Cam(new Vector3(0, 12, -22), false);
        var sun = new GameObject("Sun").AddComponent<Light>();
        sun.type = LightType.Directional;
        sun.shadows = LightShadows.Soft;
        sun.transform.rotation = Quaternion.Euler(50, -30, 0);
        var ground = GameObject.CreatePrimitive(PrimitiveType.Plane);
        ground.transform.localScale = Vector3.one * 6;
        ground.GetComponent<Renderer>().sharedMaterial = Mat("Ground", new Color(0.4f, 0.35f, 0.3f));
        var mats = new[] { Mat("A1", Color.red), Mat("A2", Color.green), Mat("A3", Color.blue), Mat("A4", Color.yellow) };
        var root = new GameObject("Balls").AddComponent<Spin>();
        for (var i = 0; i < 600; i++)
        {
            var b = GameObject.CreatePrimitive(PrimitiveType.Sphere);
            b.transform.SetParent(root.transform);
            b.transform.position = new Vector3((i % 30 - 15) * 1.2f, 0.5f + (i / 300) * 1.2f, ((i / 30) % 10 - 5) * 1.2f);
            b.GetComponent<Renderer>().sharedMaterial = mats[i % 4];
        }
        Ui("A", new Color(0.1f, 0.4f, 0.2f));
        EditorSceneManager.SaveScene(EditorSceneManager.GetActiveScene(), "Assets/Scenes/A.unity");

        // B：違うマテリアル（放つ光・透け・金属・切り抜き）、点の光、粒、後処理
        EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single);
        Cam(new Vector3(0, 8, -18), true);
        var moon = new GameObject("Moon").AddComponent<Light>();
        moon.type = LightType.Directional;
        moon.shadows = LightShadows.Soft;
        moon.color = new Color(0.6f, 0.6f, 1f);
        moon.transform.rotation = Quaternion.Euler(30, 120, 0);
        var floor = GameObject.CreatePrimitive(PrimitiveType.Plane);
        floor.transform.localScale = Vector3.one * 5;
        floor.GetComponent<Renderer>().sharedMaterial = Mat("Floor", new Color(0.2f, 0.2f, 0.25f), m => { m.SetFloat("_Metallic", 0.8f); m.SetFloat("_Smoothness", 0.9f); });
        var bm = new[]
        {
            Mat("B1", Color.white, m => { m.EnableKeyword("_EMISSION"); m.SetColor("_EmissionColor", new Color(2f, 0.8f, 0.2f)); m.globalIlluminationFlags = MaterialGlobalIlluminationFlags.RealtimeEmissive; }),
            Mat("B2", new Color(0.3f, 0.8f, 1f, 0.4f), m => { m.SetFloat("_Surface", 1); m.SetFloat("_Blend", 0); m.SetOverrideTag("RenderType", "Transparent"); m.SetInt("_SrcBlend", (int)BlendMode.SrcAlpha); m.SetInt("_DstBlend", (int)BlendMode.OneMinusSrcAlpha); m.SetInt("_ZWrite", 0); m.EnableKeyword("_SURFACE_TYPE_TRANSPARENT"); m.renderQueue = 3000; }),
            Mat("B3", new Color(0.9f, 0.7f, 0.3f), m => { m.SetFloat("_Metallic", 1); m.SetFloat("_Smoothness", 0.7f); m.EnableKeyword("_SPECULARHIGHLIGHTS_OFF"); }),
            Mat("B4", new Color(0.5f, 1f, 0.5f), m => { m.SetFloat("_AlphaClip", 1); m.EnableKeyword("_ALPHATEST_ON"); m.SetFloat("_Cutoff", 0.3f); }),
        };
        var group = new GameObject("Cubes").AddComponent<Spin>();
        group.speed = -15;
        for (var i = 0; i < 400; i++)
        {
            var c = GameObject.CreatePrimitive(i % 2 == 0 ? PrimitiveType.Cube : PrimitiveType.Capsule);
            c.transform.SetParent(group.transform);
            c.transform.position = new Vector3((i % 20 - 10) * 1.4f, 0.6f + (i / 200) * 1.6f, ((i / 20) % 10 - 5) * 1.4f);
            c.GetComponent<Renderer>().sharedMaterial = bm[i % 4];
        }
        for (var i = 0; i < 6; i++)
        {
            var p = new GameObject("Lamp" + i).AddComponent<Light>();
            p.type = LightType.Point;
            p.range = 8;
            p.intensity = 3;
            p.color = Color.HSVToRGB(i / 6f, 0.7f, 1);
            p.transform.position = new Vector3((i - 2.5f) * 5, 2, 0);
        }
        var ps = new GameObject("Dust").AddComponent<ParticleSystem>();
        var main = ps.main;
        main.maxParticles = 2000;
        var em = ps.emission;
        em.rateOverTime = 300;
        ps.GetComponent<ParticleSystemRenderer>().sharedMaterial = new Material(Shader.Find("Universal Render Pipeline/Particles/Unlit"));
        AssetDatabase.CreateAsset(ps.GetComponent<ParticleSystemRenderer>().sharedMaterial, "Assets/Spike/Dust.mat");
        var vol = new GameObject("Volume").AddComponent<Volume>();
        var prof = ScriptableObject.CreateInstance<VolumeProfile>();
        prof.Add<Bloom>(true).intensity.Override(1.2f);
        prof.Add<Vignette>(true).intensity.Override(0.35f);
        prof.Add<ColorAdjustments>(true).postExposure.Override(0.3f);
        AssetDatabase.CreateAsset(prof, "Assets/Spike/Post.asset");
        vol.sharedProfile = prof;
        vol.isGlobal = true;
        Heavy();
        Ui("B", new Color(0.4f, 0.1f, 0.3f));
        EditorSceneManager.SaveScene(EditorSceneManager.GetActiveScene(), "Assets/Scenes/B.unity");

        EditorBuildSettings.scenes = new[] { new EditorBuildSettingsScene("Assets/Scenes/A.unity", true), new EditorBuildSettingsScene("Assets/Scenes/B.unity", true) };
        AssetDatabase.SaveAssets();
        System.Console.WriteLine("AIDC SPIKE MADE");
    }
}

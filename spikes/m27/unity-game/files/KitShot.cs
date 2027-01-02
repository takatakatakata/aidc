// 画面を写す道具。起動の引数 --shot-at があるときだけ動き、ないときは何もしない。置き場所：Assets/Kit/
//   --shot-at 2,6        写す時刻（起動からの秒）。全部写したら、アプリは自分で終わる
//   --shot-dir <場所>    写しを置く場所（省くと、アプリの保存の場所の shots）
//   --shot-size 1280x720 Mac の窓なしの起動（-batchmode）で写す大きさ
#if !UNITY_EDITOR
using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using UnityEngine;

namespace Kit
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
            if (Arg("--shot-at") == null) return;
            Application.runInBackground = true;
            if (Application.targetFrameRate <= 0) Application.targetFrameRate = 60;
            var go = new GameObject("KitShot");
            DontDestroyOnLoad(go);
            go.AddComponent<Shot>();
        }

        int w, h;
        RenderTexture rt;
        Camera cam;
        readonly List<Canvas> moved = new List<Canvas>();

        void Start()
        {
            // 窓のない起動では、画面に重ねる UI が描かれない。初めから終わりまでカメラを絵に描かせ、UI をカメラの前に置く
            if (Application.isBatchMode)
            {
                var size = (Arg("--shot-size") ?? "1280x720").Split('x').Select(int.Parse).ToArray();
                w = size[0];
                h = size[1];
                rt = new RenderTexture(w, h, 24, RenderTextureFormat.ARGB32, RenderTextureReadWrite.sRGB);
                rt.Create();
                Aim();
            }
            StartCoroutine(Run());
        }

        void LateUpdate()
        {
            if (rt != null) Aim();
        }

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

        IEnumerator Run()
        {
            var dir = Arg("--shot-dir") ?? Path.Combine(Application.persistentDataPath, "shots");
            Directory.CreateDirectory(dir);
            var times = Arg("--shot-at").Split(',').Select(s => float.Parse(s, CultureInfo.InvariantCulture)).ToArray();
            var end = new WaitForEndOfFrame();
            for (var n = 0; n < times.Length;)
            {
                yield return end;
                if (rt != null && cam != null) { Canvas.ForceUpdateCanvases(); cam.Render(); }
                if (Time.realtimeSinceStartup < times[n]) continue;
                var file = Path.Combine(dir, $"{++n}.png");
                try
                {
                    var tex = rt != null ? Read() : ScreenCapture.CaptureScreenshotAsTexture();
                    File.WriteAllBytes(file, tex.EncodeToPNG());
                    Destroy(tex);
                    Debug.Log($"KIT SHOT OK {n}.png {Time.realtimeSinceStartup:F1}秒 場面={UnityEngine.SceneManagement.SceneManager.GetActiveScene().name}");
                }
                catch (Exception e) { Debug.Log($"KIT SHOT NG {n}.png {e.Message}"); }
            }
            yield return null;
            Debug.Log("KIT SHOT END");
            Application.Quit(0);
        }

        Texture2D Read()
        {
            var before = RenderTexture.active;
            RenderTexture.active = rt;
            var tex = new Texture2D(w, h, TextureFormat.RGB24, false);
            tex.ReadPixels(new Rect(0, 0, w, h), 0, 0);
            tex.Apply();
            RenderTexture.active = before;
            return tex;
        }
    }
}
#endif

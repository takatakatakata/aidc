// M20 写しの fps の試作：v0.1.40 の AidcShot.cs の写し。-probeShot で動き、-probeMode で部分を外し、かかった時間を書く
// Mac 版だけに入ります。AIDC が -aidcShot を付けて起動したときのほかは、何もしません
#if !UNITY_EDITOR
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

namespace Probe
{
    public class ProbeShot : MonoBehaviour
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
            if (Arg("-probeShot") == null) return;
            // 前面にない窓でも進める（既定では止まったままになる）
            Application.runInBackground = true;
            if (Application.targetFrameRate <= 0) Application.targetFrameRate = 60;
            var go = new GameObject("ProbeShot");
            DontDestroyOnLoad(go);
            var shot = go.AddComponent<ProbeShot>();
            var size = (Arg("-aidcSize") ?? "1280x720").Split('x').Select(int.Parse).ToArray();
            shot.w = size[0];
            shot.h = size[1];
            shot.rt = new RenderTexture(shot.w, shot.h, 24, RenderTextureFormat.ARGB32, RenderTextureReadWrite.sRGB);
            shot.rt.Create();
            shot.Aim();
            if (shot.cam != null) shot.cam.Render();
            shot.StartCoroutine(shot.Run(Arg("-probeShot")));
        }

        static string[] modes;
        static bool Has(string m) => (modes ??= (Arg("-probeMode") ?? "").Split(',')).Contains(m);
        int w, h, pending;
        RenderTexture rt;
        Camera cam;
        readonly List<Canvas> moved = new List<Canvas>();

        // 写すあいだは、起動から終わりまで、カメラを写しの大きさの絵に描かせ、画面に重ねる UI もカメラの前に置く。
        // 窓のない起動では画面に重ねる UI が描かれず、写すときだけ切り替えると、縦横の比と UI の位置が1回遅れて変わるため。
        // 初めて描く大きさの準備（数秒かかる）は、起動のときに一度描いて済ませる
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
            var n = 0;
            foreach (var at in (Arg("-aidcAt") ?? "2").Split(',').Select(s => float.Parse(s, CultureInfo.InvariantCulture)))
            {
                while (Time.realtimeSinceStartup < at) yield return null;
                if (!Has("noeof")) yield return new WaitForEndOfFrame();
                var file = Path.Combine(dir, ++n + ".png");
                var t0 = Time.realtimeSinceStartup;
                var scene = UnityEngine.SceneManagement.SceneManager.GetActiveScene().name;
                if (cam == null) { Console.WriteLine($"AIDC SHOT NG {at}秒：カメラがありません"); continue; }
                var gc0 = GC.CollectionCount(0);
                var sw = System.Diagnostics.Stopwatch.StartNew();
                Aim();
                Canvas.ForceUpdateCanvases();
                var tAim = sw.Elapsed.TotalMilliseconds;
                if (!Has("norender")) cam.Render();
                var tRender = sw.Elapsed.TotalMilliseconds - tAim;
                var frame = Time.frameCount;
                if (Has("noread")) { Console.WriteLine($"AIDC PROBE {n} aim={tAim:F1} render={tRender:F1}"); continue; }
                pending++;
                AsyncGPUReadback.Request(rt, 0, TextureFormat.RGBA32, r =>
                {
                    var cb = System.Diagnostics.Stopwatch.StartNew();
                    if (r.hasError) { Console.WriteLine($"AIDC SHOT NG {at}秒：絵を読み出せませんでした"); pending--; return; }
                    var raw = r.GetData<byte>().ToArray();
                    var tCopy = cb.Elapsed.TotalMilliseconds;
                    var late = Time.frameCount - frame;
                    var nn = n;
                    Task.Run(() =>
                    {
                        var ts = System.Diagnostics.Stopwatch.StartNew();
                        try
                        {
                            var png = Has("noencode") ? raw : Png(raw, w, h);
                            var tEnc = ts.Elapsed.TotalMilliseconds;
                            if (!Has("nowrite")) File.WriteAllBytes(file, png);
                            Console.WriteLine($"AIDC PROBE {nn} thread encode={tEnc:F1} write={ts.Elapsed.TotalMilliseconds - tEnc:F1}");
                        }
                        catch (Exception e) { Console.WriteLine($"AIDC SHOT NG {at}秒：{e.Message}"); }
                        finally { Interlocked.Decrement(ref pending); }
                    });
                    Console.WriteLine($"AIDC PROBE {nn} callback +{late}f copy={tCopy:F1} cb={cb.Elapsed.TotalMilliseconds:F1}");
                });
                var tReq = sw.Elapsed.TotalMilliseconds - tAim - tRender;
                Console.WriteLine($"AIDC PROBE {n} @{t0:F2} scene={scene} aim={tAim:F1} render={tRender:F1} request={tReq:F1} gc+{GC.CollectionCount(0) - gc0}");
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
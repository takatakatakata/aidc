// M20 技術検証 t6：-aidcShot <png> を付けて起動すると、決めた時間に画面を写して終える
using System;
using System.Collections;
using UnityEngine;

public class AidcShot : MonoBehaviour
{
    [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.AfterSceneLoad)]
    static void Boot()
    {
        var a = Environment.GetCommandLineArgs();
        var i = Array.IndexOf(a, "-aidcShot");
        if (i < 0 || i + 1 >= a.Length) return;
        // 前面にない窓でも進める（既定では止まったままになる）
        Application.runInBackground = true;
        var go = new GameObject("AidcShot");
        DontDestroyOnLoad(go);
        go.AddComponent<AidcShot>().StartCoroutine(Shot(a[i + 1]));
    }
    static IEnumerator Shot(string path)
    {
        yield return new WaitForSecondsRealtime(2);
        Texture2D t;
        if (Application.isBatchMode)
        {
            // 窓を出さないとき（-batchmode）は画面がないので、カメラを絵に描かせて写す
            var rt = new RenderTexture(1280, 720, 24, RenderTextureFormat.ARGB32, RenderTextureReadWrite.sRGB);
            Camera.main.targetTexture = rt;
            Camera.main.Render();
            RenderTexture.active = rt;
            t = new Texture2D(1280, 720, TextureFormat.RGBA32, false);
            t.ReadPixels(new Rect(0, 0, 1280, 720), 0, 0);
            t.Apply();
        }
        else
        {
            yield return new WaitForEndOfFrame();
            t = ScreenCapture.CaptureScreenshotAsTexture();
        }
        System.IO.File.WriteAllBytes(path, t.EncodeToPNG());
        Debug.Log($"AIDC_SHOT {t.width}x{t.height} {SystemInfo.graphicsDeviceType} fps={Time.frameCount / Time.realtimeSinceStartup:F0}");
        Application.Quit(0);
    }
}

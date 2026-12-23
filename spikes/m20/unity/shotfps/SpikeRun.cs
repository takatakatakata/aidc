// M20 写しの fps の試作：遊びの代わりに動くもの。1秒ごとの fps と、遅いコマ（25ms 超）を、写しの時刻と並べて書く
//   -spikeScene2 <秒>：その時刻に2つ目の場面（B）に移る（既定 6）
//   -spikeHeap <個>：生きたまま持つ小さな物の数（ゲームのヒープの代わり。既定 1500000）
//   -spikeEnd <秒>：数え終わる時刻（既定 12）
using System;
using System.Collections.Generic;
using System.Globalization;
using UnityEngine;
using UnityEngine.SceneManagement;

public class SpikeRun : MonoBehaviour
{
    static string Arg(string name)
    {
        var a = Environment.GetCommandLineArgs();
        var i = Array.IndexOf(a, name);
        return i >= 0 && i + 1 < a.Length ? a[i + 1] : null;
    }
    static float F(string name, float d) => Arg(name) is string s ? float.Parse(s, CultureInfo.InvariantCulture) : d;

    class Node { public Node next; public int a; public string s; }
    static Node keep;
    static SpikeRun me;

    [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.BeforeSceneLoad)]
    static void Boot()
    {
        if (me != null) return;
        var n = (int)F("-spikeHeap", 1500000);
        for (var i = 0; i < n; i++) keep = new Node { next = keep, a = i, s = (i % 7 == 0) ? i.ToString() : null };
        var go = new GameObject("SpikeRun");
        DontDestroyOnLoad(go);
        me = go.AddComponent<SpikeRun>();
    }

    float scene2, end, start = 2f;
    bool moved, done;
    float secStart = -1; int secFrames; float secWorst;
    readonly List<float> perSec = new List<float>();
    int frames; float t0;
    readonly List<string> slow = new List<string>();
    float churn, counted, transWorst;

    int renders;
    int loaded;
    void OnEnable()
    {
        UnityEngine.Rendering.RenderPipelineManager.endContextRendering += (c, l) => renders++;
        SceneManager.sceneLoaded += (sc, m) => { if (moved) loaded = Time.frameCount; };
    }
    void Start()
    {
        scene2 = F("-spikeScene2", 6);
        end = F("-spikeEnd", 12);
    }

    void Update()
    {
        var now = Time.realtimeSinceStartup;
        var dt = Time.unscaledDeltaTime;
        // ゲームらしい小さなごみ（毎コマ少し）
        churn += new float[64].Length;
        if (!moved && now >= scene2) { moved = true; SceneManager.LoadScene("B"); Console.WriteLine($"AIDC SPIKE SCENE B {now:F2}"); }
        if (done || now < start) return;
        // 場面の切り替え（読み込みと、そのあとの5コマ）は数えない（ゲームの fps の記録が暗転の間を数えないのと同じ）
        if (moved && (loaded == 0 || Time.frameCount < loaded + 5)) { secStart = -2; if (loaded != 0) transWorst = Mathf.Max(transWorst, dt); return; }
        if (secStart == -2) { secStart = now; secFrames = 0; secWorst = 0; return; }
        if (secStart < 0) { secStart = now; t0 = now; return; }
        frames++;
        counted += dt;
        secFrames++;
        secWorst = Mathf.Max(secWorst, dt);
        if (dt > 0.025f) slow.Add($"{now:F2}s {dt * 1000:F0}ms");
        if (now - secStart >= 1f)
        {
            var fps = secFrames / (now - secStart);
            perSec.Add(fps);
            Console.WriteLine($"AIDC SPIKE SEC {secStart:F2}-{now:F2} fps={fps:F1} worst={secWorst * 1000:F0}ms renders={renders}");
            renders = 0;
            secStart = now; secFrames = 0; secWorst = 0;
        }
        if (now >= end)
        {
            done = true;
            var min = float.MaxValue;
            foreach (var f in perSec) min = Mathf.Min(min, f);
            Console.WriteLine($"AIDC SPIKE SLOW {string.Join(" | ", slow)} （場面の切り替えの中のいちばん長いコマ {transWorst * 1000:F0}ms）");
            Console.WriteLine($"AIDC SPIKE FPS avg={frames / counted:F1} min1s={min:F1} frames={frames} gc={GC.CollectionCount(0)} heapMB={GC.GetTotalMemory(false) / 1048576}");
        }
    }
}

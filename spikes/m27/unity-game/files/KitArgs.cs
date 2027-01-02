// 起動の引数を読む。iPhone・iPad では Environment.GetCommandLineArgs() に届かないため、KitArgs.mm を通して読む。置き場所：Assets/Kit/
using System;
#if UNITY_IOS && !UNITY_EDITOR
using System.Runtime.InteropServices;
#endif

namespace Kit
{
    public static class Args
    {
#if UNITY_IOS && !UNITY_EDITOR
        [DllImport("__Internal")] static extern int KitArgCount();
        [DllImport("__Internal")] static extern string KitArg(int index);

        static string[] Read()
        {
            var a = new string[KitArgCount()];
            for (var i = 0; i < a.Length; i++) a[i] = KitArg(i);
            return a;
        }
#else
        static string[] Read() => Environment.GetCommandLineArgs();
#endif
        static string[] all;
        public static string[] All => all ??= Read();

        public static bool Has(string name) => Array.IndexOf(All, name) >= 0;

        /// 引数の次の値（例：Get("--scene")）。なければ null
        public static string Get(string name)
        {
            var i = Array.IndexOf(All, name);
            return i >= 0 && i + 1 < All.Length ? All[i + 1] : null;
        }
    }
}

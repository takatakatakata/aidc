// M20 技術検証 t3：Unity（とその子のプロセス）が、読ませない場所を読めないことを確かめる。中身は出さず、読めたかだけを書く
using System;
using System.IO;
using UnityEditor;

public static class AidcProbe
{
    public static void BuildMac()
    {
        foreach (var p in (Environment.GetEnvironmentVariable("AIDC_PROBE") ?? "").Split(':'))
        {
            if (p == "") continue;
            try
            {
                if (Directory.Exists(p)) Directory.GetFileSystemEntries(p); else File.ReadAllBytes(p);
                Console.WriteLine("AIDC_READ readable " + p);
            }
            catch (Exception e) { Console.WriteLine("AIDC_READ " + e.GetType().Name + " " + p); }
        }
        AidcSample.BuildMac();
    }
}

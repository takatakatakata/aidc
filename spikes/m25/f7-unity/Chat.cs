// M25 F7 の見本：段階E・F5 のチャットのサーバーに、インストールするアプリ（Unity）からつなぐ。
// サーバーの住所は書き込まず、アプリを開いたリンクの # の後ろの aidc= から受け取る。鍵が入っているので、画面にも記録にも出さない。
using System;
using System.Collections.Generic;
using System.Net.WebSockets;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using UnityEngine;

public class Chat : MonoBehaviour
{
    [Serializable] class Message { public string cid, name, text; public bool mine; }
    [Serializable] class Received { public string type; public Message message; public Message[] messages; }
    [Serializable] class Join { public string type = "join", id, name; }
    [Serializable] class Say { public string type = "say", cid, text; }

    readonly List<Message> log = new();
    string address, id, draft = "", state = "つなぐ先がありません。AIDC の「アプリで開く」から開いてください";
    ClientWebSocket socket;
    CancellationTokenSource stop;
    Vector2 scroll;
    bool connecting;
    TouchScreenKeyboard keyboard;
    float openAt = -1;

    [RuntimeInitializeOnLoadMethod]
    static void Begin()
    {
        Application.runInBackground = true;
        var camera = new GameObject("Camera").AddComponent<Camera>();
        camera.clearFlags = CameraClearFlags.SolidColor;
        camera.backgroundColor = new Color(0.96f, 0.97f, 0.96f);
        new GameObject("Chat").AddComponent<Chat>();
    }

    void Start()
    {
        id = PlayerPrefs.GetString("id", "");
        if (id == "") PlayerPrefs.SetString("id", id = Guid.NewGuid().ToString("N"));
        Application.deepLinkActivated += Open;
        Open(Application.absoluteURL);
        // Mac での確かめ用（リンクの代わりに引数で渡す）
        var args = Environment.GetCommandLineArgs();
        for (var i = 0; i + 1 < args.Length; i++)
        {
            if (args[i] == "-link") Open(args[i + 1]);
            if (args[i] == "-say") draft = args[i + 1];
        }
    }

    void Open(string link)
    {
        var m = Regex.Match(link ?? "", "#(?:.*&)?aidc=([^&]+)");
        if (!m.Success) return;
        address = Uri.UnescapeDataString(m.Groups[1].Value).TrimEnd('/');
        Connect();
    }

    async void Connect()
    {
        stop?.Cancel();
        var mine = stop = new CancellationTokenSource();
        while (!mine.IsCancellationRequested)
        {
            using var ws = new ClientWebSocket();
            try
            {
                state = "つないでいます";
                connecting = true;
                using var late = CancellationTokenSource.CreateLinkedTokenSource(mine.Token);
                late.CancelAfter(8000);
                await ws.ConnectAsync(new Uri(Regex.Replace(address, "^http", "ws") + "/"), late.Token);
                socket = ws;
                connecting = false;
                await Send(new Join { id = id, name = "Unity の人" });
                state = "つながりました";
                Debug.Log("AIDC CONNECTED");
                if (draft != "" && Application.platform == RuntimePlatform.OSXPlayer) SayDraft();
                await Receive(ws, mine.Token);
            }
            catch (Exception e)
            {
                if (!mine.IsCancellationRequested) connecting = false;
                // 住所が文に入ることがあるため、種類だけを残す
                Debug.Log("AIDC CLOSED " + e.GetType().Name + " " + (e.InnerException?.GetType().Name ?? ""));
            }
            if (mine.IsCancellationRequested) return;
            state = "切れました。つなぎ直しています";
            await Awaitable.WaitForSecondsAsync(2);
        }
    }

    async Awaitable Receive(ClientWebSocket ws, CancellationToken token)
    {
        var part = new byte[8192];
        var all = new List<byte>();
        while (ws.State == WebSocketState.Open)
        {
            var r = await ws.ReceiveAsync(new ArraySegment<byte>(part), token);
            if (r.MessageType == WebSocketMessageType.Close) return;
            all.AddRange(new ArraySegment<byte>(part, 0, r.Count));
            if (!r.EndOfMessage) continue;
            var got = JsonUtility.FromJson<Received>(Encoding.UTF8.GetString(all.ToArray()));
            all.Clear();
            if (got.type == "history") { log.Clear(); log.AddRange(got.messages); }
            if (got.type == "message") log.Add(got.message);
            if (log.Count > 0) Debug.Log("AIDC HEARD " + log[^1].name + "：" + log[^1].text);
            scroll.y = float.MaxValue;
        }
    }

    async Awaitable Send(object o) =>
        await socket.SendAsync(new ArraySegment<byte>(Encoding.UTF8.GetBytes(JsonUtility.ToJson(o))), WebSocketMessageType.Text, true, CancellationToken.None);

    async void SayDraft()
    {
        var text = draft.Trim();
        if (text == "" || socket?.State != WebSocketState.Open) return;
        draft = "";
        if (keyboard != null)
        {
            keyboard.text = "";
            keyboard.active = false;
            keyboard = null;
        }
        try { await Send(new Say { cid = Guid.NewGuid().ToString("N"), text = text }); }
        catch (Exception e) { draft = text; Debug.Log("AIDC CLOSED " + e.GetType().Name); }
    }

    void Update()
    {
        if (keyboard != null)
        {
            draft = keyboard.text;
            if (keyboard.status != TouchScreenKeyboard.Status.Visible) keyboard = null;
        }
        // 開いているときに画面を押すと、iOS は少し遅れてキーボードを閉じる。閉じ終わるのを待って開く（待たないと、開いたものまで閉じる）
        if (openAt < 0 || Time.unscaledTime < openAt) return;
        openAt = -1;
        keyboard = TouchScreenKeyboard.Open(draft, TouchScreenKeyboardType.Default);
    }

    void OnApplicationPause(bool paused)
    {
        // 裏に回っている間に切れていれば、戻ったときにすぐつなぎ直す
        if (!paused && address != null && !connecting && socket?.State != WebSocketState.Open) Connect();
    }

    void OnGUI()
    {
        var safe = Screen.safeArea;
        var u = Mathf.Min(Screen.width, Screen.height) / 375f;
        var text = new GUIStyle(GUI.skin.label) { fontSize = (int)(16 * u), wordWrap = true };
        text.normal.textColor = text.hover.textColor = new Color(0.1f, 0.14f, 0.12f);
        var button = new GUIStyle(GUI.skin.button) { fontSize = (int)(16 * u) };
        var field = new GUIStyle(GUI.skin.textField) { fontSize = (int)(16 * u), padding = new RectOffset((int)(8 * u), (int)(8 * u), (int)(10 * u), 0) };
        GUI.skin.verticalScrollbar.fixedWidth = 0;
        // 送る欄は上に置く（画面のキーボードで隠れないように）
        GUILayout.BeginArea(new Rect(safe.x + 16 * u, Screen.height - safe.yMax + 8 * u, safe.width - 32 * u, safe.height - 16 * u));
        GUILayout.Label("ひとことチャット（Unity）", new GUIStyle(text) { fontSize = (int)(20 * u) });
        GUILayout.Label(state, text);
        GUILayout.BeginHorizontal();
        if (!TouchScreenKeyboard.isSupported) draft = GUILayout.TextField(draft, 200, field, GUILayout.Height(44 * u));
        // OnGUI の入力欄は、送って空にしても画面のキーボードが前の文を書き戻す。キーボードを自分で開いて、文を受け取る
        else if (GUILayout.Button(draft == "" ? "文字を入れる" : draft, new GUIStyle(field) { alignment = TextAnchor.UpperLeft }, GUILayout.Height(44 * u), GUILayout.ExpandWidth(true)))
            openAt = Time.unscaledTime + 0.3f;
        if (GUILayout.Button("送る", button, GUILayout.Width(72 * u), GUILayout.Height(44 * u))) SayDraft();
        GUILayout.EndHorizontal();
        GUILayout.Space(8 * u);
        scroll = GUILayout.BeginScrollView(scroll);
        foreach (var m in log) GUILayout.Label((m.mine ? "自分：" : m.name + "：") + m.text, text);
        GUILayout.EndScrollView();
        GUILayout.EndArea();
    }
}

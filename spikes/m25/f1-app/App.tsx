// M25 F1：アプリから、プレビューのサーバーにつながるかを見る小さなアプリ。
// 接続先はアプリに書かず、開いたリンクの aidc=… から受け取る。無ければ入力する
import { useEffect, useRef, useState } from "react";
import { Linking, Pressable, ScrollView, Text, TextInput, View } from "react-native";

const pick = (url: string | null) => {
  const m = /[?&#]aidc=([^&#]+)/.exec(url ?? "");
  return m ? decodeURIComponent(m[1]) : "";
};

export default function App() {
  const [opened, setOpened] = useState<string | null>(null);
  const [to, setTo] = useState("");
  const [state, setState] = useState("接続先を待っています");
  const [log, setLog] = useState<string[]>([]);
  const ws = useRef<WebSocket | null>(null);

  const connect = (address: string, url: string | null) => {
    ws.current?.close();
    setState("つないでいます");
    const s = new WebSocket(address);
    ws.current = s;
    s.onopen = () => {
      setState("つながりました");
      s.send(JSON.stringify({ hello: "app", opened: url }));
    };
    s.onmessage = (e) => setLog((l) => [String(e.data), ...l].slice(0, 12));
    s.onerror = (e) => setLog((l) => [`エラー ${(e as unknown as { message?: string }).message ?? ""}`, ...l]);
    s.onclose = (e) => ws.current === s && setState(`切れました（${e.code}）`);
  };

  useEffect(() => {
    const got = (url: string | null) => {
      setOpened(url);
      const a = pick(url);
      if (!a) return;
      setTo(a);
      connect(a, url);
    };
    void Linking.getInitialURL().then(got);
    const sub = Linking.addEventListener("url", (e) => got(e.url));
    return () => sub.remove();
  }, []);

  const big = { fontSize: 20, padding: 14 } as const;
  return (
    <View style={{ flex: 1, paddingTop: 60, backgroundColor: "#fff" }}>
      <Text style={big}>{state}</Text>
      <TextInput
        style={{ ...big, borderWidth: 1, margin: 12 }}
        value={to}
        onChangeText={setTo}
        placeholder="接続先"
        autoCapitalize="none"
        autoCorrect={false}
      />
      <Pressable style={{ backgroundColor: "#1a6b50", margin: 12 }} onPress={() => connect(to, opened)}>
        <Text style={{ ...big, color: "#fff" }}>つなぐ</Text>
      </Pressable>
      <Pressable
        style={{ backgroundColor: "#1a6b50", margin: 12 }}
        onPress={() => ws.current?.send(JSON.stringify({ say: "アプリから" }))}
      >
        <Text style={{ ...big, color: "#fff" }}>送る</Text>
      </Pressable>
      <Text style={{ padding: 12 }}>開いたリンク：{opened ?? "なし"}</Text>
      <ScrollView>
        {log.map((x, i) => (
          <Text key={`${i}-${x}`} style={{ padding: 8, fontSize: 16 }}>
            {x}
          </Text>
        ))}
      </ScrollView>
    </View>
  );
}

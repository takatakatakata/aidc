import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";

export default function App() {
  const [items, setItems] = useState<{ id: number; name: string }[]>([]);
  const [count, setCount] = useState(0);
  const [text, setText] = useState("");
  const add = () => {
    setItems([...items, { id: Date.now(), name: text }]);
    setCount(items.length + 1);
    setText("");
  };
  return (
    <View style={s.page}>
      <Text style={s.title}>買い物メモ</Text>
      <TextInput style={s.input} value={text} onChangeText={setText} placeholder="品名" accessibilityLabel="品名" />
      <View style={s.row}>
        <Pressable style={s.button} onPress={add} accessibilityRole="button">
          <Text>追加</Text>
        </Pressable>
        <Text>{`${count}件`}</Text>
        <Pressable style={[s.button, s.clear]} onPress={() => setItems([])} accessibilityRole="button">
          <Text>すべて削除</Text>
        </Pressable>
      </View>
      <ScrollView keyboardShouldPersistTaps="handled">
        {items.map((x) => (
          <View key={x.id} style={s.row}>
            <Text>{x.name}</Text>
            <Pressable
              style={s.button}
              onPress={() => setItems(items.filter((y) => y.id !== x.id))}
              accessibilityRole="button"
              accessibilityLabel={`${x.name}を削除`}
            >
              <Text>削除</Text>
            </Pressable>
          </View>
        ))}
      </ScrollView>
    </View>
  );
}
const s = StyleSheet.create({
  page: { flex: 1, padding: 24, paddingTop: 80, backgroundColor: "#fff" },
  title: { fontSize: 24, fontWeight: "600" },
  input: { borderWidth: 1, borderColor: "#888", padding: 12, marginVertical: 16 },
  row: { flexDirection: "row", alignItems: "center", gap: 16, paddingVertical: 8 },
  button: { borderWidth: 1, borderColor: "#888", padding: 12 },
  clear: { marginLeft: 190 },
});

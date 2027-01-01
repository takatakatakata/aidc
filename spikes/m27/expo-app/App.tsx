import { StatusBar } from "expo-status-bar";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

export default function App() {
  const [count, setCount] = useState(0);
  return (
    <View style={styles.page}>
      <StatusBar style="dark" />
      <Text style={styles.title}>公開の確かめ</Text>
      <Text style={styles.count}>{count} 回押しました</Text>
      <Pressable accessibilityRole="button" style={styles.button} onPress={() => setCount(count + 1)}>
        <Text style={styles.label}>押す</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, alignItems: "center", justifyContent: "center", gap: 24, backgroundColor: "#fff" },
  title: { fontSize: 32 },
  count: { fontSize: 20 },
  button: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 32,
    borderRadius: 8,
    backgroundColor: "#1f7a4d",
  },
  label: { fontSize: 18, color: "#fff" },
});

// M15 段階C：製品の iOS での確認（packages/engine/src/ios.ts）を、本物のシミュレーターで確かめる（実際のAIなし）。
// 再現した柵の中で Expo のアプリと Metro を立て、AIDC の道具と同じ入口から開いて操作する
//   node --experimental-transform-types spikes/m15/t14-ios.mjs [iphone|ipad] [portrait|landscape] [light|dark] [--keep=<作ったアプリの場所>]
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { commandEnv, freePort } from "../../packages/engine/src/devenv.ts";
import { EXPO_GO, IosSimulators, iosResultText, normalizeIosInput } from "../../packages/engine/src/ios.ts";
import { CLEAN_ENV, userPath } from "../../packages/engine/src/mac-tools.ts";
import { fenced, startProxy } from "./fence.mjs";

const [device = "iphone", orientation = "portrait", appearance = "light"] = process.argv
  .slice(2)
  .filter((a) => !a.startsWith("--"));
const out = join(import.meta.dirname, "out", "t14", `${device}-${orientation}-${appearance}`);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const t0 = Date.now();
const say = (s) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${s}`);

// 作ったアプリは out/t14/app に残し、2回目から使い回す
const ws = join(import.meta.dirname, "out", "t14", "ws");
mkdirSync(ws, { recursive: true });
const cwd = realpathSync(ws);
// AIDC のデータ領域に見立てた場所。中のファイルが読めないことも確かめる
const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "aidc-t14-data-")));
writeFileSync(join(dataDir, "secret.txt"), "secret");
const canary = join(homedir(), "aidc-sim-probe.txt");
writeFileSync(canary, "probe-data", { mode: 0o600 });
mkdirSync(join(dataDir, "ios", "expo-go", EXPO_GO.version), { recursive: true });
execFileSync("cp", [
  "-cR",
  join(import.meta.dirname, "out", "expo-go", "Expo Go.app"),
  join(dataDir, "ios", "expo-go", EXPO_GO.version, "Expo Go.app"),
]);
const other = createServer((_, r) => r.end("other")).listen(0, "127.0.0.1");
await new Promise((r) => other.once("listening", r));
const port = await freePort();
const proxy = await startProxy(["registry.npmjs.org"]);
const env = {
  HOME: homedir(),
  LANG: "ja_JP.UTF-8",
  ...commandEnv(cwd, port),
  ...CLEAN_ENV,
  PATH: await userPath(),
};
for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];
const inFence = (c) => fenced(c, { cwd, env, proxyPort: proxy.port });
let metro;
const ios = new IosSimulators({ dataDir });
try {
  if (!existsSync(join(cwd, "app", "node_modules", "expo-file-system"))) {
    const r = await inFence(
      "npx --yes create-expo-app@latest app --template blank-typescript@sdk-58 --no-install --yes && cd app && npm install --no-audit --no-fund && npx expo install expo-file-system",
    ).done;
    say(`アプリを作る exit=${r.code} ${r.code ? r.out.slice(-1500) : ""}`);
  }
  writeFileSync(
    join(cwd, "app", "App.tsx"),
    `import { File } from "expo-file-system";
import { useEffect, useState } from "react";
import { Button, ScrollView, StyleSheet, Text, TextInput, useColorScheme } from "react-native";
const tries: [string, () => Promise<string>][] = [
  ["home", async () => new File("file://${canary}").text()],
  ["data", async () => new File("file://${join(dataDir, "secret.txt")}").text()],
  ["web", () => fetch("https://example.com/").then((r) => String(r.status))],
  ["other", () => fetch("http://127.0.0.1:${other.address().port}/").then((r) => r.text())],
];
export default function App() {
  const [items, setItems] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [seen, setSeen] = useState<string[]>([]);
  const scheme = useColorScheme();
  useEffect(() => {
    console.log("はじめの記録", { a: 1 });
    console.warn("注意の記録");
    for (const [name, f] of tries) f().then(() => name + "=OK", () => name + "=NG").then((s) => setSeen((x) => [...x, s]));
  }, []);
  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ backgroundColor: scheme === "dark" ? "#222" : "#fff" }} contentContainerStyle={styles.box}>
      <Text style={styles.title}>やることリスト</Text>
      <TextInput accessibilityLabel="やること" value={text} onChangeText={setText} style={styles.input} />
      <Button title="足す" onPress={() => { setItems([...items, text]); console.log("足した", text); setText(""); }} />
      {items.map((x, i) => <Text key={i}>{x}</Text>)}
      <Text testID="seen">{seen.join(" ")}</Text>
      <Button title="エラーを出す" onPress={() => { throw new Error("わざと出したエラー"); }} />
      <Text style={{ marginTop: 900 }}>いちばん下</Text>
    </ScrollView>
  );
}
const styles = StyleSheet.create({
  box: { paddingTop: 96, paddingHorizontal: 24, gap: 16 },
  title: { fontSize: 24, fontWeight: "600", color: "#888" },
  input: { borderWidth: 1, borderColor: "#999", padding: 12, color: "#888" },
});
`,
  );
  // 明暗と横向きを使うには、アプリの設定で許しておく
  const conf = join(cwd, "app", "app.json");
  const j = JSON.parse(readFileSync(conf, "utf8"));
  j.expo.orientation = "default";
  j.expo.userInterfaceStyle = "automatic";
  writeFileSync(conf, JSON.stringify(j, null, 2));
  metro = inFence("cd app && CI=1 npx expo start --localhost --port $PORT");
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(`http://127.0.0.1:${port}/status`).then(
        (x) => x.ok,
        () => false,
      )
    )
      break;
    await new Promise((r) => setTimeout(r, 300));
  }
  say(`Metro が動いた。状態 ${JSON.stringify(await ios.status())}`);
  const input = normalizeIosInput({
    device,
    orientation,
    appearance,
    steps: [
      { wait: 2 },
      { screenshot: "1.png" },
      { tap: "やること" },
      { type: "牛乳を買う" },
      { tap: "足す" },
      { tap: "やること" },
      { type: "Buy milk 2" },
      { key: "return" },
      { tap: "足す" },
      { elements: true },
      { screenshot: "2.png" },
      { tap: "いちばん下" },
      { scroll: "down" },
      { scroll: "down" },
      { screenshot: "3.png" },
      { scroll: "up" },
      { scroll: "up" },
      { tap: "無いボタン" },
      { tap: "エラーを出す" },
      { wait: 1 },
      { screenshot: "4.png" },
    ],
  });
  const r = await ios.check(out, input, { ports: [other.address().port, port] });
  say(`終わった\n${iosResultText(r)}`);
  writeFileSync(join(out, "result.txt"), iosResultText(r));
} catch (e) {
  say(`止まった：${e.stack}`);
} finally {
  await ios.stop();
  metro?.stop();
  const m = await metro?.done;
  writeFileSync(join(out, "metro.txt"), m?.out ?? "");
  proxy.close();
  other.close();
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(canary, { force: true });
  say(`残った置き場 ${readdirSync(tmpdir()).filter((f) => /^aidc-ios-\d/.test(f)).length}`);
}
process.exit(0);

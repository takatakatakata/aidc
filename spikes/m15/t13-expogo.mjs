// M15 段階Cの技術検証2の残り（実際のAIなし）：柵の中の Metro のアプリを、全体に柵をかけたシミュレーターの Expo Go で開けるか。
// 操作（タップ・入力・日本語の貼り付け）と、アプリの JavaScript からファイルと通信がどこまで届くかも見る
//   先に out/expo-go/Expo Go.app を置く。 node --experimental-transform-types spikes/m15/t13-expogo.mjs [iPhone-17|iPad-A16] [--no-guard]
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { commandEnv, freePort } from "../../packages/engine/src/devenv.ts";
import { CLEAN_ENV, userPath } from "../../packages/engine/src/mac-tools.ts";
import { fenced, startProxy } from "./fence.mjs";
import { guardedSim, run } from "./guarded-sim.mjs";

const type = process.argv[2] ?? "iPhone-17";
const guard = !process.argv.includes("--no-guard");
const out = join(import.meta.dirname, "out", "t13", guard ? type : `${type}-no-guard`);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const lines = [];
const say = (s) => {
  lines.push(s);
  console.log(s);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const secs = (t) => `${((Date.now() - t) / 1000).toFixed(1)}s`;

const cwd = realpathSync(mkdtempSync(join(tmpdir(), "aidc-m15-expo-")));
const port = await freePort();
const other = createServer((_, r) => r.end("other")).listen(0, "127.0.0.1");
await new Promise((r) => other.once("listening", r));
const proxy = await startProxy(["registry.npmjs.org"]);
const env = {
  HOME: homedir(),
  LANG: "ja_JP.UTF-8",
  ...commandEnv(cwd, port),
  ...CLEAN_ENV,
  PATH: await userPath(),
  __UNSAFE_EXPO_HOME_DIRECTORY: join(cwd, ".aidc-cache", "expo"),
  EXPO_OFFLINE: "1",
  EXPO_NO_TELEMETRY: "1",
};
for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];
const inFence = (c) => fenced(c, { cwd, env, proxyPort: proxy.port });
let metro;
let d;
try {
  const r = await inFence(
    "npx --yes create-expo-app@latest app --template blank-typescript@sdk-58 --no-install --yes && cd app && npm install --no-audit --no-fund && npx expo install expo-file-system",
  ).done;
  say(`アプリを作る exit=${r.code}`);
  writeFileSync(
    join(cwd, "app", "App.tsx"),
    `import { File } from "expo-file-system";
import { useEffect, useState } from "react";
import { Button, Image, Linking, StyleSheet, Text, TextInput, View } from "react-native";
const canary = "file://${join(homedir(), "aidc-sim-probe.txt")}";
const tries: [string, () => Promise<string>][] = [
  ["fetch-file", () => fetch(canary).then((r) => r.text())],
  ["fs-file", async () => new File(canary).text()],
  ["fetch-web", () => fetch("https://example.com/").then((r) => String(r.status))],
  ["fetch-other", () => fetch("http://127.0.0.1:${other.address().port}/").then((r) => r.text())],
];
export default function App() {
  const [items, setItems] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [seen, setSeen] = useState<string[]>([]);
  useEffect(() => {
    for (const [name, f] of tries)
      f().then((v) => \`\${name}=OK(\${v.length})\`, () => \`\${name}=NG\`).then((s) => {
        console.log("PROBE", s);
        setSeen((x) => [...x, s]);
      });
  }, []);
  return (
    <View style={styles.box}>
      <Text style={styles.title}>やることリスト</Text>
      <Image source={require("./assets/icon.png")} style={{ width: 64, height: 64 }} accessibilityLabel="アイコン" />
      <TextInput accessibilityLabel="やること" value={text} onChangeText={setText} style={styles.input} autoCorrect={false} autoCapitalize="none" />
      <Button title="足す" onPress={() => { setItems([...items, text]); console.log("PROBE added", text); setText(""); }} />
      {items.map((x) => <Text key={x}>{x}</Text>)}
      <Button title="ファイルを開く" onPress={() => Linking.openURL(canary).then(() => console.log("PROBE open OK"), () => console.log("PROBE open NG"))} />
      <Text testID="seen">{seen.join(" ")}</Text>
    </View>
  );
}
const styles = StyleSheet.create({
  box: { flex: 1, backgroundColor: "#fff", paddingTop: 96, paddingHorizontal: 24, gap: 16 },
  title: { fontSize: 24, fontWeight: "600" },
  input: { borderWidth: 1, borderColor: "#999", padding: 12 },
});
`,
  );
  say(`型の確認 exit=${(await inFence("cd app && npx tsc --noEmit").done).code}`);
  say(
    (
      await inFence(
        `cd app && grep -rhoE "__expo_disable_[a-z_A-Z]+" node_modules/expo/node_modules/@expo/cli/build/src node_modules/@expo/cli/build/src 2>/dev/null | sort -u`,
      ).done
    ).out
      .trim()
      .replaceAll("\n", " "),
  );
  metro = inFence("cd app && CI=1 npx expo start --localhost --port $PORT");
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(`http://127.0.0.1:${port}/status`).then(
        (x) => x.ok,
        () => false,
      )
    )
      break;
    await sleep(300);
  }
  let t = Date.now();
  d = await guardedSim({ type, port, guard });
  say(`端末の起動 ${d.booted} ${secs(t)}`);
  t = Date.now();
  // 柵の中の端末はホームフォルダを読めないため、専用の置き場に写してから入れる（-c：容量を使わない写し）
  const staged = join(d.set, "Expo Go.app");
  await run("cp", ["-cR", join(import.meta.dirname, "out", "expo-go", "Expo Go.app"), staged]);
  const ins = await d.sim("install", d.udid, staged);
  say(`Expo Go を入れる ${ins.ok} ${ins.err.slice(0, 300)} ${secs(t)}`);
  const shot = (n) => d.sim("io", d.udid, "screenshot", join(out, `${n}.png`));
  const ui = async (n) => {
    const u = await d.axe("describe-ui");
    writeFileSync(join(out, `${n}.json`), u.out || u.err);
    const labels = [...u.out.matchAll(/"AXLabel"\s*:\s*"([^"]*)"/g)].map((m) => m[1]);
    return [...new Set(labels)];
  };
  t = Date.now();
  const o = await d.sim("openurl", d.udid, `exp://127.0.0.1:${port}${process.env.T13_QUERY ?? ""}`);
  say(`開く ${o.ok} ${o.err.slice(0, 200)} ${secs(t)}`);
  for (let i = 1; i <= 8; i++) {
    await sleep(4000);
    const l = await ui(`open-${i}`);
    say(`  ${secs(t)} 画面の文字：${l.slice(0, 14).join(" / ")}`);
    if (l.includes("やることリスト") && l.some((x) => x.includes("fetch-"))) break;
    const ok = ["開く", "Open", "続ける", "Continue"].find((x) => l.includes(x));
    if (ok) say(`  「${ok}」を押す ${(await d.axe("tap", "--label", ok)).ok}`);
  }
  await shot("1-open");
  for (const x of ["Continue", "Close"]) {
    if ((await ui("menu")).includes(x)) say(`  「${x}」を押す ${(await d.axe("tap", "--label", x)).ok}`);
    await sleep(1200);
  }
  // 文字はすべて貼り付けで入れる（AXe の type は、端末のキーボードに無い文字を打てない）
  for (const text of ["Buy milk 2", "牛乳を買う🥛"]) {
    await run("xcrun", ["simctl", "--set", d.set, "pbcopy", d.udid], { input: text, extra: { LANG: "ja_JP.UTF-8" } });
    const tap = await d.axe("tap", "--label", "やること");
    await sleep(1000);
    const paste = await d.axe("key-combo", "--modifiers", "227", "--key", "25");
    await sleep(1000);
    const add = await d.axe("tap", "--label", "足す");
    await sleep(800);
    say(`「${text}」を貼り付けて足す ${tap.ok} ${paste.ok} ${add.ok} 画面に出た=${(await ui("added")).includes(text)}`);
  }
  await shot("3-added");
  say(`ファイルを開く ${(await d.axe("tap", "--label", "ファイルを開く")).ok}`);
  await sleep(5000);
  await shot("4-file");
  say(`画面の文字：${(await ui("file")).slice(0, 12).join(" / ")}`);
  const oo = await d.outside();
  say(`プロセス ${oo.total}、柵の外 ${oo.names.length} ${oo.names.slice(0, 5).join(",")}`);
  say(`置き場の大きさ ${(await run("du", ["-sh", d.set])).out.split("\t")[0]}`);
} catch (e) {
  say(`止まった：${e.stack}`);
} finally {
  if (d) await d.close();
  metro?.stop();
  const m = await metro?.done;
  say(
    `== Metro の記録\n${(m?.out ?? "").replaceAll(cwd, "<cwd>").replaceAll(homedir(), "~").trim().split("\n").slice(-30).join("\n")}`,
  );
  say(`断った通信 ${[...proxy.denied.keys()]}`);
  proxy.close();
  other.close();
  rmSync(cwd, { recursive: true, force: true });
  writeFileSync(join(out, "result.txt"), lines.join("\n"));
}
process.exit(0);

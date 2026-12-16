// M15 段階Cの技術検証1（Xcode なし、実際のAIなし）：柵の中で Expo のアプリの雛形を作り、ライブラリを入れ、Metro を立てられるか。
// 見ること：npm の置き場だけで足りるか、expo.dev への通信やログインを求めないか、書き込みが作業フォルダに収まるか、
// 127.0.0.1 だけで待ち受けられるか、アプリのコードが Metro から取れ、書き換えが届くか。
//   node --experimental-transform-types spikes/m15/t8-expo.mjs [57|58] [--keep]
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { commandEnv, freePort, osProcesses } from "../../packages/engine/src/devenv.ts";
import { CLEAN_ENV, userPath } from "../../packages/engine/src/mac-tools.ts";
import { fenced, startProxy } from "./fence.mjs";

const sdk = process.argv[2] ?? "58";
const outDir = join(import.meta.dirname, "out", "t8");
mkdirSync(outDir, { recursive: true });
const cwd = realpathSync(mkdtempSync(join(tmpdir(), "aidc-m15-expo-")));
const port = await freePort();
const proxy = await startProxy(["registry.npmjs.org"]);
const lines = [];
const say = (s) => {
  lines.push(s);
  console.log(s);
};
const homeState = () =>
  [".expo", ".npm", ".metro", "Library/Caches/expo", "Library/Preferences/expo"].map((p) => {
    const f = join(homedir(), p);
    return `${p}:${existsSync(f) ? statSync(f).mtimeMs : "なし"}`;
  });
const before = homeState();
const env = {
  HOME: homedir(),
  USER: process.env.USER,
  LANG: "ja_JP.UTF-8",
  ...commandEnv(cwd, port),
  ...CLEAN_ENV,
  PATH: await userPath(),
  // Expo の道具は、設定（ログインの情報を含む）をホームフォルダの .expo に書こうとして止まる。作業フォルダに向け、通信もさせない
  __UNSAFE_EXPO_HOME_DIRECTORY: join(cwd, ".aidc-cache", "expo"),
  EXPO_OFFLINE: "1",
  EXPO_NO_TELEMETRY: "1",
  ...(process.env.T8_ENV ? JSON.parse(process.env.T8_ENV) : {}),
};
for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];
const step = async (name, command) => {
  const t = Date.now();
  const d0 = new Map(proxy.denied);
  const r = await fenced(command, { cwd, env, proxyPort: proxy.port }).done;
  const denied = [...proxy.denied].filter(([k, v]) => v !== d0.get(k)).map(([k]) => k);
  say(`== ${name} exit=${r.code} ${((Date.now() - t) / 1000).toFixed(1)}s 断った通信=${denied.join(",") || "なし"}`);
  say(r.out.replaceAll(cwd, "<cwd>").trim().split("\n").slice(-14).join("\n"));
  return r;
};

say(`Expo SDK ${sdk}`);
await step(
  "create-expo-app",
  `npx --yes create-expo-app@latest app --template blank-typescript@sdk-${sdk} --no-install --yes`,
);
if (!existsSync(join(cwd, "app", "package.json")))
  await step(
    "npm pack で雛形を取る",
    `npm pack expo-template-blank-typescript@sdk-${sdk} && mkdir -p app && tar xzf expo-template-*.tgz -C app --strip-components 1 && rm expo-template-*.tgz`,
  );
await step("npm install", "cd app && npm install --no-audit --no-fund");
await step("expo install", "cd app && npx expo install expo-file-system");
await step("型の確認", "cd app && npx tsc --noEmit");

// 柵の中ではファイルの見張り（FSEvents）が使えず、ふつうに立てると EMFILE で止まる。CI=1 で見張りを切って立てる
const start = process.env.T8_START ?? "CI=1 npx expo start --localhost --port $PORT";
const startMetro = () => fenced(`cd app && ${start}`, { cwd, env, proxyPort: proxy.port });
let metro = startMetro();
const d1 = new Map(proxy.denied);
const url = `http://127.0.0.1:${port}`;
const get = (u, h = {}) => fetch(u, { headers: h, signal: AbortSignal.timeout(120_000) });
const waitUp = async () => {
  const t = Date.now();
  while (Date.now() - t < 60_000) {
    if (
      await get(`${url}/status`).then(
        (r) => r.ok,
        () => false,
      )
    )
      return ((Date.now() - t) / 1000).toFixed(1);
    await new Promise((r) => setTimeout(r, 200));
  }
  return "";
};
const up = await waitUp();
say(`== Metro 起動=${up ? `${up}s` : "しない"}`);
const group = new Set(
  execFileSync("ps", ["-axo", "pid=,pgid="], { encoding: "utf8" })
    .split("\n")
    .map((l) => l.trim().split(/\s+/).map(Number))
    .filter(([, g]) => g === metro.pid)
    .map(([p]) => p),
);
say(`待ち受け：${JSON.stringify(osProcesses.listeners().filter((l) => group.has(l.pid)))}`);
if (up) {
  try {
    const m = await get(url, { "expo-platform": "ios", accept: "application/expo+json,application/json" });
    const text = await m.text();
    say(`manifest ${m.status} ${text.length}文字`);
    const json = JSON.parse(text);
    say(`runtimeVersion=${json.runtimeVersion} launchAsset=${json.launchAsset?.url}`);
    const bundleUrl = json.launchAsset.url.replace(/^http:\/\/[^/]+/, url);
    let t = Date.now();
    const b = await (await get(bundleUrl)).text();
    say(`bundle ${b.length}文字 ${((Date.now() - t) / 1000).toFixed(1)}s 雛形の文字=${b.includes("Open up App.tsx")}`);
    const app = join(cwd, "app", "App.tsx");
    writeFileSync(app, readFileSync(app, "utf8").replace("Open up App.tsx", "AIDC-CHANGED App.tsx"));
    await new Promise((r) => setTimeout(r, 3000));
    t = Date.now();
    const b2 = await (await get(bundleUrl)).text();
    say(`書き換えが届いた=${b2.includes("AIDC-CHANGED")} ${((Date.now() - t) / 1000).toFixed(1)}s`);
    if (!b2.includes("AIDC-CHANGED")) {
      metro.stop();
      say(metro.output().replaceAll(cwd, "<cwd>").trim());
      await metro.done;
      metro = startMetro();
      const again = await waitUp();
      t = Date.now();
      const b3 = await (await get(bundleUrl)).text();
      say(
        `立て直し=${again}s 書き換えが届いた=${b3.includes("AIDC-CHANGED")} ${((Date.now() - t) / 1000).toFixed(1)}s`,
      );
    }
  } catch (e) {
    say(`取得に失敗：${e.message}`);
  }
}
metro.stop();
const r = await metro.done;
say(
  `断った通信=${
    [...proxy.denied]
      .filter(([k, v]) => v !== d1.get(k))
      .map(([k, v]) => `${k}×${v}`)
      .join(",") || "なし"
  }`,
);
say(r.out.replaceAll(cwd, "<cwd>").trim().split("\n").slice(-40).join("\n"));
say(`== 通した先：${[...proxy.passed.keys()]}／断った先：${[...proxy.denied.keys()]}`);
say(
  `ホームフォルダの変化：${
    homeState()
      .filter((s, i) => s !== before[i])
      .join(",") || "なし"
  }`,
);
say(`大きさ：${execFileSync("du", ["-sh", cwd], { encoding: "utf8" }).split("\t")[0]}`);
proxy.close();
writeFileSync(join(outDir, `sdk${sdk}${process.env.T8_NAME ?? ""}.txt`), lines.join("\n"));
if (process.argv.includes("--keep")) console.log("残した場所", cwd);
else rmSync(cwd, { recursive: true, force: true });
process.exit(0);

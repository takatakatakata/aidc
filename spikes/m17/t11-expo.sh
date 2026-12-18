#!/bin/bash
# M17 段階C 技術検証：組み立てたファイルだけを Expo に公開し、Expo Go で開き、公開をやめる（2026年12月18日に手で行った手順）
#   bash spikes/m17/t11-expo.sh <SDK 58 の Expo のアプリのフォルダ（node_modules を写しに使う）>
# この Mac で `npx expo login` 済みのアカウントを使う。ログインの情報は読まない。結果は開発計画の「段階Cの技術検証の結果」
set -euo pipefail
SRC=$1
W=$(mktemp -d "${TMPDIR}aidc-t11-XXXX")
trap 'rm -rf -- "$W"' EXIT
export CI=1 EXPO_NO_TELEMETRY=1 EAS_NO_VCS=1

# 1. 中身がほとんど空のアプリを、既にあるアプリの node_modules の写し（APFS の複製）で作る
mkdir "$W/app" && cd "$W/app"
cp -c -R "$SRC/node_modules" node_modules
echo '{"name":"aidc-check","version":"1.0.0","main":"index.ts","private":true,"dependencies":{"expo":"~58.1.4","react":"19.3.0","react-native":"0.88.2"}}' >package.json
echo '{"expo":{"name":"AIDC 検証","slug":"aidc-check","version":"1.0.0"}}' >app.json
printf 'import { registerRootComponent } from "expo";\nimport App from "./App";\nregisterRootComponent(App);\n' >index.ts
printf 'import { Text, View } from "react-native";\nexport default () => (<View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}><Text>AIDC の検証用アプリ</Text></View>);\n' >App.tsx

# 2. iPhone 用に組み立てる（約6秒、約1.5MB の Hermes のバイトコード1つと metadata.json）
npx expo export --platform ios --output-dir dist

# 3. 公開の道具を一時フォルダに入れる（依存を含めて約159MB）
mkdir "$W/eas" && (cd "$W/eas" && npm install --no-audit --no-fund --ignore-scripts eas-cli@28.5.0 >/dev/null)
EAS=$W/eas/node_modules/.bin/eas

# 4. Expo の側にプロジェクトを作る（app.json に projectId と owner が足される）
"$EAS" init --non-interactive --force --json

# 5. アプリのコードのないフォルダに、組み立てたファイルと AIDC が書く設定だけを置いて公開する
#    package.json の expo-updates は名前だけで見られる（無いと入れようとして失敗する）。--environment は非対話のとき必須
mkdir "$W/pub" && cp -R dist "$W/pub/dist"
node -e '
const fs = require("fs"); const a = JSON.parse(fs.readFileSync("app.json", "utf8")); const id = a.expo.extra.eas.projectId;
Object.assign(a.expo, { sdkVersion: "58.0.0", runtimeVersion: "exposdk:58.0.0", updates: { url: `https://u.expo.dev/${id}` } });
fs.writeFileSync(process.argv[1] + "/app.json", JSON.stringify(a, null, 2));
fs.writeFileSync(process.argv[1] + "/package.json", JSON.stringify({ name: "aidc-check", private: true, dependencies: { expo: "~58.1.4", "expo-updates": "~58.0.0" } }));' "$W/pub"
cd "$W/pub"
EAS_PROJECT_ROOT=$PWD "$EAS" update --skip-bundler --input-dir dist --branch aidc-check --message "AIDC の検証" --platform ios --environment preview --non-interactive --json | tee "$W/up.json"

# 6. Expo Go で開くリンク（Expo の公式の QR の口で確かめた形）：exp://u.expo.dev/update/<更新のID>
UPDATE=$(node -p 'require(process.argv[1])[0].id' "$W/up.json")
GROUP=$(node -p 'require(process.argv[1])[0].group' "$W/up.json")
curl -s "https://qr.expo.dev/eas-update?updateId=$UPDATE&format=url"
echo
read -r -p "iPhone の Expo Go で開いて確かめたら Enter（公開をやめる）"

# 7. 公開をやめる。プロジェクトの削除はパスワードの確認（sudo）が要り、トークンでもできないため、expo.dev で行う
EAS_PROJECT_ROOT=$PWD "$EAS" update:delete "$GROUP" --json

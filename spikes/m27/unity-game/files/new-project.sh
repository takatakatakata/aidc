#!/bin/sh
# 空のフォルダを、URP の Unity のプロジェクトにする（部品は、Unity に同梱された版だけを使う）
#   sh new-project.sh <Unity.app の場所> <プロジェクトのフォルダ>
set -eu
app=$1
dir=$2
here=$(cd "$(dirname "$0")" && pwd)
if [ -e "$dir/Assets" ] || [ -e "$dir/ProjectSettings" ]; then
  echo "もう Unity のプロジェクトがあります：$dir" >&2
  exit 1
fi
packs="$app/Contents/Resources/PackageManager/BuiltInPackages"
mkdir -p "$dir/Packages" "$dir/ProjectSettings" "$dir/Assets/Kit/Editor" "$dir/Assets/Kit/Plugins/iOS"
list=""
for p in render-pipelines.universal ugui inputsystem cinemachine timeline \
  modules.ai modules.animation modules.assetbundle modules.audio modules.cloth modules.director \
  modules.imageconversion modules.imgui modules.jsonserialize modules.particlesystem modules.physics \
  modules.physics2d modules.screencapture modules.terrain modules.terrainphysics modules.tilemap modules.ui \
  modules.uielements modules.unitywebrequest modules.vehicles modules.video modules.wind; do
  file="$packs/com.unity.$p/package.json"
  [ -f "$file" ] || continue
  list="$list${list:+,
}    \"com.unity.$p\": \"$(plutil -extract version raw "$file")\""
done
printf '{\n  "dependencies": {\n%s\n  }\n}\n' "$list" >"$dir/Packages/manifest.json"
printf 'm_EditorVersion: %s\n' "$(plutil -extract CFBundleVersion raw "$app/Contents/Info.plist")" >"$dir/ProjectSettings/ProjectVersion.txt"
if [ ! -f "$dir/.gitignore" ]; then
  printf '/Library/\n/Temp/\n/Logs/\n/UserSettings/\n/Build/\n/obj/\n*.csproj\n*.sln\n*.slnx\n' >"$dir/.gitignore"
fi
cp "$here/KitTools.cs" "$here/KitSetup.cs" "$dir/Assets/Kit/Editor/"
cp "$here/KitShot.cs" "$here/KitArgs.cs" "$dir/Assets/Kit/"
cp "$here/KitArgs.mm" "$dir/Assets/Kit/Plugins/iOS/"
echo "用意しました：$dir"

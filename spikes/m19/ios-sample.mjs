// 技術検証 M19 t3 の見本：sample.mjs の 3D の見本に、iOS 用の書き出しの設定を足す（Xcode のプロジェクトだけを書き出す）。
// 描画は renderer で選ぶ：gl_compatibility（OpenGL ES 3）か mobile（Metal・Vulkan）
import { appendFileSync, copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { writeSample } from "./sample.mjs";

/** 1色の PNG（アイコン用。iOS の書き出しにはアイコンが要る） */
function solidPng(size, [r, g, b]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: size }, () => [r, g, b]).flat())]);
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

export function writeIosSample(dir, webTpl, iosTpl, renderer = "gl_compatibility") {
  writeSample(dir, webTpl);
  writeFileSync(join(dir, "icon.png"), solidPng(1024, [40, 160, 90]));
  copyFileSync(iosTpl, join(dir, "templates", "ios.zip"));
  const p = join(dir, "project.godot");
  writeFileSync(
    p,
    readFileSync(p, "utf8")
      .replace('renderer/rendering_method="gl_compatibility"', `renderer/rendering_method="${renderer}"`)
      .replace('renderer/rendering_method.mobile="gl_compatibility"', `renderer/rendering_method.mobile="${renderer}"`)
      .replace('"GL Compatibility"', renderer === "mobile" ? '"Mobile"' : '"GL Compatibility"')
      .replace("config/name=", 'config/icon="res://icon.png"\nconfig/name=')
      .concat("\n[rendering]\ntextures/vram_compression/import_etc2_astc=true\n"),
  );
  appendFileSync(
    join(dir, "export_presets.cfg"),
    `
[preset.1]

name="iOS"
platform="iOS"
runnable=true
dedicated_server=false
custom_features=""
export_filter="all_resources"
include_filter=""
exclude_filter="templates/*"
export_path="ios/AidcSample.ipa"

[preset.1.options]

custom_template/debug="${join(dir, "templates", "ios.zip")}"
custom_template/release="${join(dir, "templates", "ios.zip")}"
architectures/arm64=true
application/app_store_team_id="ABCDE12345"
application/export_method_debug=1
application/bundle_identifier="com.example.aidcsample"
application/short_version="1.0"
application/version="1"
application/export_project_only=true
`,
  );
}

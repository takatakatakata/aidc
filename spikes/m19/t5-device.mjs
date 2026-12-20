// 技術検証 M19 t5：CEO の iPhone（実機）に、署名して入れて起動する。チームの ID・端末の名前・Apple ID は出力に出さない。
// A：AIDC が作った見本のプロジェクトを、Xcode の自動署名（-allowProvisioningUpdates）で組み立てる（証明書・端末の登録・プロファイルを用意）
// B：署名なしで組み立てたもの（社員が作る形）に、A で用意した証明書とプロファイルで codesign だけをして入れる
//   node spikes/m19/t5-device.mjs [A|B]
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const part = process.argv[2] === "B" ? "B" : "A";
const out = join(import.meta.dirname, "out");
const proj = join(out, "t3-gl_compatibility", "ios");
const BUNDLE = "aidc.m19.sample";
const team = execFileSync(
  "sh",
  [
    "-c",
    'defaults export com.apple.dt.Xcode - | python3 -I -c \'import plistlib,sys;t=plistlib.loads(sys.stdin.buffer.read()).get("IDEProvisioningTeamByIdentifier",{});print(next((x["teamID"] for v in t.values() for x in (v if isinstance(v,list) else [v])),""))\'',
  ],
  { encoding: "utf8" },
).trim();
if (!team) throw new Error("Xcode のチームがありません");
const devs = (() => {
  const f = join(out, "t5-devices.json");
  execFileSync("xcrun", ["devicectl", "list", "devices", "--json-output", f], { stdio: "ignore" });
  const d = JSON.parse(readFileSync(f, "utf8")).result.devices;
  rmSync(f);
  return d;
})();
const dev = devs.find(
  (d) => d.connectionProperties?.pairingState === "paired" && d.hardwareProperties?.platform === "iOS",
);
if (!dev) throw new Error("ペアリング済みの iPhone がありません");
const names = [team, dev.deviceProperties?.name ?? "", dev.hardwareProperties?.udid ?? "", dev.identifier].filter(
  Boolean,
);
// 証明書の名前（「Apple Development: 名前 (ID)」）も伏せる
const mask = (s) =>
  names
    .reduce((t, n) => t.split(n).join("＊＊＊"), s)
    .replace(/(Apple (Development|Distribution)|iPhone Developer): [^"\n]*/g, "$1: ＊＊＊");
const t0 = Date.now();
const sec = () => `${Math.round((Date.now() - t0) / 100) / 10}s`;
const run = (cmd, args, o = {}) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 900000, maxBuffer: 64 << 20, ...o });
  return { code: r.status, out: mask(`${r.stdout ?? ""}${r.stderr ?? ""}`) };
};
const pick = (s, re, n = 12) => [...new Set(s.split("\n").filter((l) => re.test(l)))].slice(0, n).join("\n");
const install = (app) => {
  const i = run("xcrun", ["devicectl", "device", "install", "app", "--device", dev.identifier, app]);
  console.log(`install exit=${i.code} ${sec()}\n${pick(i.out, /rror|nstalled|bundleID/i)}`);
  const l = run("xcrun", [
    "devicectl",
    "device",
    "process",
    "launch",
    "--device",
    dev.identifier,
    "--terminate-existing",
    BUNDLE,
  ]);
  console.log(`launch exit=${l.code} ${sec()}\n${pick(l.out, /rror|aunched|pid/i)}`);
};

if (part === "A") {
  const dd = join(out, "t5-dd-signed");
  rmSync(dd, { recursive: true, force: true });
  const b = run(
    "xcodebuild",
    [
      "-project",
      "AidcSample.xcodeproj",
      "-scheme",
      "AidcSample",
      "-configuration",
      "Debug",
      "-derivedDataPath",
      dd,
      "-destination",
      `id=${dev.hardwareProperties.udid}`,
      "-allowProvisioningUpdates",
      "-allowProvisioningDeviceRegistration",
      `DEVELOPMENT_TEAM=${team}`,
      `PRODUCT_BUNDLE_IDENTIFIER=${BUNDLE}`,
      "CODE_SIGN_STYLE=Automatic",
      "CODE_SIGN_IDENTITY=Apple Development",
      "build",
    ],
    { cwd: proj },
  );
  console.log(
    `xcodebuild exit=${b.code} ${sec()}\n${pick(b.out, /error:|BUILD (SUCC|FAIL)|Provisioning|certificate|Signing Identity/i)}`,
  );
  const app = join(dd, "Build", "Products", "Debug-iphoneos", "AidcSample.app");
  if (b.code === 0 && existsSync(app)) install(app);
} else {
  // 社員が作る形：署名なしで組み立てたもの
  const dd = join(out, "t5-dd-unsigned");
  rmSync(dd, { recursive: true, force: true });
  const b = run(
    "xcodebuild",
    [
      "-project",
      "AidcSample.xcodeproj",
      "-scheme",
      "AidcSample",
      "-sdk",
      "iphoneos",
      "-configuration",
      "Debug",
      "-derivedDataPath",
      dd,
      "-destination",
      "generic/platform=iOS",
      "CODE_SIGNING_ALLOWED=NO",
      `PRODUCT_BUNDLE_IDENTIFIER=${BUNDLE}`,
      "build",
    ],
    { cwd: proj },
  );
  console.log(`unsigned build exit=${b.code} ${sec()}`);
  const built = join(dd, "Build", "Products", "Debug-iphoneos", "AidcSample.app");
  const app = join(out, "t5-B", "AidcSample.app");
  rmSync(join(out, "t5-B"), { recursive: true, force: true });
  cpSync(built, app, { recursive: true });
  // A で Xcode が用意したプロファイルのうち、この見本の ID のもの
  const dir = join(homedir(), "Library", "Developer", "Xcode", "UserData", "Provisioning Profiles");
  const profiles = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".mobileprovision")) : [];
  let chosen;
  for (const f of profiles) {
    const xml = execFileSync("security", ["cms", "-D", "-i", join(dir, f)], { encoding: "utf8" });
    const pl = JSON.parse(
      execFileSync(
        "python3",
        [
          "-I",
          "-c",
          "import plistlib,sys,json;p=plistlib.loads(sys.stdin.buffer.read());print(json.dumps({'Entitlements':p.get('Entitlements',{}),'ExpirationDate':str(p.get('ExpirationDate'))}))",
        ],
        { input: xml, encoding: "utf8" },
      ),
    );
    const id = pl.Entitlements?.["application-identifier"];
    if (id === `${team}.${BUNDLE}` || (!chosen && id === `${team}.*`)) chosen = { f, pl };
  }
  if (!chosen) throw new Error("この見本のプロファイルがありません（先に A）");
  console.log("プロファイル：見つかった（期限", chosen.pl.ExpirationDate, "）");
  cpSync(join(dir, chosen.f), join(app, "embedded.mobileprovision"));
  const ent = join(out, "t5-B", "entitlements.plist");
  // ワイルドカードのプロファイルでは、アプリの ID を見本のものにして渡す
  const entl = { ...chosen.pl.Entitlements, "application-identifier": `${team}.${BUNDLE}` };
  writeFileSync(
    ent,
    execFileSync("plutil", ["-convert", "xml1", "-o", "-", "-"], { input: JSON.stringify(entl), encoding: "utf8" }),
  );
  const ids = execFileSync("security", ["find-identity", "-v", "-p", "codesigning"], { encoding: "utf8" });
  const hash = ids
    .split("\n")
    .find((l) => l.includes("Apple Development"))
    ?.trim()
    .split(/\s+/)[1];
  if (!hash) throw new Error("Apple Development の鍵がありません");
  // 中の部品（Frameworks）から順に署名し、最後にアプリ
  const fw = join(app, "Frameworks");
  for (const f of existsSync(fw) ? readdirSync(fw) : []) {
    const s = run("codesign", ["--force", "--sign", hash, "--timestamp=none", join(fw, f)]);
    if (s.code !== 0) console.log("codesign fw", f, s.out.slice(0, 300));
  }
  const s = run("codesign", ["--force", "--sign", hash, "--timestamp=none", "--entitlements", ent, app]);
  console.log(`codesign exit=${s.code} ${sec()} ${s.out.trim().slice(0, 300)}`);
  const v = run("codesign", ["--verify", "--deep", "--strict", app]);
  console.log(`verify exit=${v.code} ${v.out.trim().slice(0, 300)}`);
  if (s.code === 0) install(app);
}

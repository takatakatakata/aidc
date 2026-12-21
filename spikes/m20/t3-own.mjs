// 技術検証 M20 t3（続き）：AIDC が自分でかけるサンドボックス（sandbox-exec）の中で Unity を動かす。AI は使わない。
//   node --experimental-transform-types spikes/m20/t3-own.mjs <名前> <設定の JSON> [メソッド] [ビルド先]
//   設定 mach:"list" 頼める部品を挙げたものだけにする／license:"hub" Hub のソケットを使う・"own" Hub のソケットを断り Unity 自身に起動させる
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { CREDENTIAL_DIRS } from "../../packages/engine/src/command-fence.ts";
import { macTempDir, ownTmpDir } from "../../packages/engine/src/temp.ts";

const UNITY = "/Applications/Unity/Hub/Editor/6000.7.1f1/Unity.app/Contents/MacOS/Unity";
const [name, json = "{}", method = "AidcProbe.BuildMac", target = "StandaloneOSX"] = process.argv.slice(2);
const opt = { mach: "list", license: "hub", ...JSON.parse(json) };
const home = homedir();
const user = userInfo().username;
const here = import.meta.dirname;
const out = join(here, "out");
const wd = opt.dir ?? realpathSync(mkdtempSync(join(tmpdir(), `aidc-m20-own-`)));
const secret = realpathSync(mkdtempSync(join(tmpdir(), "aidc-m20-secret-")));
writeFileSync(join(secret, "secret.txt"), "probe");
if (!opt.dir) {
  for (const d of ["Packages", "ProjectSettings"]) cpSync(join(out, "empty", d), join(wd, d), { recursive: true });
  mkdirSync(join(wd, "Assets/Editor"), { recursive: true });
}
for (const f of ["AidcSample.cs", "AidcProbe.cs"]) cpSync(join(here, "unity/Editor", f), join(wd, "Assets/Editor", f));
cpSync(join(here, "unity/AidcShot.cs"), join(wd, "Assets/AidcShot.cs"));

const q = (p) => JSON.stringify(p);
// Unity のプロセスどうしの連絡用のソケット（名前の形で許す。/tmp のほかのソケット、たとえば SSH の鍵の部品には届かない）
const socks = [
  `(regex #"^/private/tmp/ilpp\\.sock-[0-9a-f]+$")`,
  `(regex #"^/private/tmp/burst\\.sock-[0-9a-f-]+$")`,
  `(regex #"^/private/tmp/Unity-(Upm|ShaderCompilerIPC)-[0-9-]+\\.sock$")`,
  `(regex #"^/private/tmp/Unity-LicenseClient-[^/]+\\.sock$")`,
  `(subpath ${q(macTempDir())})`,
].join("\n  ");
const hubSock = `/private/tmp/Unity-LicenseClient-${user}.sock`;
const lib = (p) => join(home, "Library", p);
const denyRead = [
  secret,
  ...CREDENTIAL_DIRS.map((p) => join(home, p)),
  lib("Application Support/UnityHub"),
  ...(opt.license === "hub" ? [lib("Unity/licenses")] : []),
];
const mach = `(deny mach-lookup (with message "AIDCM20"))
(allow mach-lookup
  (global-name "com.apple.system.opendirectoryd.libinfo") (global-name "com.apple.system.opendirectoryd.membership")
  (global-name "com.apple.system.logger") (global-name "com.apple.logd") (global-name "com.apple.system.notification_center")
  (global-name "com.apple.bsd.dirhelper") (global-name "com.apple.securityd.xpc") (global-name "com.apple.SecurityServer")
  (global-name "com.apple.trustd.agent") (global-name "com.apple.cfprefsd.agent") (global-name "com.apple.cfprefsd.daemon")
  (global-name "com.apple.FontObjectsServer") (global-name "com.apple.fonts") (global-name "com.apple.PowerManagement.control")
  (global-name "com.apple.MTLCompilerService") (global-name "com.apple.DiskArbitration.diskarbitrationd")
  (global-name "com.apple.CoreServices.coreservicesd") (global-name "com.apple.dt.xcselect") (global-name "com.apple.FSEvents"))`;
const profile = `(version 1)
(allow default)
(deny appleevent-send)
(deny process-exec (literal "/usr/bin/open") (literal "/usr/bin/osascript") (literal "/bin/launchctl") (literal "/usr/bin/security"))
${opt.mach === "list" ? mach.replace(/\)$/, `${(opt.more ?? []).map((m) => ` (global-name ${q(m)})`).join("")})`) : ""}
(deny network* (with message "AIDCM20"))
(allow network-bind network-outbound ${socks
  .replaceAll("(regex", "(literal-regex")
  .replace(/\(literal-regex (#"[^"]+")\)/g, "(local unix-socket (path-regex $1)) (remote unix-socket (path-regex $1))")
  .replace(/\(subpath ("[^"]+")\)/g, "(local unix-socket (subpath $1)) (remote unix-socket (subpath $1))")})
(deny network-outbound (remote unix-socket (path-literal "/private/tmp/Unity-hubIPCService.sock")))
${opt.net ? '(allow network-outbound (remote ip "*:443") (literal "/private/var/run/mDNSResponder"))' : ""}
${opt.license === "own" ? `(deny network-outbound (remote unix-socket (path-literal ${q(hubSock)})))` : ""}
(deny file-write* (with message "AIDCM20"))
(allow file-write*
  ${socks}
  (regex #"^/private/tmp/Unity-(Upm|ShaderCompilerIPC)-[0-9-]+\\.lock$") (literal "/private/tmp/unitypreflock") (subpath "/private/tmp/.dotnet")
  (subpath ${q(lib("Application Support/Unity"))}) (subpath ${q(lib("Caches/com.unity3d.UnityEditor"))}) (subpath ${q(lib("Caches/Unity"))})
  (subpath ${q(lib("Logs/Unity"))}) (subpath ${q(wd)}) ${opt.license === "own" ? `(subpath ${q(lib("Unity"))})` : ""}
  (regex #"^/dev/(null|tty|dtracehelper|fd/.*)$"))
(deny file-write* (subpath ${q(ownTmpDir())}))
(deny file-read* file-write* ${denyRead.map((p) => `(subpath ${q(p)})`).join(" ")})
`;
writeFileSync(join(out, `own-${name}.sb`), profile);
const env = {
  PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
  HOME: home,
  USER: user,
  TMPDIR: `${macTempDir()}/`,
  LANG: "ja_JP.UTF-8",
  AIDC_PROBE: [
    join(secret, "secret.txt"),
    join(home, ".ssh"),
    join(home, ".expo"),
    lib("Application Support/UnityHub"),
    lib("Unity/licenses"),
  ].join(":"),
};
const log = join(wd, "unity.log");
const t0 = Date.now();
const c = spawn(
  "/usr/bin/sandbox-exec",
  [
    "-p",
    profile,
    UNITY,
    "-batchmode",
    "-quit",
    "-nographics",
    "-projectPath",
    wd,
    "-buildTarget",
    target,
    "-executeMethod",
    method,
    "-logFile",
    log,
  ],
  { cwd: wd, env, detached: true, stdio: ["ignore", "ignore", "pipe"] },
);
let err = "";
c.stderr.on("data", (d) => {
  err += d;
});
const kill = () => {
  try {
    process.kill(-c.pid, "SIGKILL");
  } catch {}
};
// 進まないとき（つなげないソケットを待ち続けるなど）は、早めに止める
const watch = setInterval(() => {
  const t = existsSync(log) ? readFileSync(log, "utf8") : "";
  if ((t.match(/cannot be established yet/g) ?? []).length > 5 || Date.now() - t0 > (opt.limit ?? 150) * 1000) {
    console.log(`${name} 止めた`);
    kill();
  }
}, 2000);
c.on("exit", (code) => {
  clearInterval(watch);
  kill();
  const t = existsSync(log) ? readFileSync(log, "utf8") : "";
  const lines = [
    ...new Set(
      t
        .split("\n")
        .filter((l) =>
          /AIDC_|error CS|not permitted|Permission denied|Access to the path|IPC stream|cannot be established|No valid|rror building|Failed to|SocketException/.test(
            l,
          ),
        ),
    ),
  ];
  console.log(
    [
      `== ${name} ${JSON.stringify(opt)} ${method} exit=${code} ${Math.round((Date.now() - t0) / 1000)}s ${wd}`,
      err.slice(0, 600),
      ...lines.slice(0, 24).map((l) => l.slice(0, 230)),
    ]
      .join("\n")
      .replaceAll(home, "~")
      .replaceAll(user, "me"),
  );
});

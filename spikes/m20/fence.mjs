// 技術検証 M20：AIDC が Unity と、書き出した Mac 版を動かすときのサンドボックスの決まり（t3・t6 で決めた形）
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { CREDENTIAL_DIRS } from "../../packages/engine/src/command-fence.ts";
import { macTempDir, ownTmpDir } from "../../packages/engine/src/temp.ts";

export const UNITY = "/Applications/Unity/Hub/Editor/6000.7.1f1/Unity.app/Contents/MacOS/Unity";
const home = homedir();
const lib = (p) => join(home, "Library", p);
const q = (p) => JSON.stringify(p);
const MACH =
  `com.apple.system.opendirectoryd.libinfo com.apple.system.opendirectoryd.membership com.apple.system.logger com.apple.logd
com.apple.system.notification_center com.apple.bsd.dirhelper com.apple.securityd.xpc com.apple.SecurityServer com.apple.trustd.agent
com.apple.cfprefsd.agent com.apple.cfprefsd.daemon com.apple.FontObjectsServer com.apple.fonts com.apple.PowerManagement.control
com.apple.MTLCompilerService com.apple.DiskArbitration.diskarbitrationd com.apple.CoreServices.coreservicesd com.apple.dt.xcselect
com.apple.FSEvents`.split(/\s+/);
/** 書き出した版は、窓を出さなくても画面の部品に触れないと起動しない（t6） */
const PLAYER = ["com.apple.windowserver.active", "com.apple.coreservices.launchservicesd"];

export function unityProfile({ wd, player = false, denyRead = [] }) {
  const tmp = macTempDir();
  const t = tmp.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const sockets = [
    "^/private/tmp/ilpp\\.sock-[0-9a-f]+$",
    "^/private/tmp/burst\\.sock-[0-9a-f-]+$",
    "^/private/tmp/Unity-(Upm|ShaderCompilerIPC)-[0-9-]+\\.sock$",
    "^/private/tmp/Unity-LicenseClient-[^/]+\\.sock$",
    `^${t}/[a-z0-9]+\\.[a-z0-9]+/ipc_[0-9]+_(htc|cth)_[0-9]+$`,
    `^${t}/dotnet-diagnostic-[0-9]+-[0-9]+-socket$`,
    `^${t}/CoreFxPipe_[^/]+$`,
  ];
  const read = [
    ...denyRead,
    ...CREDENTIAL_DIRS.map((p) => join(home, p)),
    lib("Application Support/UnityHub"),
    lib("Unity/licenses"),
  ];
  return `(version 1)
(allow default)
(deny appleevent-send)
(deny lsopen)
(deny process-exec (literal "/usr/bin/open") (literal "/usr/bin/osascript") (literal "/bin/launchctl") (literal "/usr/bin/security"))
(deny mach-lookup (with message "AIDCM20"))
(allow mach-lookup ${[...MACH, ...(player ? PLAYER : [])].map((m) => `(global-name ${q(m)})`).join(" ")})
(deny network* (with message "AIDCM20"))
${
  player
    ? ""
    : `(allow network-bind network-outbound ${sockets.map((r) => `(local unix-socket (path-regex #"${r}")) (remote unix-socket (path-regex #"${r}"))`).join("\n  ")})
; 取り込みを手伝う別プロセス（Asset Import Worker）は、Mac の中の通信でつながる。外からは受けず、外へも出さない（t7）
(allow network-bind (local ip "*:*"))
(allow network-inbound (local ip "localhost:*"))
(allow network-outbound (remote ip "localhost:*"))`
}
(deny file-write* (with message "AIDCM20"))
(allow file-write* ${player ? "" : sockets.map((r) => `(regex #"${r}")`).join(" ")}
  (regex #"^/private/tmp/Unity-(Upm|ShaderCompilerIPC)-[0-9-]+\\.lock$") (literal "/private/tmp/unitypreflock") (subpath "/private/tmp/.dotnet")
  (subpath ${q(tmp)}) (subpath ${q(wd)}) (regex #"^/dev/(null|tty|dtracehelper|fd/.*)$")
  ${player ? "" : ["Application Support/Unity", "Caches/com.unity3d.UnityEditor", "Caches/Unity", "Logs/Unity"].map((p) => `(subpath ${q(lib(p))})`).join(" ")})
(deny file-write* (subpath ${q(ownTmpDir())}))
(deny file-read* file-write* ${read.map((p) => `(subpath ${q(p)})`).join(" ")})
`;
}

/** 囲いの中で動かし、終わりの番号と時間を返す。止まったら limit 秒で止める */
export function runFenced({ wd, player, cmd, args, limit, denyRead, log }) {
  const t0 = Date.now();
  return new Promise((done) => {
    const c = spawn("/usr/bin/sandbox-exec", ["-p", unityProfile({ wd, player, denyRead }), cmd, ...args], {
      cwd: wd,
      detached: true,
      stdio: "ignore",
      env: {
        PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
        HOME: home,
        USER: userInfo().username,
        TMPDIR: `${macTempDir()}/`,
        LANG: "ja_JP.UTF-8",
      },
    });
    const kill = () => {
      try {
        process.kill(-c.pid, "SIGKILL");
      } catch {}
    };
    let late = false;
    const w = setTimeout(() => {
      late = true;
      kill();
    }, limit * 1000);
    // 素材の取り込み（-quit なしで動かす）のあと、EditorApplication.Exit では終わらない（t7）。AIDC_EXIT <番号> と書いた行を採って止める
    let said;
    const p =
      log &&
      setInterval(() => {
        const m = /(?:Application will exit with return code|^AIDC_EXIT) (\d+)/m.exec(
          existsSync(log) ? readFileSync(log, "utf8") : "",
        );
        if (m && said === undefined) {
          said = Number(m[1]);
          setTimeout(kill, 3000);
        }
      }, 1000);
    c.on("exit", (n) => {
      const code = n ?? (late ? null : (said ?? null));
      clearTimeout(w);
      clearInterval(p);
      kill();
      done({ code, late, sec: Math.round((Date.now() - t0) / 1000) });
    });
  });
}

/** Unity を1回動かす（画面なし）。gfx：描く処理が要るとき */
export async function unity(
  wd,
  { method, target = "StandaloneOSX", extra = [], limit = 280, gfx = false, quit = true },
) {
  const log = join(wd, ".aidc-cache", "unity.log");
  writeFileSync(log, "");
  const r = await runFenced({
    wd,
    log,
    cmd: UNITY,
    limit,
    args: [
      "-batchmode",
      ...(quit ? ["-quit"] : []),
      ...(gfx ? [] : ["-nographics"]),
      "-projectPath",
      wd,
      "-buildTarget",
      target,
      ...(method ? ["-executeMethod", method] : []),
      ...extra,
      "-logFile",
      log,
    ],
  });
  const text = existsSync(log) ? readFileSync(log, "utf8") : "";
  const lines = [
    ...new Set(
      text
        .split("\n")
        .filter(
          (l) =>
            /error CS|^AIDC|Exception|rror building|BuildFailed|^Error|Failed to (load|import|resolve)|Parser Failure|could not be (found|loaded)|YAML|Unable to parse|missing/i.test(
              l,
            ) && !/Licens/.test(l),
        ),
    ),
  ];
  return { ...r, lines: lines.slice(0, 40).map((l) => l.slice(0, 400)) };
}

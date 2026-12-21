import { spawn } from "node:child_process";
import { homedir, userInfo } from "node:os";
import { quote, SANDBOX_EXEC } from "./fence.ts";
import { osRun } from "./ios-sim.ts";
import { macTempDir, ownTmpDir } from "./temp.ts";

// AIDC が Unity と、書き出した Mac 版のゲームを動かすときのサンドボックス（要件 Q122 (11)・(12)、技術検証 M20 t3・t6・t7）。
// Unity は /tmp のソケットで自分のプロセスどうしの連絡をする。名前がその都度変わるため、場所でしか許せない Claude Code の
// サンドボックスでは /tmp ごと許すことになり、SSH の鍵の部品や Unity Hub 本体にも届いてしまう。ここでは名前の形で許す。
// Unity の中では社員の書いた C# が何でもできるため、書ける場所・読めない場所・つなぐ先・頼める OS の部品を、挙げたものだけにする

const MACH = [
  "com.apple.system.opendirectoryd.libinfo",
  "com.apple.system.opendirectoryd.membership",
  "com.apple.system.logger",
  "com.apple.logd",
  "com.apple.system.notification_center",
  "com.apple.bsd.dirhelper",
  "com.apple.securityd.xpc",
  "com.apple.SecurityServer",
  "com.apple.trustd.agent",
  "com.apple.cfprefsd.agent",
  "com.apple.cfprefsd.daemon",
  "com.apple.FontObjectsServer",
  "com.apple.fonts",
  "com.apple.PowerManagement.control",
  "com.apple.MTLCompilerService",
  "com.apple.DiskArbitration.diskarbitrationd",
  "com.apple.CoreServices.coreservicesd",
  "com.apple.dt.xcselect",
  "com.apple.FSEvents",
];
/** 書き出した版と、GPU を使う Unity（ライトマップを焼くなど）は、窓を出さなくても画面の部品に触れないと起動しない（t6・M20 段階B） */
const SCREEN_MACH = ["com.apple.windowserver.active", "com.apple.coreservices.launchservicesd"];

/** ほかのアプリや OS の道具に頼む入口（許さない。頼める部品を絞っているので、写したものでも動かない） */
const NO_EXEC = ["/usr/bin/open", "/usr/bin/osascript", "/bin/launchctl", "/usr/bin/security"];

/** 決まりの中の path-regex に使う形にする */
const rx = (p: string) => {
  quote(p);
  return p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
};

export interface SealInput {
  /** editor：Unity 本体。player：書き出したゲーム */
  kind: "editor" | "player";
  /** Unity に GPU を使わせるか（画面の部品に触れさせる。書き出した版ではいつも） */
  graphics?: boolean;
  /** 書いてよい場所（実際の場所） */
  write: string[];
  /** その中で書かせない場所（書いてよい場所の外など） */
  denyWrite?: string[];
  /** 読ませない場所（AIDC の保存データ・ほかのプロジェクト・ログイン情報の置き場） */
  denyRead: string[];
  /** 読ませない場所の中で、読み直せる場所（作業フォルダ） */
  allowRead: string[];
  /** 動かさせない道具（Unity のライセンスの部品。AIDC が囲いの外で動かす） */
  denyExec?: string[];
  /** Unity の一時ファイルを置く、Mac の決まった一時フォルダ */
  macTmp: string;
  /** AIDC 自身の一時ファイルのフォルダ（書かせない） */
  ownTmp: string;
  user: string;
  /** つながせるライセンスの部品の版（Unity Hub の部品なら ""） */
  license?: string;
}

/** サンドボックスの決まり */
export function sealProfile(o: SealInput): string {
  const editor = o.kind === "editor";
  const t = rx(o.macTmp);
  // Unity と、その部品（パッケージ管理・スクリプトの処理・Burst・シェーダー・il2cpp・ライセンス）の連絡用のソケット。
  // C# の常駐のコンパイラ（/tmp/<43字の名前>）は許さない：名前がユーザーごとに同じで、CEO の Unity が囲いの外で動かしているものに届くため
  const sockets = [
    "^/private/tmp/ilpp\\.sock-[0-9a-f]+$",
    "^/private/tmp/burst\\.sock-[0-9a-f-]+$",
    "^/private/tmp/Unity-(Upm|ShaderCompilerIPC)-[0-9-]+\\.sock$",
    `^/private/tmp/Unity-LicenseClient-${rx(o.user)}${o.license ? `-${rx(o.license)}` : ""}(-notifications)?\\.sock$`,
    `^${t}/[a-z0-9]+\\.[a-z0-9]+/ipc_[0-9]+_(htc|cth)_[0-9]+$`,
    `^${t}/dotnet-diagnostic-[0-9]+-[0-9]+-socket$`,
    `^${t}/CoreFxPipe_[^/]+$`,
  ];
  // 書いてよい場所の中にある、読ませない場所（作業フォルダの中の、ほかのプロジェクトなど）
  const inside = o.denyRead.filter((d) => o.write.some((w) => d.startsWith(`${w}/`)));
  const own = sockets.filter((r) => !r.includes("LicenseClient"));
  const sub = (list: string[]) => list.map((p) => `(subpath ${quote(p)})`).join(" ");
  return `(version 1)
(allow default)
(deny appleevent-send)
(deny lsopen)
(deny process-exec ${[...NO_EXEC, ...(o.denyExec ?? [])].map((p) => `(literal ${quote(p)})`).join(" ")})
; 常駐のコンパイラは、上のソケットを許さないので使えない。起動させると、C# の組み立てのたびに約20秒ずつ待つため、起動も断る
(deny process-exec (regex #"/Roslyn/bincore/VBCSCompiler$"))
(deny mach-lookup)
(allow mach-lookup ${[...MACH, ...(editor && !o.graphics ? [] : SCREEN_MACH)].map((m) => `(global-name "${m}")`).join(" ")})
(deny network*)
${
  editor
    ? `(allow network-bind network-outbound ${sockets
        .map((r) => `(local unix-socket (path-regex #"${r}")) (remote unix-socket (path-regex #"${r}"))`)
        .join("\n  ")})
; 取り込みを手伝う別プロセス（Asset Import Worker）は、Mac の中の通信でつながる。外からは受けず、外へも出さない（t7）
(allow network-bind (local ip "*:*"))
(allow network-inbound (local ip "localhost:*"))
(allow network-outbound (remote ip "localhost:*"))`
    : ""
}
(deny file-write*)
(allow file-write* (subpath ${quote(o.macTmp)}) (regex #"^/dev/(null|tty|dtracehelper|fd/.*)$")
  ${
    editor
      ? `${own.map((r) => `(regex #"${r}")`).join(" ")} (regex #"^/private/tmp/Unity-(Upm|ShaderCompilerIPC)-[0-9-]+\\.lock$")
  (literal "/private/tmp/unitypreflock") (subpath "/private/tmp/.dotnet")`
      : ""
  })
(deny file-write* (subpath ${quote(o.ownTmp)}))
${o.denyRead.length ? `(deny file-read* ${sub(o.denyRead)})` : ""}
${o.allowRead.length ? `(allow file-read* ${sub(o.allowRead)})` : ""}
(allow file-write* ${sub(o.write)})
${inside.length ? `(deny file-read* file-write* ${sub(inside)})` : ""}
; AIDC が囲いの外で git を動かすため、git の設定と仕掛けは書かせない。.aidc（ほかのステップの写しなど）も同じ
(deny file-write* ${o.write.map((p) => `(regex #"^${rx(p)}/(.*/)?\\.(git|aidc)(/|$)")`).join(" ")})
${o.denyWrite?.length ? `(deny file-write* ${sub(o.denyWrite)})` : ""}
`;
}

export interface SealedResult {
  /** 終わりの番号。時間切れ・中止なら null */
  code: number | null;
  timedOut: boolean;
  aborted: boolean;
  seconds: number;
  /** 出力（行ごと） */
  lines: string[];
}

/** 出力を残す行の数（それより前は捨てる） */
const KEEP_LINES = 20_000;

/** 起動したものから分かれたプロセスを数える（親から外れても見失わないよう、動いている間に控える） */
async function family(root: number, seen: Set<number>) {
  const r = await osRun("/bin/ps", ["-axo", "pid=,ppid=,pgid="], { timeoutMs: 10_000 });
  const rows = r.out.split("\n").map((l) => l.trim().split(/\s+/).map(Number));
  const alive = new Set(rows.map((x) => x[0]));
  for (const p of seen) if (!alive.has(p)) seen.delete(p);
  for (let more = true; more; ) {
    more = false;
    for (const [pid = 0, ppid = 0, pgid = 0] of rows)
      if (pid > 1 && !seen.has(pid) && (pgid === root || ppid === root || seen.has(ppid))) {
        seen.add(pid);
        more = true;
      }
  }
}

/** サンドボックスの中で動かし、終わったら残ったプロセスも止める。環境の値は引き継がない */
export function runSealed(o: {
  profile: string;
  cmd: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  timeoutMs: number;
  signal?: AbortSignal;
  /** その行を見たら、少し待って止め、その番号で終わったとする（自分では終わらない処理のため） */
  exitLine?: RegExp;
}): Promise<SealedResult> {
  const t0 = Date.now();
  return new Promise((done, fail) => {
    const child = spawn(SANDBOX_EXEC, ["-p", o.profile, o.cmd, ...o.args], {
      cwd: o.cwd,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
        HOME: homedir(),
        USER: userInfo().username,
        TMPDIR: `${macTempDir()}/`,
        LANG: "ja_JP.UTF-8",
        ...o.env,
      },
    });
    const seen = new Set<number>();
    const lines: string[] = [];
    let rest = "";
    let said: number | undefined;
    let timedOut = false;
    const kill = () => {
      for (const pid of [-(child.pid ?? 0), ...seen])
        try {
          if (pid) process.kill(pid, "SIGKILL");
        } catch {
          // すでに終わっている
        }
    };
    const add = (d: Buffer) => {
      const parts = (rest + d.toString("utf8")).split(/\r?\n/);
      rest = (parts.pop() ?? "").slice(-100_000);
      for (const l of parts) {
        lines.push(l.slice(0, 2_000));
        const m = said === undefined && o.exitLine?.exec(l);
        if (m) {
          said = Number(m[1]);
          setTimeout(kill, 2_000);
        }
      }
      if (lines.length > KEEP_LINES * 1.2) lines.splice(0, lines.length - KEEP_LINES);
    };
    child.stdout.on("data", add);
    child.stderr.on("data", add);
    const watch = setInterval(() => child.pid && void family(child.pid, seen), 2_000);
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, o.timeoutMs);
    o.signal?.addEventListener("abort", kill, { once: true });
    if (o.signal?.aborted) kill();
    const clear = () => {
      clearInterval(watch);
      clearTimeout(timer);
      o.signal?.removeEventListener("abort", kill);
    };
    child.on("error", (e) => {
      clear();
      fail(e);
    });
    child.on("exit", (n) => {
      clear();
      setTimeout(async () => {
        if (child.pid) await family(child.pid, seen).catch(() => {});
        kill();
        if (rest) lines.push(rest.slice(0, 2_000));
        const aborted = Boolean(o.signal?.aborted);
        done({
          code: timedOut || aborted ? null : (said ?? n),
          timedOut,
          aborted,
          seconds: Math.round((Date.now() - t0) / 1000),
          lines,
        });
      }, 100);
    });
  });
}

/** 囲いに共通の場所（Mac の一時フォルダと、AIDC 自身の一時フォルダ） */
export const sealPlaces = () => ({ macTmp: macTempDir(), ownTmp: ownTmpDir(), user: userInfo().username });

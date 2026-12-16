// Claude Code の sandbox（macOS）を、実際のAIを使わずに再現する道具（M15 段階Cの技術検証1）。
// 決まりは、この Mac の Claude Code に入っている文を写した（deny default、許す Mach の名前、127.0.0.1 の待ち受け）。
// 通信は手元の中継だけを通し、許した名前のほかは断って記録する。本物の確かめは段階の終わりに行う
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MACH = [
  "com.apple.audio.systemsoundserver",
  "com.apple.distributed_notifications@Uv3",
  "com.apple.FontObjectsServer",
  "com.apple.fonts",
  "com.apple.logd",
  "com.apple.lsd.mapdb",
  "com.apple.PowerManagement.control",
  "com.apple.system.logger",
  "com.apple.system.notification_center",
  "com.apple.system.opendirectoryd.libinfo",
  "com.apple.system.opendirectoryd.membership",
  "com.apple.bsd.dirhelper",
  "com.apple.securityd.xpc",
  "com.apple.coreservices.launchservicesd",
  "com.apple.SecurityServer",
  // 設定で足した名前（ためすときだけ）
  ...(process.env.FENCE_MACH?.split(",") ?? []),
];

const profile = (writable) => `(version 1)
(deny default)
(allow process-exec)
(allow process-fork)
(allow process-info* (target same-sandbox))
(allow signal (target same-sandbox))
(allow mach-priv-task-port (target same-sandbox))
(allow user-preference-read)
(allow mach-lookup ${MACH.map((m) => `(global-name "${m}")`).join(" ")})
(allow ipc-posix-shm)
(allow ipc-posix-sem)
(allow iokit-open (iokit-registry-entry-class "IOSurfaceRootUserClient") (iokit-registry-entry-class "RootDomainUserClient") (iokit-user-client-class "IOSurfaceSendRight"))
(allow iokit-get-properties)
(allow system-socket (require-all (socket-domain AF_SYSTEM) (socket-protocol 2)))
(allow sysctl-read)
(allow distributed-notification-post)
(allow file-ioctl (literal "/dev/null") (literal "/dev/zero") (literal "/dev/random") (literal "/dev/urandom") (literal "/dev/dtracehelper") (literal "/dev/tty"))
(allow network-bind (local ip "*:*"))
(allow network-inbound (local ip "*:*"))
(allow network-outbound (remote ip "localhost:*"))
(allow file-read*)
(allow file-write* ${writable.map((w) => `(subpath "${w}")`).join(" ")} (literal "/dev/null") (literal "/dev/tty") (literal "/dev/stdout") (literal "/dev/stderr"))
(allow pseudo-tty)
(allow file-ioctl (literal "/dev/ptmx") (regex #"^/dev/ttys"))
(allow file-read* file-write* (literal "/dev/ptmx") (regex #"^/dev/ttys"))
`;

/** 許した名前だけを通す中継。断った名前を denied に残す */
export async function startProxy(allowed) {
  const denied = new Map();
  const passed = new Map();
  const count = (m, k) => m.set(k, (m.get(k) ?? 0) + 1);
  const server = createServer((c) => {
    c.on("error", () => {});
    c.once("data", (buf) => {
      const line = buf.toString("latin1").split("\r\n")[0];
      const m = /^CONNECT ([^:\s]+):(\d+)/.exec(line);
      const host = m?.[1] ?? /^\w+ https?:\/\/([^/:\s]+)/.exec(line)?.[1] ?? line.slice(0, 80);
      if (!m || !allowed.includes(host)) {
        count(denied, host);
        c.end("HTTP/1.1 403 Forbidden\r\nX-Proxy-Error: blocked-by-allowlist\r\n\r\n");
        return;
      }
      count(passed, host);
      const up = connect(Number(m[2]), host, () => {
        c.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        up.pipe(c);
        c.pipe(up);
      });
      up.on("error", () => c.destroy());
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { port: server.address().port, denied, passed, close: () => server.close() };
}

/** 柵の中でコマンドを動かす。返り値の stop で、生まれたものごと止める */
export function fenced(command, { cwd, env, proxyPort, onData }) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aidc-fence-")));
  const tmp = join(dir, "tmp");
  mkdirSync(tmp);
  const file = join(dir, "fence.sb");
  writeFileSync(file, profile([cwd, tmp]));
  const proxy = `http://127.0.0.1:${proxyPort}`;
  const child = spawn("/usr/bin/sandbox-exec", ["-f", file, "/bin/bash", "-c", command], {
    cwd,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...env,
      TMPDIR: tmp,
      HTTP_PROXY: proxy,
      HTTPS_PROXY: proxy,
      http_proxy: proxy,
      https_proxy: proxy,
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
    },
  });
  let out = "";
  const add = (d) => {
    out += d;
    onData?.(String(d));
  };
  child.stdout.on("data", add);
  child.stderr.on("data", add);
  const done = new Promise((r) =>
    child.on("close", (code) => {
      rmSync(dir, { recursive: true, force: true });
      r({ code, out });
    }),
  );
  return {
    pid: child.pid,
    done,
    output: () => out,
    stop() {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
    },
  };
}

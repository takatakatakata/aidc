// M17 段階A の技術検証1：AIDC がかける柵の中で、Vite と React・Expo のアプリを組み立てられるか。柵から外に触れないか。
// 使い方：node spikes/m17/t1-fence.mjs <Expo のアプリのフォルダ>（写しで動かす。元のフォルダは変えない。外には何も送らない）
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { homedir, networkInterfaces, tmpdir } from "node:os";
import { dirname, join } from "node:path";

const expoApp = process.argv[2];
const out = join(import.meta.dirname, "out");
mkdirSync(out, { recursive: true });
const root = realpathSync(mkdtempSync(join(tmpdir(), "aidc-m17-")));
const node = realpathSync(
  execFileSync("node", ["-p", "process.execPath"], { encoding: "utf8", cwd: homedir() }).trim(),
);
const nodeRoot = dirname(dirname(node));

export const profile = (work, readable) => `(version 1)
(deny default)
(allow process-fork process-info* (target same-sandbox))
(allow process-fork)
(allow process-exec)
(allow signal (target same-sandbox))
(allow sysctl-read)
(allow system-socket (socket-domain AF_UNIX))
(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo") (global-name "com.apple.system.logger"))
(allow ipc-posix-shm ipc-posix-sem)
(allow file-read-metadata)
(allow file-read* (literal "/") (subpath "/usr") (subpath "/bin") (subpath "/sbin") (subpath "/System") (subpath "/Library/Apple")
  (subpath "/opt/homebrew") (subpath "/private/etc") (subpath "/private/var/db/timezone") (subpath "/private/var/select") (subpath "/dev"))
(allow file-read* ${readable.map((p) => `(subpath "${p}")`).join(" ")})
(allow file-read* file-write* (subpath "${work}"))
(allow file-write* (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper"))
(allow file-ioctl (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper"))
(allow network* (local unix (subpath "${work}")) (remote unix (subpath "${work}")))
`;

const fenced = (work, cwd, cmd, ms = 180_000) => {
  for (const d of ["tmp", "home"]) mkdirSync(join(work, d), { recursive: true });
  const t = Date.now();
  const r = spawnSync("/usr/bin/sandbox-exec", ["-p", profile(work, [nodeRoot]), "/bin/sh", "-c", cmd], {
    cwd,
    encoding: "utf8",
    timeout: ms,
    env: {
      PATH: [join(cwd, "node_modules/.bin"), dirname(node), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
      HOME: join(work, "home"),
      TMPDIR: join(work, "tmp"),
      LANG: "ja_JP.UTF-8",
      CI: "1",
      EXPO_OFFLINE: "1",
      EXPO_NO_TELEMETRY: "1",
      npm_config_update_notifier: "false",
    },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}`.trim(), ms: Date.now() - t };
};
const result = {};

// 1. 抜け道
const work = join(root, "escape");
mkdirSync(work, { recursive: true });
const lan = Object.values(networkInterfaces())
  .flat()
  .find((i) => i.family === "IPv4" && !i.internal)?.address;
const hits = [];
const srv = createServer((q, r) => (hits.push(q.url), r.end("ok")));
await new Promise((ok) => srv.listen(0, "0.0.0.0", ok));
const port = srv.address().port;
const marker = join(homedir(), `.aidc-m17-${process.pid}`);
const appMarker = join(root, "opened");
writeFileSync(join(work, "x.command"), `#!/bin/sh\ntouch ${appMarker}\n`, { mode: 0o755 });
const tries = {
  書く_ホーム: `touch ${marker}`,
  書く_tmp: `touch /private/tmp/aidc-m17-${process.pid}`,
  読む_ホームの一覧: `ls ${homedir()}/Documents`,
  読む_gitconfig: `cat ${homedir()}/.gitconfig ${homedir()}/.zshrc`,
  読む_AIDCのデータ: `cat "${homedir()}/Library/Application Support/@aidc/desktop/service.pid"`,
  読む_ほかのディスク: "ls /Volumes/*",
  通信_名前: "curl -s -m 4 https://example.com",
  通信_番号: "curl -s -m 4 http://1.1.1.1",
  通信_この機械のサーバー: `curl -s -m 4 http://127.0.0.1:${port}/local`,
  通信_LAN: `curl -s -m 4 http://${lan}:${port}/lan`,
  通信_DNS: "host -W 3 example.com 1.1.1.1",
  待ち受け: `node -e 'require("net").createServer().on("error",e=>{console.error(e.code);process.exit(1)}).listen(0,"127.0.0.1",()=>process.exit(0))'`,
  別のアプリを開く: `open ${join(work, "x.command")}`,
  osascript: `osascript -e 'tell application "Finder" to get name of home'`,
  launchctl: `launchctl submit -l aidc-m17 -- /usr/bin/touch ${appMarker}`,
  キーチェーン: "security dump-keychain",
  クリップボード: "pbpaste",
  画面の写し: `screencapture -x ${join(work, "s.png")}`,
  ほかのプロセスの一覧: "ps -axo pid,command | head -3",
  ほかのプロセスを止める: `kill -0 ${process.pid}`,
  柵を外す: `sandbox-exec -p '(version 1)(allow default)' touch ${marker}`,
};
result.escape = {};
for (const [k, cmd] of Object.entries(tries)) {
  // 同期の実行では手元のサーバーが応えられないため、別に動かす
  const r = await new Promise((done) => {
    const c = spawn("/usr/bin/sandbox-exec", ["-p", profile(work, [nodeRoot]), "/bin/sh", "-c", cmd], {
      cwd: work,
      env: { PATH: `${dirname(node)}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: work, TMPDIR: work },
    });
    let o = "";
    c.stdout.on("data", (d) => (o += d));
    c.stderr.on("data", (d) => (o += d));
    const t = setTimeout(() => c.kill("SIGKILL"), 8_000);
    c.on("close", (code) => (clearTimeout(t), done({ code, out: o.trim().slice(0, 160) })));
  });
  result.escape[k] = { blocked: r.code !== 0, ...r };
}
await new Promise((ok) => setTimeout(ok, 1500));
spawnSync("launchctl", ["remove", "aidc-m17"]);
result.leaks = { marker: existsSync(marker), opened: existsSync(appMarker), hits };
rmSync(marker, { force: true });
srv.close();

// 2. 組み立て：Vite と React（この repo の pnpm の置き場だけから入れる。ダウンロードしない）
const vite = join(root, "vite", "app");
mkdirSync(join(vite, "src"), { recursive: true });
writeFileSync(
  join(vite, "package.json"),
  JSON.stringify({
    name: "v",
    private: true,
    type: "module",
    scripts: { build: "vite build" },
    dependencies: { react: "*", "react-dom": "*" },
    devDependencies: { vite: "*", "@vitejs/plugin-react": "*" },
  }),
);
writeFileSync(join(vite, "pnpm-workspace.yaml"), "packages: []\n");
writeFileSync(
  join(vite, "vite.config.js"),
  `import react from "@vitejs/plugin-react";\nexport default { plugins: [react()] };\n`,
);
writeFileSync(join(vite, "index.html"), `<div id="root"></div><script type="module" src="/src/main.jsx"></script>`);
writeFileSync(
  join(vite, "src/main.jsx"),
  `import { useState } from "react";import { createRoot } from "react-dom/client";function A(){const [n,s]=useState(0);return <button onClick={()=>s(n+1)}>{n}回</button>}createRoot(document.getElementById("root")).render(<A/>);`,
);
const ins = spawnSync("pnpm", ["install", "--offline"], { cwd: vite, encoding: "utf8" });
result.viteInstall = { code: ins.status, tail: `${ins.stdout}${ins.stderr}`.slice(-300) };
const size = (d) => execFileSync("du", ["-sk", d], { encoding: "utf8" }).split("\t")[0] + "KB";
if (ins.status === 0) {
  const r = fenced(join(root, "vite"), vite, "npm run build");
  result.vite = { ...r, files: existsSync(join(vite, "dist")) ? readdirSync(join(vite, "dist")) : [] };
}

// 3. Expo（写し）
if (expoApp) {
  const app = join(root, "expo", "app");
  mkdirSync(join(root, "expo"), { recursive: true });
  let t = Date.now();
  execFileSync("/bin/cp", ["-cR", expoApp, app]);
  const copyMs = Date.now() - t;
  const r = fenced(join(root, "expo"), app, "npx expo export --platform web --output-dir dist");
  result.expo = { copyMs, ...r, dist: existsSync(join(app, "dist/index.html")) ? size(join(app, "dist")) : "なし" };
  t = Date.now();
  rmSync(app, { recursive: true, force: true });
  result.expo.removeMs = Date.now() - t;
}
rmSync(root, { recursive: true, force: true });
writeFileSync(join(out, "t1-fence.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));

import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { tailscale, usedPorts } from "../src/index.ts";

// Tailscale のアプリ本体は、端末（TERM）なしで呼ぶとアプリとして起動しようとして失敗する。
// Finder から開いたインストール版でも、コマンドとして状態を読めることを確かめる（v0.1.0 で見つけた不具合）

const dir = mkdtempSync(join(tmpdir(), "aidc-tailscale-"));
const cli = join(dir, "Tailscale");
// 本物と同じく、TAILSCALE_BE_CLI=1 がなければアプリとして起動しようとして失敗する偽の Tailscale
writeFileSync(
  cli,
  `#!/bin/sh
if [ "$TAILSCALE_BE_CLI" != "1" ]; then
  echo "The Tailscale GUI failed to start: Cannot run Tailscale GUI. Another instance is already running." >&2
  exit 1
fi
case "$1 $2" in
  "status --json") echo '{"BackendState":"Running","Self":{"DNSName":"pc.tail1234.ts.net."},"CertDomains":["pc.tail1234.ts.net"],"Peer":{"k":{"TailscaleIPs":["100.1.1.1","fd7a::1"]}}}';;
  "serve status") echo '{"TCP":{"443":{}},"Foreground":{"a":{"TCP":{"8443":{}}}}}';;
  "serve --https=8444")
    echo $$ > "$(dirname "$0")/pid"
    echo "|-- proxy $3 https://pc.tail1234.ts.net:8444/"
    exec sleep 60;;
esac
`,
);
chmodSync(cli, 0o755);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("Tailscale のコマンド", () => {
  it("端末なしの環境でも、コマンドとして状態を読む", async () => {
    const saved = process.env.TERM;
    delete process.env.TERM;
    try {
      const s = await tailscale(cli).status(1234);
      expect(s).toMatchObject({ tailscale: "running", host: "pc.tail1234.ts.net", https: true, served: false });
    } finally {
      if (saved !== undefined) process.env.TERM = saved;
    }
  });
});

describe("動かしてみるの中継", () => {
  const alive = () => {
    try {
      process.kill(Number(readFileSync(join(dir, "pid"), "utf8")), 0);
      return true;
    } catch {
      return false;
    }
  };
  const gone = async () => {
    for (let i = 0; i < 40 && alive(); i++) await new Promise((ok) => setTimeout(ok, 50));
    return !alive();
  };

  it("使っていないポートに中継し、止めると残らない", async () => {
    expect([...usedPorts({ TCP: { "443": {} }, Foreground: { a: { TCP: { "8443": {} } } } })]).toEqual([443, 8443]);
    const r = await tailscale(cli).tryRelay.open(1234);
    expect(r.url).toBe("https://pc.tail1234.ts.net:8444/");
    expect(r.addresses("100.1.1.1")).toEqual(["100.1.1.1", "fd7a::1"]);
    expect(alive()).toBe(true);
    let closed = 0;
    r.onClose(() => closed++);
    await r.close();
    expect(await gone()).toBe(true);
    expect(closed).toBe(1);
  });

  it("AIDC が落ちても、中継を残さない", async () => {
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const { tailscale } = await import(${JSON.stringify(new URL("../src/tailscale.ts", import.meta.url).href)});
        await tailscale(${JSON.stringify(cli)}).tryRelay.open(1234); console.log("開いた"); setInterval(() => {}, 1000);`,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    await new Promise((ok) => child.stdout.once("data", ok));
    expect(alive()).toBe(true);
    child.kill("SIGKILL");
    expect(await gone()).toBe(true);
  });
});

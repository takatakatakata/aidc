import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { tailscale } from "../src/index.ts";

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
  "status --json") echo '{"BackendState":"Running","Self":{"DNSName":"pc.tail1234.ts.net."},"CertDomains":["pc.tail1234.ts.net"]}';;
  "serve status") echo '{}';;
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
